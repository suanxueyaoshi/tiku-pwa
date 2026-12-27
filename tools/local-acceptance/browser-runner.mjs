// Isolated Windows Edge acceptance: synthetic DOCX/XLSX/PDF, figure ambiguity approval, persistence and offline reload.
// Never reads the user's sample library or sends document contents to a network service.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { writeSyntheticFixtures } from './fixtures.mjs';

const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const root = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'tiku-local-browser-'));
const profile = join(dir, 'edge-profile');
const fixtureDir = join(dir, 'fixtures');
const logs = [];
let server = null;
let browser = null;
let cdp = null;
let port = 0;
let offline = false;
let stage = 'startup';
const checks = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const capture = (child, name) => {
  child.stdout?.on('data', (data) => logs.push('[' + name + '] ' + data));
  child.stderr?.on('data', (data) => logs.push('[' + name + '] ' + data));
};
const stopTree = (child) => {
  if (!child?.pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { child.kill('SIGKILL'); } catch {} }
};
const recentLogs = () => logs.join('').slice(-3000);
const pass = (name) => checks.push(name);

class Cdp {
  constructor(url) {
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', async (event) => {
      let raw = event.data;
      if (typeof raw !== 'string') raw = raw instanceof ArrayBuffer ? Buffer.from(raw).toString('utf8') : await raw.text();
      const msg = JSON.parse(raw);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      } else {
        this.events.push(msg);
        if (this.events.length > 100) this.events.shift();
      }
    });
  }
  async open() {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Edge DevTools websocket timeout')), 10000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Edge DevTools websocket error')); }, { once: true });
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('CDP timeout: ' + method));
      }, 20000);
      timer.unref?.();
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'browser evaluation failed');
    return r.result?.value;
  }
  async setInputFiles(selector, files, which = 'first') {
    const doc = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    const found = await this.send('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector });
    if (!found.nodeIds?.length) throw new Error('file input not found: ' + selector);
    const nodeId = which === 'last' ? found.nodeIds[found.nodeIds.length - 1] : found.nodeIds[0];
    await this.send('DOM.setFileInputFiles', { files, nodeId });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function waitFor(check, label, timeout = 30000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch {}
    await sleep(250);
  }
  throw new Error('timeout waiting for ' + label + '; last=' + JSON.stringify(last) + '\n' + recentLogs());
}
async function click(selector) {
  const result = await cdp.evaluate("(() => { const node = document.querySelector(" + JSON.stringify(selector) + "); if (!node) return false; node.click(); return true; })()");
  if (!result) throw new Error('button not found: ' + selector);
}
async function ensureTeacherSession() {
  const ok = await cdp.evaluate("(async () => { const a=await import('/src/modules/auth/index.js'); const s=await a.session(); return Boolean(s && ['teacher','admin'].includes(s.role)); })()");
  if (!ok) throw new Error('temporary teacher/admin session is not active');
}
async function pendingDrafts() {
  return cdp.evaluate("(async () => { const p = await import('/src/modules/proof/index.js'); return (await p.list()).map(d => ({ id:d.id, no:d.no, stem:d.stem, options:d.options || [], answer:d.answer || '', solution:d.solution || '', sourceDocId:d.sourceDocId || '', figureConflict:!!d.figureConflict, details:d.figureConflictDetails || [], status:d.status })); })()");
}

async function clickDraftThumb(draftId) {
  await waitFor(
    () => cdp.evaluate("Boolean(document.querySelector('[data-thumb-strip] [data-draft-id]'))"),
    'rendered draft thumbnails',
  );
  const clicked = await cdp.evaluate("(() => { const id=" + JSON.stringify(String(draftId)) +
    "; const b=[...document.querySelectorAll('[data-thumb-strip] [data-draft-id]')].find(x => x.dataset.draftId === id); if(!b) return false; b.click(); return true; })()");
  if (!clicked) throw new Error('draft thumbnail not found for id=' + draftId);
}
async function openOriginalSourcePanel() {
  const opened = await waitFor(() => cdp.evaluate("(() => { const b=document.querySelector('[data-open-original-source]'); if (b) { b.click(); return true; } return Boolean(document.querySelector('[data-original-source-panel]')); })()"), 'original source panel trigger');
  if (!opened) throw new Error('original source panel trigger not found');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-original-source-panel]'))"), 'original source panel');
}
async function offlineDraftRows() {
  return cdp.evaluate("(async () => { const db=await new Promise((resolve,reject)=>{ const r=indexedDB.open('tiku'); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); }); try { return await new Promise((resolve,reject)=>{ const tx=db.transaction(['draft'],'readonly'); const q=tx.objectStore('draft').getAll(); q.onsuccess=()=>resolve(q.result.map(d=>({stem:d.stem,status:d.status}))); q.onerror=()=>reject(q.error); }); } finally { db.close(); } })()");
}

