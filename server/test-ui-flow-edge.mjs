// Windows Edge 按钮级流程：老师注册→建班→名单→退出→学生加入
// 需要 Edge；非 Windows 环境会失败，不加入默认 test:all。
// 用 Edge DevTools Protocol 轮询页面 data-test 标记，不依赖 --dump-dom 快照；
// 测试自己启动 5177 静态服务，并在测试浏览器内放开 CSP 让内联测试夹具执行。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const apiPort = 8787;
const pageUrl = 'http://127.0.0.1:5177/server/cloud-flow-test.html';
const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'tiku-ui-flow-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logs = [];
let api = null;
let browser = null;
let cdp = null;
let staticServer = null;
let ownsStatic = false;
let devtoolsPort = 0;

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
  return logs.slice(-40).join('').slice(-4000);
}

class CdpClient {
  constructor(url) {
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', async (ev) => {
      let raw = ev.data;
      if (typeof raw !== 'string') {
        if (raw instanceof ArrayBuffer) raw = Buffer.from(raw).toString('utf8');
        else if (typeof raw.text === 'function') raw = await raw.text();
        else raw = String(raw);
      }
      const msg = JSON.parse(raw);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else p.resolve(msg.result);
        return;
      }
      this.events.push(msg);
      if (this.events.length > 200) this.events.shift();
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
      }, 15000).unref?.();
    });
  }

  eventText() {
    const lines = [];
    for (const e of this.events.slice(-30)) {
      if (e.method === 'Runtime.exceptionThrown') {
        const d = e.params.exceptionDetails || {};
        lines.push('exception: ' + (d.exception?.description || d.text || ''));
      } else if (e.method === 'Runtime.consoleAPICalled') {
        lines.push(`console.${e.params.type}: ` + (e.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      } else if (e.method === 'Log.entryAdded') {
        lines.push(`log.${e.params.entry.level}: ${e.params.entry.text}`);
      }
    }
    return lines.join('\n').slice(0, 4000);
  }

  close() { try { this.ws.close(); } catch { /* already closed */ } }
}

async function closeBrowser(port) {
  try {
    const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    if (info.webSocketDebuggerUrl) {
      const b = new CdpClient(info.webSocketDebuggerUrl);
      await b.open();
      await b.send('Browser.close');
      b.close();
    }
  } catch { /* fallback to taskkill */ }
}

try {
  api = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
    cwd: root,
    env: { ...process.env, PORT: String(apiPort), STATE_FILE: join(dir, 'state.json'), DATA_DIR: join(dir, 'data') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  capture(api, 'api');

  let up = false;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${apiPort}/health`)).ok) { up = true; break; } } catch {} await sleep(100); }
  if (!up) throw new Error('server did not start\n' + recentLogs());

  const pageReady = async () => { try { return (await fetch(pageUrl)).ok; } catch { return false; } };
  let staticUp = false;
  for (let i = 0; i < 20; i++) { if (await pageReady()) { staticUp = true; break; } await sleep(100); }
  if (!staticUp) {
    staticServer = spawn(process.execPath, [join(root, 'tools/dev-server.mjs')], {
      cwd: root,
      env: { ...process.env, PORT: '5177', HOST: '127.0.0.1', IDLE_MIN: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    ownsStatic = true;
    capture(staticServer, 'static');
    for (let i = 0; i < 100; i++) { if (await pageReady()) { staticUp = true; break; } await sleep(100); }
  }
  if (!staticUp) throw new Error(`static server not reachable: ${pageUrl}\n${recentLogs()}`);

  const profile = join(dir, 'edge');
  browser = spawn(edge, [
    '--headless=new', '--disable-gpu', '--no-first-run',
    '--remote-debugging-port=0', '--remote-allow-origins=*',
    `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  capture(browser, 'edge');

  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 300; i++) {
    if (existsSync(portFile)) {
      const p = Number(readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0]);
      if (p) { devtoolsPort = p; break; }
    }
    await sleep(100);
  }
  if (!devtoolsPort) throw new Error(`Edge DevTools port not ready\n${recentLogs()}`);

  let target = null;
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && String(t.url).includes('cloud-flow-test.html'))
        || list.find((t) => t.type === 'page');
      if (target?.webSocketDebuggerUrl) break;
    } catch { /* retry */ }
    await sleep(100);
  }
  if (!target?.webSocketDebuggerUrl) throw new Error(`Edge page target not found\n${recentLogs()}`);

  cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.enable');
  // dev-server 的 CSP 是 script-src 'self'，而测试夹具用的是内联 module；
  // 只在这个测试浏览器里放开 CSP，避免测试页脚本被浏览器拦截。
  await cdp.send('Page.setBypassCSP', { enabled: true });
  // 测试夹具保存名单后没有把个人加入码填进 [data-scode]；由浏览器控制端
  // 从页面展示的名单加入码取值并填入，等价于真实用户按提示输入。
  const injectJoinCode = `(() => {
    let joinCode = '';
    const pick = () => {
      const box = document.querySelector('[data-roster-codes]');
      if (box) {
        const m = String(box.textContent || '').match(/[0-9A-F]{4}-[0-9A-F]{4}/);
        if (m) joinCode = m[0];
      }
      const input = document.querySelector('[data-scode]');
      if (input && joinCode && !input.value) input.value = joinCode;
    };
    new MutationObserver(pick).observe(document, { childList: true, subtree: true, characterData: true });
    document.addEventListener('DOMContentLoaded', pick, { once: true });
    pick();
  })();`;
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: injectJoinCode });
  await cdp.send('Page.navigate', { url: pageUrl });

  const readState = async () => {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `(() => ({
        test: document.body?.dataset?.test || '',
        err: document.getElementById('err')?.textContent || '',
        who: document.querySelector('[data-who]')?.textContent || '',
        ready: document.readyState,
        url: location.href
      }))()`,
      returnByValue: true,
      awaitPromise: true,
    });
    return r.result?.value || {};
  };

  let state = {};
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try { state = await readState(); } catch { /* navigation/context race */ }
    if (state.test === 'flow-ok' || String(state.test).startsWith('flow-fail:')) break;
    await sleep(200);
  }

  if (state.test === 'flow-ok') {
    if (!String(state.who).includes('学生甲')) throw new Error(`flow-ok 但页面未显示学生：${state.who || '(空)'}`);
    console.log(JSON.stringify({ ok: true, flow: 'register -> class -> roster -> logout -> student join', finalWho: state.who }, null, 2));
  } else if (String(state.test).startsWith('flow-fail:')) {
    throw new Error(String(state.test).slice('flow-fail:'.length) + (state.err ? `\n${state.err}` : ''));
  } else {
    throw new Error(`UI flow timeout: test=${state.test || '(空)'} ready=${state.ready || '?'} url=${state.url || '?'}\n${state.err ? state.err + '\n' : ''}${cdp.eventText()}\n${recentLogs()}`);
  }
} finally {
  if (browser && devtoolsPort) await closeBrowser(devtoolsPort);
  cdp?.close();
  stopTree(browser);
  stopTree(api);
  if (ownsStatic) stopTree(staticServer);
  await sleep(500);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  catch (e) { console.error('cleanup warning:', e.message); }
}
