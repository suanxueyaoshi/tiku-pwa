// 首位管理员并发初始化：两个请求同时进入后端后，只允许一个创建成功。
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8820;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-admin-bootstrap-race-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root,
  env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), ADMIN_BOOTSTRAP_CODE: 'race-bootstrap-secret' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/health')).ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('server did not start');
}
function startPartial(body) {
  let finish;
  const promise = new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = request(base + '/api/admin/bootstrap', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch {}
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', reject);
    const cut = Math.max(1, Math.floor(payload.length / 2));
    req.write(payload.slice(0, cut));
    finish = () => req.end(payload.slice(cut));
  });
  return { promise, finish: () => finish() };
}
try {
  await waitUp();
  // 两个请求先都只发送半截请求体，确保它们同时抵达初始化入口；
  // 再一起补齐请求体，稳定复现“先检查、后 await、再创建”的竞态。
  const requests = [
    { username: 'race_admin_a', password: 'race-pass-123', name: '并发管理员甲', code: 'race-bootstrap-secret' },
    { username: 'race_admin_b', password: 'race-pass-123', name: '并发管理员乙', code: 'race-bootstrap-secret' },
  ];
  const pending = requests.map((body) => startPartial(body));
  await sleep(150);
  for (const item of pending) item.finish();
  const results = await Promise.all(pending.map((x) => x.promise));
  assert.equal(results.filter((x) => x.status === 201).length, 1, '并发初始化只能有一个成功');
  assert.equal(results.filter((x) => x.status === 409 && x.data.error === 'admin_exists').length, 1, '另一个请求必须被拒绝');
  const winner = results.find((x) => x.status === 201);
  const users = await fetch(base + '/api/admin/users', { headers: { authorization: `Bearer ${winner.data.token}` } }).then((r) => r.json());
  assert.equal(users.users.length, 1, '最终只能存在一个管理员账号');
  assert.equal(users.users[0].username, winner.data.user.name === '并发管理员甲' ? 'race_admin_a' : 'race_admin_b');
  console.log(JSON.stringify({ ok: true, created: 1, rejected: 1, finalAdminCount: users.users.length }, null, 2));
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
