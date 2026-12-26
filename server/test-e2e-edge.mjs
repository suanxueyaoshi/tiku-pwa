// 浏览器级本地 E2E：3 个独立 Edge 配置，老师 push / 第二设备 update / 第三设备冲突
// 需要 Windows Edge；找不到时跳过（CI Linux 不会跑这个脚本）。
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 5189;
const apiPort = 8804;
const root = join(import.meta.dirname, '..');
const base = `http://127.0.0.1:${apiPort}`;
const pwaOrigin = `http://127.0.0.1:${port}`;
const pwa = `${pwaOrigin}/server/browser-test.html`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-e2e-'));
const server = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root, env: { ...process.env, PORT: String(apiPort), STATE_FILE: join(dir, 'state.json'), CORS_ORIGIN: `http://127.0.0.1:${port}` }, stdio: ['ignore', 'pipe', 'pipe'],
});
const web = spawn(process.execPath, [join(root, 'tools/dev-server.mjs')], {
  cwd: root,
  env: { ...process.env, PORT: String(port), AI_BACKEND: base },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || r.status);
  return data;
}
function browser(url, profile) {
  const dom = spawnSync(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--virtual-time-budget=6000', `--user-data-dir=${profile}`, '--dump-dom', url], { encoding: 'utf8', timeout: 30000 }).stdout || '';
  const m = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/);
  if (!m) return { ok: false, error: 'no pre output' };
  try { return JSON.parse(m[1]); } catch { return { ok: false, error: 'bad json' }; }
}
try {
  let apiReady = false;
  for (let i = 0; i < 60 && !apiReady; i++) {
    try { apiReady = (await fetch(base + '/health')).ok; } catch {}
    if (!apiReady) await sleep(100);
  }
  assert(apiReady, '同步 API 服务启动失败');
  let webReady = false;
  for (let i = 0; i < 60 && !webReady; i++) {
    try { webReady = (await fetch(pwa)).ok; } catch {}
    if (!webReady) await sleep(100);
  }
  assert(webReady, '独立 PWA 测试页面启动失败');
  const sfx = Date.now().toString(36);
  const t = await api('/api/teacher/register', { method: 'POST', body: { name: 'E2E老师', username: 'e2e_' + sfx, password: 'Pass12345' } });
  const c = await api('/api/classes', { method: 'POST', token: t.token, body: { name: 'E2E班' } });
  const qid = 'e2e-' + sfx;
  const q = `role=teacher&u=e2e_${sfx}&p=Pass12345&classId=${c.class.id}&qid=${qid}&server=${encodeURIComponent(pwaOrigin)}`;
  const r1 = browser(`${pwa}?${q}&device=T1&action=push`, join(dir, 'p1'));
  const r2 = browser(`${pwa}?${q}&device=T2&action=update&stem=E2E改`, join(dir, 'p2'));
  const r3 = browser(`${pwa}?${q}&device=T3&action=conflict&baseRev=1`, join(dir, 'p3'));
  assert(r1.ok && r1.push?.accepted?.length === 1, '浏览器 push 失败');
  assert(r2.ok && r2.push?.accepted?.length === 1, '浏览器 update 失败');
  assert(r3.ok && r3.conflict, '浏览器冲突失败');
  console.log(JSON.stringify({ ok: true, push: r1.push.accepted.length, update: r2.push.accepted.length, conflict: Boolean(r3.conflict) }, null, 2));
} finally {
  server.kill();
  web.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
