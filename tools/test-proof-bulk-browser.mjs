// 批量快速入库浏览器交互验收：低可信度确认 / 取消 / 硬阻断 / 查重确认
// 用法：node tools/test-proof-bulk-browser.mjs
// 需要 Chromium/Chrome；可用 BROWSER_PATH 指定路径。没有浏览器时明确 SKIP，不伪造通过。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const PORT = 5177;
const PAGE = `http://127.0.0.1:${PORT}/index.html`;
const BROWSER = [
  process.env.BROWSER_PATH,
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
].filter(Boolean).find((p) => existsSync(p));

const LOW_STEM = '低可信度验收题：请填写一个数字。';
const BLOCK_STEM = '硬阻断验收题：这道题来自 PDF 但没有原页证据。';
const DUP_STEM = '查重验收题：这是一道用于批量查重确认的干净题目，答案完整。';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logs = [];
const checks = [];
let staticServer = null;
let ownsStatic = false;
let browser = null;
let cdp = null;
let devtoolsPort = 0;
let dir = '';

function capture(child, name) {
  child.stdout?.on('data', (d) => logs.push(`[${name}] ${d}`));
  child.stderr?.on('data', (d) => logs.push(`[${name}] ${d}`));
  child.on('error', (e) => logs.push(`[${name}] error ${e.message}`));
  child.on('exit', (code, signal) => logs.push(`[${name}] exit code=${code} signal=${signal}`));
}

function stopTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

function recentLogs() {
  return logs.slice(-30).join('').slice(-4000);
}

class Cdp {
  constructor(url) {
    this.nextId = 0;
    this.pending = new Map();
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', (ev) => {
      let raw = ev.data;
      if (typeof raw !== 'string') raw = Buffer.from(raw).toString('utf8');
      const msg = JSON.parse(raw);
      if (!msg.id) return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else p.resolve(msg.result);
    });
  }

  async open() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket open timeout')), 10000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP websocket error')); }, { once: true });
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 20000).unref?.();
    });
  }

  close() { try { this.ws.close(); } catch { /* already closed */ } }
}

async function evaluate(expression) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error(d.exception?.description || d.text || 'Runtime.evaluate failed');
  }
  return r.result?.value;
}

async function waitFor(expression, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await evaluate(`Boolean(${expression})`)) return; } catch { /* context race */ }
    await sleep(100);
  }
  throw new Error(`等待超时：${expression}\n${recentLogs()}`);
}