async function navigate(hash) {
  await cdp.send('Page.navigate', { url: baseUrl + hash });
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.app'))"), 'PWA screen shell');
}

let baseUrl = '';
try {
  if (process.platform !== 'win32') throw new Error('Windows is required for the Edge acceptance runner');
  if (typeof WebSocket !== 'function') throw new Error('Node.js 22 or later is required (built-in WebSocket is unavailable)');
  if (!existsSync(edge)) throw new Error('Microsoft Edge not found; set EDGE_PATH. Checked: ' + edge);
  const { docxPath, xlsxPath } = await writeSyntheticFixtures(fixtureDir);

  const reservation = createServer();
  await new Promise((resolve, reject) => reservation.listen(0, '127.0.0.1', resolve).once('error', reject));
  port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));

  server = spawn(process.execPath, [join(root, 'tools/dev-server.mjs')], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', IDLE_MIN: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  capture(server, 'static');
  baseUrl = 'http://127.0.0.1:' + port + '/';
  await waitFor(async () => (await fetch(baseUrl).catch(() => null))?.ok, 'isolated local PWA server');

  browser = spawn(edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', '--remote-allow-origins=*',
    '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  capture(browser, 'edge');
  const portFile = join(profile, 'DevToolsActivePort');
  const devtoolsPort = await waitFor(() => {
    if (!existsSync(portFile)) return null;
    const value = Number(readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0]);
    return value || null;
  }, 'Edge DevTools port');
  const target = await waitFor(async () => {
    const pages = await (await fetch('http://127.0.0.1:' + devtoolsPort + '/json/list')).json();
    return pages.find((page) => page.type === 'page' && page.webSocketDebuggerUrl) || null;
  }, 'Edge page target');
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('DOM.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Page.navigate', { url: baseUrl });

  // Disposable account: exists only in the temporary Edge profile's IndexedDB.
  stage = 'temporary account setup';
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-setup]'))"), 'first-use setup form');
  await cdp.evaluate("(() => { const set=(s,v)=>{const n=document.querySelector(s);n.value=v;n.dispatchEvent(new Event('input',{bubbles:true}));}; set('[data-f=\"name\"]','本机自动验收'); set('[data-f=\"account\"]','13900000001'); set('[data-f=\"password\"]','Local-Acceptance-Only-2026!'); document.querySelector('[data-setup]').click(); return true; })()");
  await waitFor(() => cdp.evaluate("location.hash !== '#login' && Boolean(document.querySelector('.app'))"), 'isolated teacher session', 45000);
  pass('isolated temporary account setup');

  // Image ambiguity: feed synthetic layout ownership evidence through the real draft builder.
  stage = 'image ambiguity draft creation';
  await navigate('#import');
  const ambiguity = await cdp.evaluate("(async () => { const imp=await import('/src/modules/importer/index.js'); return await imp.createDrafts('1. LOCAL_IMAGE_AMBIGUITY_TOKEN_A 求直线 m 与 l 的关系。\\n2. LOCAL_IMAGE_AMBIGUITY_TOKEN_B 某运动队进行接力赛排列组合。',{source:'粘贴导入 · synthetic layout',subject:'math',figures:[{no:'',page:1,bbox:[120,220,360,460],unassigned:true,reason:'ambiguous-layout-owner',candidateNos:['1','2']}]}); })()");
  if (!ambiguity?.created) throw new Error('ambiguous-image synthetic drafts were not created');
  const ambiguityRows = await pendingDrafts();
  const conflict = ambiguityRows.find((d) => String(d.stem).includes('LOCAL_IMAGE_AMBIGUITY_TOKEN_A'));
  if (!conflict?.figureConflict || conflict.details?.[0]?.candidateNos?.length !== 2) throw new Error('ambiguous image ownership metadata did not reach the pending draft');
  const verdict = await cdp.evaluate("(async () => { const p=await import('/src/modules/proof/approval.js'); const rows=await (await import('/src/modules/proof/index.js')).list(); const d=rows.find(x=>String(x.stem).includes('LOCAL_IMAGE_AMBIGUITY_TOKEN_A')); return p.evaluateApproval(d).warnings.map(x=>x.code); })()");
  if (!verdict.includes('IMAGE_CONFLICT')) throw new Error('approval gate did not report IMAGE_CONFLICT');
  stage = 'image ambiguity human approval';
  await navigate('#proof');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-approve]'))"), 'pending draft approval action');
  await click('[data-approve]');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.ask-confirm')?.innerText.includes('题图归属不唯一'))"), 'human confirmation warning for ambiguous figure');
  await click('.ask-confirm [data-no]');
  await waitFor(() => cdp.evaluate("!document.querySelector('.ask-confirm')"), 'human approval cancellation');
  const stillPending = await pendingDrafts();
  if (!stillPending.some((d) => String(d.stem).includes('LOCAL_IMAGE_AMBIGUITY_TOKEN_A') && d.status === 'pending')) {
    throw new Error('cancelling human approval did not leave the draft pending');
  }
  pass('ambiguous figure metadata reaches drafts and requires explicit human confirmation');

  // DOCX: real file chooser -> real preflight -> local parser -> pending review queue.
  stage = 'DOCX file import';
  await navigate('#import');
  await ensureTeacherSession();
  await cdp.setInputFiles('input[data-file]', [docxPath]);
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-pre-start]'))"), 'DOCX preflight');
  await click('[data-pre-start]');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-file-out] [data-go-proof-2]'))"), 'DOCX import result', 45000);
  let rows = await pendingDrafts();
  const docxDraft = rows.find((d) => String(d.stem).includes('LOCAL_DOCX_ACCEPTANCE_TOKEN'));
  if (!docxDraft || !docxDraft.sourceDocId) throw new Error('DOCX import did not create a source-linked draft');
  pass('synthetic DOCX file upload, local parse and source-linked draft');

  // Original DOCX: verify two rendered pages, formula, table, image, and persisted multi-page mapping.
  stage = 'DOCX original-source dual-pane preview';
  await navigate('#proof');
  rows = await pendingDrafts();
  const docxIndex = rows.findIndex((d) => d.id === docxDraft.id);
  if (docxIndex < 0) throw new Error('DOCX draft disappeared before original preview');
  await clickDraftThumb(docxDraft.id);
  await openOriginalSourcePanel();
  const richDocx = await waitFor(() => cdp.evaluate("(() => { const r=document.querySelector('[data-docx-original-preview]'); if(!r) return null; const pages=r.querySelectorAll('section.docx').length; if(pages < 2) return null; return {pages,images:r.querySelectorAll('img').length,loadedImages:[...r.querySelectorAll('img')].filter(i=>i.complete&&i.naturalWidth>0).length,tables:r.querySelectorAll('table').length,tableText:r.innerText.includes('LOCAL_DOCX_TABLE_TOKEN'),math:r.querySelectorAll('math').length,formulaText:r.innerText.includes('x+1=3'),crossPageText:r.innerText.includes('LOCAL_DOCX_CROSS_PAGE_TOKEN')}; })()"),
    'rich DOCX original page preview');
  if (richDocx.pages !== 2 || richDocx.images < 1 || richDocx.loadedImages < 1 || richDocx.tables < 1 || !richDocx.tableText || richDocx.math < 1 || !richDocx.formulaText || !richDocx.crossPageText) {
    throw new Error('DOCX original preview missed page/image/table/formula content: ' + JSON.stringify(richDocx));
  }
  const docxOriginalIntegrity = await cdp.evaluate("(() => { const p=document.querySelector('[data-original-source-panel]'); return Boolean(p?.querySelector('a[download][href^=\"data:\"]')) && !p?.querySelector('[contenteditable=\"true\"],textarea,input'); })()");
  if (!docxOriginalIntegrity) throw new Error('DOCX original pane download link or read-only boundary is missing');
  const docxMarks = await cdp.evaluate("document.querySelectorAll('[data-docx-original-preview] .pu-docx-page-mark').length");
  if (docxMarks !== 2) throw new Error('DOCX preview did not expose both original page markers');
  const initialDocxMarks = await cdp.evaluate("Array.from(document.querySelectorAll('[data-docx-original-preview] .pu-docx-page-mark')).map(b=>b.textContent.trim())");
  if (initialDocxMarks.some((label) => !label.includes('标记为本题原页'))) {
    throw new Error('unconfirmed DOCX page guesses were incorrectly shown as confirmed: ' + JSON.stringify(initialDocxMarks));
  }
  await cdp.evaluate("(() => { const b=document.querySelectorAll('[data-docx-original-preview] .pu-docx-page-mark'); b[0]?.click(); })()");
  const docxMapping = `(async () => { const p=await import('/src/modules/proof/index.js'); const d=await p.get(${JSON.stringify(docxDraft.id)}); return {pages:d.sourcePages || [],status:d.sourceMappingStatus}; })()`;
  await waitFor(() => cdp.evaluate(docxMapping).then((v) => v.status === 'teacher-confirmed' && v.pages.includes(1)), 'first DOCX page mapping save');
  await waitFor(() => cdp.evaluate("[...document.querySelectorAll('[data-source-mapping-badge]')].length > 0 && [...document.querySelectorAll('[data-source-mapping-badge]')].every(b => b.textContent.trim() === '老师已确认位置')"), 'all DOCX source mapping badges synchronize');
  await cdp.evaluate("(() => { const b=document.querySelectorAll('[data-docx-original-preview] .pu-docx-page-mark'); b[1]?.click(); })()");
  await waitFor(() => cdp.evaluate(docxMapping).then((v) => v.status === 'teacher-confirmed' && v.pages.includes(1) && v.pages.includes(2)), 'cross-page DOCX mapping save');
  const originalImmutable = await cdp.evaluate(`(async () => {
    const data=await import('/src/modules/data/index.js');
    const p=await import('/src/modules/proof/index.js');
    const source=await data.get('sourceDoc', ${JSON.stringify(docxDraft.sourceDocId)});
    const before=source.dataUrl;
    const draft=await p.get(${JSON.stringify(docxDraft.id)});
    const oldStem=draft.stem;
    await p.update(draft.id,{stem:oldStem+' [右栏编辑隔离验收]'});
    const after=(await data.get('sourceDoc', ${JSON.stringify(docxDraft.sourceDocId)})).dataUrl;
    await p.update(draft.id,{stem:oldStem});
    return before === after;
  })()`);
  if (!originalImmutable) throw new Error('editing the right-hand draft changed the original DOCX source record');
  await cdp.send('Page.reload');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.app') && document.querySelector('[data-main]'))"), 'review screen after DOCX reload');
  const docxIndexAfterReload = (await pendingDrafts()).findIndex((d) => d.id === docxDraft.id);
  await clickDraftThumb(docxDraft.id);
  await openOriginalSourcePanel();
  await waitFor(() => cdp.evaluate("document.querySelectorAll('[data-docx-original-preview] section.docx').length === 2"), 'DOCX original preview after reload');
  const restoredDocx = await cdp.evaluate(docxMapping);
  const restoredMarks = await cdp.evaluate("Array.from(document.querySelectorAll('[data-docx-original-preview] .pu-docx-page-mark')).map(b=>b.textContent.trim())");
  if (restoredDocx.status !== 'teacher-confirmed' || restoredDocx.pages.join(',') !== '1,2'
      || restoredMarks.some((label) => !label.includes('取消本题原页'))) {
    throw new Error('DOCX original-page mapping did not survive reload: ' + JSON.stringify({ restoredDocx, restoredMarks }));
  }
  pass('DOCX original preview: two pages, formula, table, image, multi-page mark and reload persistence');

  // XLSX: open the actual Excel import dialog and use its file picker + column mapper + import action.
  stage = 'XLSX import dialog';
  await navigate('#import');
  await ensureTeacherSession();
  await cdp.evaluate("(async () => { const more=document.querySelector('[data-more]'); if(more) more.open=true; const m=await import('/src/screens/bank/excel.js'); m.openExcelImport(); return true; })()");
  await waitFor(() => cdp.evaluate("document.querySelectorAll('input[data-file]').length >= 2"), 'Excel import dialog');
  await cdp.setInputFiles('input[data-file]', [xlsxPath], 'last');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-do-import]') && document.querySelector('[data-do-import]').textContent.includes('1 道题'))"), 'XLSX workbook preview', 45000);
  stage = 'XLSX import execution';
  await click('[data-do-import]');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-report-go-proof]'))"), 'XLSX import completion', 45000);
  rows = await pendingDrafts();
  if (!rows.some((d) => String(d.stem).includes('LOCAL_XLSX_ACCEPTANCE_TOKEN'))) throw new Error('XLSX import did not create the expected pending draft');
  pass('synthetic XLSX workbook upload, sheet parsing and draft import');
  await click('[data-report-close]');

  // PDF vectors: run the actual parser in Edge, where canvas rendering is available.
  stage = 'PDF vector rendering';
  const pdfPath = join(root, 'tools/fixtures/s46-cross-page-vector.pdf');
  const pdfBase64 = readFileSync(pdfPath).toString('base64');
  const pdfResult = await cdp.evaluate("(async () => { const m=await import('/src/modules/parser/pdf.js'); const raw=atob(" + JSON.stringify(pdfBase64) + "); const bytes=Uint8Array.from(raw, c => c.charCodeAt(0)); const p=await m.parsePdf(bytes,{vectors:true}); return {pages:p.pages,pageTexts:p.pageTexts?.length || 0,vectorBoxes:p.vectorBoxes?.length || 0,images:p.images?.length || 0}; })()");
  if (pdfResult.pages !== 2 || pdfResult.pageTexts !== 2 || pdfResult.vectorBoxes < 1 || pdfResult.images < 1) {
    throw new Error('Edge PDF vector rendering failed: ' + JSON.stringify(pdfResult));
  }
  pass('synthetic two-page PDF: vector box detection and browser canvas crop');

  // PDF original source: store the repository's synthetic two-page PDF as a disposable source record.
  stage = 'PDF original-source page navigation';
  const pdfDraftId = await cdp.evaluate("(async () => { const data=await import('/src/modules/data/index.js'); const p=await import('/src/modules/proof/index.js'); const b64=" + JSON.stringify(pdfBase64) + "; const bytes=atob(b64); const source=await data.put('sourceDoc',{kind:'pdf',name:'LOCAL_PDF_SOURCE_NAV.pdf',dataUrl:'data:application/pdf;base64,'+b64,size:bytes.length}); const made=await p.addDrafts([{no:'92',stem:'LOCAL_PDF_SOURCE_NAV_TOKEN 原件页导航验收题。',subject:'math',page:1,pageEnd:1,sourceDocId:source.id}]); return made.ids[0]; })()");
  if (!pdfDraftId) throw new Error('synthetic PDF source-linked draft was not created');
  await navigate('#proof');
  rows = await pendingDrafts();
  const pdfIndex = rows.findIndex((d) => d.id === pdfDraftId);
  if (pdfIndex < 0) throw new Error('synthetic PDF draft is missing from review queue');
  await clickDraftThumb(pdfDraftId);
  await openOriginalSourcePanel();
  const pageOptions = await waitFor(() => cdp.evaluate("document.querySelector('[data-original-page-picker]')?.options.length || 0"), 'PDF original page selector');
  if (pageOptions !== 2) throw new Error('PDF original page selector did not expose all pages: ' + pageOptions);
  await cdp.evaluate("(() => { const s=document.querySelector('[data-original-page-picker]'); s.value='2'; s.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await waitFor(() => cdp.evaluate("document.querySelector('[data-original-page-mark=\"2\"]')?.isConnected"), 'PDF page 2 original render');
  const pdfOriginalIntegrity = await cdp.evaluate("(() => { const p=document.querySelector('[data-original-source-panel]'); return Boolean(p?.querySelector('a[download][href^=\"data:\"]')) && !p?.querySelector('[contenteditable=\"true\"],textarea,input'); })()");
  if (!pdfOriginalIntegrity) throw new Error('PDF original pane download link or read-only boundary is missing');
  const initialPdfMark = await cdp.evaluate("document.querySelector('[data-original-page-mark=\"2\"]')?.textContent.trim()");
  if (!initialPdfMark?.includes('标记为本题原页')) throw new Error('unconfirmed PDF page guess was shown as confirmed');
  await click('[data-original-page-mark="2"]');
  const pdfMapping = `(async () => { const p=await import('/src/modules/proof/index.js'); const d=await p.get(${JSON.stringify(pdfDraftId)}); return {pages:d.sourcePages || [],page:d.sourcePage,status:d.sourceMappingStatus}; })()`;
  await waitFor(() => cdp.evaluate(pdfMapping).then((v) => v.status === 'teacher-confirmed' && v.page === 2 && v.pages.includes(2)), 'PDF page 2 mapping save');
  await cdp.send('Page.reload');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.app') && document.querySelector('[data-main]'))"), 'review screen after PDF reload');
  const pdfIndexAfterReload = (await pendingDrafts()).findIndex((d) => d.id === pdfDraftId);
  await clickDraftThumb(pdfDraftId);
  await openOriginalSourcePanel();
  await waitFor(() => cdp.evaluate("document.querySelector('[data-original-page-picker]')?.value === '2'"), 'PDF confirmed page after reload');
  pass('PDF original source: all-page navigation, manual page confirmation and reload persistence');

  // Save/reopen: verify every synthetic route survived a full browser page reload.
  stage = 'save and reopen';
  await navigate('#proof');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-main]'))"), 'review queue');
  await cdp.send('Page.reload');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.app') && document.querySelector('[data-main]'))"), 'reopened review screen', 45000);
  rows = await pendingDrafts();
  for (const token of ['LOCAL_IMAGE_AMBIGUITY_TOKEN_A', 'LOCAL_DOCX_ACCEPTANCE_TOKEN', 'LOCAL_DOCX_CROSS_PAGE_TOKEN', 'LOCAL_XLSX_ACCEPTANCE_TOKEN', 'LOCAL_PDF_SOURCE_NAV_TOKEN']) {
    if (!rows.some((d) => [d.stem, ...(d.options || []), d.answer, d.solution].join(' ').includes(token))) throw new Error('draft did not survive reload: ' + token);
  }
  pass('IndexedDB draft persistence across page reload');

  // Offline: let the service worker control one online reload so all loaded modules are cached.
  stage = 'offline reload and recovery';
  await waitFor(() => cdp.evaluate("Boolean(navigator.serviceWorker?.controller)"), 'service worker control', 45000);
  await cdp.send('Page.reload');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.app') && navigator.serviceWorker?.controller)"), 'online reload under service worker', 45000);
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-main]'))"), 'review queue after controlled reload');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0, connectionType: 'none',
  });
  offline = true;
  await cdp.send('Page.reload');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.app') && navigator.onLine === false)"), 'PWA shell reload while offline', 45000);
  const offlineRows = await offlineDraftRows();
  for (const token of ['LOCAL_IMAGE_AMBIGUITY_TOKEN_A', 'LOCAL_DOCX_ACCEPTANCE_TOKEN', 'LOCAL_XLSX_ACCEPTANCE_TOKEN', 'LOCAL_PDF_SOURCE_NAV_TOKEN']) {
    if (!offlineRows.some((d) => String(d.stem).includes(token))) throw new Error('offline IndexedDB recovery lost draft: ' + token);
  }
  const offlineDocxIndex = (await pendingDrafts()).findIndex((d) => d.id === docxDraft.id);
  await clickDraftThumb(docxDraft.id);
  await openOriginalSourcePanel();
  await waitFor(() => cdp.evaluate("document.querySelectorAll('[data-docx-original-preview] section.docx').length === 2"), 'offline DOCX original preview from cached vendor files', 45000);
  pass('service-worker offline reload, IndexedDB recovery and offline Word original preview');

  console.log(JSON.stringify({
    ok: true,
    mode: 'isolated-edge-synthetic-browser',
    checks,
    sampleDataRead: false,
    cloudOcrCalled: false,
    externalNetworkUsedForFixtures: false,
    offlineReloadVerified: true,
    profileIsTemporary: true,
  }, null, 2));
} catch (error) {
  console.error('local browser acceptance failed at stage=' + stage + ': ' + (error?.message || error));
  const runtimeErrors = cdp?.events?.filter((event) => event.method === 'Runtime.exceptionThrown').length ?? 0;
  console.error('browserRuntimeExceptions=' + runtimeErrors);
  process.exitCode = 1;
} finally {
  if (offline && cdp) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'wifi',
    }).catch(() => {});
  }
  cdp?.close();
  stopTree(browser);
  stopTree(server);
  await sleep(300);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
