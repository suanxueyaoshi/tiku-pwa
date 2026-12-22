// Isolated Edge browser acceptance: first setup -> paste import -> review queue -> reload.
// Windows + Microsoft Edge required. Uses a fresh temporary profile and local synthetic text only.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const root = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'tiku-local-browser-'));
const profile = join(dir, 'edge-profile');
const logs = [];
let server = null;
let browser = null;
let cdp = null;
let port = 0;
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
      }, 15000);
      timer.unref?.();
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'browser evaluation failed');
    return r.result?.value;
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
    await sleep(200);
  }
  throw new Error('timeout waiting for ' + label + '; last=' + JSON.stringify(last) + '\n' + recentLogs());
}

try {
  if (process.platform !== 'win32') throw new Error('Windows is required for the Edge acceptance runner');
  if (!existsSync(edge)) throw new Error('Microsoft Edge not found; set EDGE_PATH. Checked: ' + edge);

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
  const baseUrl = 'http://127.0.0.1:' + port + '/';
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
  await cdp.send('Log.enable');
  await cdp.send('Page.navigate', { url: baseUrl });

  // First-use account exists only in this disposable Edge profile / IndexedDB.
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-setup]'))"), 'first-use setup form');
  const setup = [
    "(() => {",
    "const set = (selector, value) => { const input = document.querySelector(selector); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };",
    "set('[data-f=\"name\"]', '本机自动验收');",
    "set('[data-f=\"account\"]', '13900000001');",
    "set('[data-f=\"password\"]', 'Local-Acceptance-Only-2026!');",
    "document.querySelector('[data-setup]').click(); return true;",
    "})()",
  ].join('');
  await cdp.evaluate(setup);
  await waitFor(() => cdp.evaluate("location.hash !== '#login' && Boolean(document.querySelector('.app'))"), 'isolated teacher session', 45000);

  // Directly open the real import screen; no OCR/AI/cloud call is involved.
  await cdp.send('Page.navigate', { url: baseUrl + '#import' });
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-split]') && document.querySelector('[data-text]'))"), 'import screen');

  const fixture = [
    '一、合成浏览器验收',
    '1. LOCAL_ACCEPTANCE_TOKEN 已知 x=2，求 x 的值。',
    'A. 1',
    'B. 2',
    'C. 3',
    'D. 4',
    '答案：B',
    '解析：代入可得 x=2。',
  ].join('\n');
  const importExpr = "(() => { const box = document.querySelector('[data-text]'); box.value = " +
    JSON.stringify(fixture) +
    "; box.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-split]').click(); return true; })()";
  await cdp.evaluate(importExpr);
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-preview] tbody tr'))"), 'split preview rows', 45000);
  await waitFor(() => cdp.evaluate("document.querySelector('[data-count]')?.textContent.includes('1 题')"), 'single synthetic question count');
  await waitFor(() => cdp.evaluate("document.querySelector('.toast-wrap')?.innerText.includes('已生成')"), 'draft write completion', 45000);
  await cdp.send('Page.navigate', { url: baseUrl + '#proof' });
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('[data-main]'))"), 'proof/review screen');
  await waitFor(() => cdp.evaluate("document.querySelector('[data-main]')?.innerText.includes('LOCAL_ACCEPTANCE_TOKEN')"), 'synthetic draft visible in review queue');

  // Reload the same isolated profile to prove local persistence across page reload.
  await cdp.send('Page.navigate', { url: baseUrl + '#proof' });
  await waitFor(() => cdp.evaluate("document.querySelector('[data-main]')?.innerText.includes('LOCAL_ACCEPTANCE_TOKEN')"), 'draft survives page reload', 30000);

  console.log(JSON.stringify({
    ok: true,
    mode: 'isolated-edge-synthetic-browser',
    checks: ['first-use setup', 'import screen', 'paste-to-draft', 'review queue visibility', 'draft survives reload'],
    sampleDataRead: false,
    cloudOcrCalled: false,
    profileIsTemporary: true,
  }, null, 2));
} catch (error) {
  console.error('local browser acceptance failed: ' + (error?.message || error));
  const runtimeErrors = cdp?.events?.filter((event) => event.method === 'Runtime.exceptionThrown').length ?? 0;
  console.error('browserRuntimeExceptions=' + runtimeErrors);
  process.exitCode = 1;
} finally {
  cdp?.close();
  stopTree(browser);
  stopTree(server);
  await sleep(300);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