async function clickRow(stem) {
  const ok = await evaluate(`(() => {
    const tr = [...document.querySelectorAll('tr[data-row]')]
      .find((x) => x.textContent.includes(${JSON.stringify(stem)}));
    if (!tr) return false;
    const btn = tr.querySelector('[data-ok]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert.equal(ok, true, `找不到批量行：${stem}`);
}

async function modal() {
  await waitFor(`document.querySelector('.ask-confirm')`);
  return evaluate(`(() => {
    const m = document.querySelector('.ask-confirm');
    return {
      title: m?.querySelector('b')?.textContent?.trim() || '',
      text: m?.querySelector('p')?.textContent?.trim() || '',
    };
  })()`);
}

async function clickModal(selector) {
  const ok = await evaluate(`(() => {
    const b = document.querySelector('.ask-confirm ${selector}');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  assert.equal(ok, true, `弹窗按钮不存在：${selector}`);
  await waitFor(`!document.querySelector('.ask-confirm')`);
}

async function snapshot(stem) {
  return evaluate(`(async () => {
    const proof = await import('/src/modules/proof/index.js');
    const bank = await import('/src/modules/bank/index.js');
    const pending = (await proof.list({ status: 'pending' }))
      .filter((d) => d.stem === ${JSON.stringify(stem)}).length;
    const bankRows = (await bank.list({ limit: 5000 })).rows
      .filter((q) => q.stem === ${JSON.stringify(stem)}).length;
    return { pending, bank: bankRows };
  })()`);
}

function check(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    checks.push(name);
    console.log(`  ✓ ${name}`);
  });
}

async function startStatic() {
  const ready = async () => {
    try { return (await fetch(PAGE)).ok; } catch { return false; }
  };
  if (await ready()) return;
  staticServer = spawn(process.execPath, [join(ROOT, 'tools/dev-server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', IDLE_MIN: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  ownsStatic = true;
  capture(staticServer, 'static');
  for (let i = 0; i < 100; i += 1) {
    if (await ready()) return;
    await sleep(100);
  }
  throw new Error(`静态服务未就绪：${PAGE}\n${recentLogs()}`);
}

async function closeBrowser() {
  if (!browser) return;
  if (devtoolsPort) {
    try {
      const info = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/version`)).json();
      if (info.webSocketDebuggerUrl) {
        const b = new Cdp(info.webSocketDebuggerUrl);
        await b.open();
        await b.send('Browser.close');
        b.close();
      }
    } catch { /* fallback */ }
  }
  cdp?.close();
  stopTree(browser);
}

async function main() {
  if (!BROWSER) {
    console.log(JSON.stringify({ ok: true, skipped: true, reason: '未找到 Chromium/Chrome；请设置 BROWSER_PATH' }, null, 2));
    return;
  }

  await startStatic();
  dir = mkdtempSync(join(tmpdir(), 'tiku-proof-bulk-'));
  const profile = join(dir, 'profile');
  browser = spawn(BROWSER, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--remote-debugging-port=0', '--remote-allow-origins=*',
    '--window-size=1400,1000', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  capture(browser, 'browser');

  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 300; i += 1) {
    if (existsSync(portFile)) {
      const p = Number(readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0]);
      if (p) { devtoolsPort = p; break; }
    }
    await sleep(100);
  }
  if (!devtoolsPort) throw new Error(`浏览器 DevTools 端口未就绪\n${recentLogs()}`);

  let target = null;
  for (let i = 0; i < 100; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
      if (target?.webSocketDebuggerUrl) break;
    } catch { /* retry */ }
    await sleep(100);
  }
  if (!target?.webSocketDebuggerUrl) throw new Error(`浏览器页面目标未找到\n${recentLogs()}`);

  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: PAGE });
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('#app')`, 20000);
  await waitFor(`!!document.querySelector('[data-setup], [data-login]')`, 20000);

  const seeded = await evaluate(`(async () => {
    const auth = await import('/src/modules/auth/index.js');
    const proof = await import('/src/modules/proof/index.js');
    const bank = await import('/src/modules/bank/index.js');
    const shell = await import('/src/modules/shell/index.js');
    const account = '13900000021';
    const password = 'TestPass123';
    try {
      await auth.bootstrapAdmin({ name: '批量验收老师', account, password });
    } catch (e) {
      if (e.code !== 'E_CONFLICT') throw e;
    }
    await auth.loginTeacher({ account, password });
    await bank.save({
      no: '0', stem: ${JSON.stringify(DUP_STEM)}, type: 'fill', options: [], answer: '1',
      parts: [{ no: '', stem: '', answer: '1', solution: '', score: 5 }],
      subject: 'math', source: '粘贴导入',
    });
    const added = await proof.addDrafts([
      { no: '1', stem: ${JSON.stringify(LOW_STEM)}, type: 'fill', answer: '1', confidence: 40, source: '粘贴导入', subject: 'math' },
      { no: '2', stem: ${JSON.stringify(BLOCK_STEM)}, type: 'fill', answer: '2', confidence: 95, source: 'PDF 导入 · 无凭证.pdf', subject: 'math' },
      { no: '3', stem: ${JSON.stringify(DUP_STEM)}, type: 'fill', answer: '1', confidence: 95, source: '粘贴导入', subject: 'math' },
    ]);
    await shell.goScreen('proof');
    return { added: added.ids.length };
  })()`);
  assert.equal(seeded.added, 3);

  await waitFor(`!!document.querySelector('[data-bulk]') && document.querySelectorAll('tr[data-row]').length === 0`);
  await evaluate(`document.querySelector('[data-bulk]').click()`);
  await waitFor(`document.querySelectorAll('tr[data-row]').length === 3`);

  await check('老师点击批量入库后，低可信度题出现风险提示', async () => {
    await clickRow(LOW_STEM);
    const m = await modal();
    assert.match(m.title, /有疑点/);
    assert.match(m.text, /综合可信度 40/);
    assert.match(m.text, /批量入库同样要逐题确认/);
  });

  await check('老师取消时低可信度题不入库，仍保持待校对', async () => {
    await clickModal('[data-no]');
    const s = await snapshot(LOW_STEM);
    assert.deepEqual(s, { pending: 1, bank: 0 });
  });

  await check('老师确认后低可信度题正常入库', async () => {
    await clickRow(LOW_STEM);
    const m = await modal();
    assert.match(m.text, /综合可信度 40/);
    await clickModal('[data-yes]');
    for (let i = 0; i < 50; i += 1) {
      const s = await snapshot(LOW_STEM);
      if (s.pending === 0 && s.bank === 1) return;
      await sleep(100);
    }
    const s = await snapshot(LOW_STEM);
    assert.deepEqual(s, { pending: 0, bank: 1 });
  });

  await check('硬阻断仍然有效：不能入库，仍保持待校对', async () => {
    await clickRow(BLOCK_STEM);
    const m = await modal();
    assert.match(m.title, /已拦下/);
    assert.match(m.text, /不能入库/);
    assert.match(m.text, /没有原页证据/);
    await clickModal('[data-no]');
    const s = await snapshot(BLOCK_STEM);
    assert.deepEqual(s, { pending: 1, bank: 0 });
  });

  await check('重复题目仍然需要查重确认，取消后不入库', async () => {
    await clickRow(DUP_STEM);
    const m = await modal();
    assert.match(m.text, /发现几乎一样的题/);
    await clickModal('[data-no]');
    const s = await snapshot(DUP_STEM);
    assert.deepEqual(s, { pending: 1, bank: 1 });
  });

  await check('重复题目确认后可以入库', async () => {
    await clickRow(DUP_STEM);
    const m = await modal();
    assert.match(m.text, /发现几乎一样的题/);
    await clickModal('[data-yes]');
    for (let i = 0; i < 50; i += 1) {
      const s = await snapshot(DUP_STEM);
      if (s.pending === 0 && s.bank === 2) return;
      await sleep(100);
    }
    const s = await snapshot(DUP_STEM);
    assert.deepEqual(s, { pending: 0, bank: 2 });
  });

  console.log(JSON.stringify({
    ok: true,
    browser: BROWSER,
    url: PAGE,
    checks,
  }, null, 2));
}

try {
  await main();
} catch (e) {
  console.error(`验收失败：${e.message}`);
  console.error(recentLogs());
  process.exitCode = 1;
} finally {
  await closeBrowser();
  if (ownsStatic) stopTree(staticServer);
  await sleep(300);
  if (dir) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch (e) { console.error('cleanup warning:', e.message); }
  }
}
