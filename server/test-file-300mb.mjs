// 300MB 分片上传实测：8MB × 37 + 4MB = 300MB
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8801;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-300-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root,
  env: { ...process.env, PORT: String(port), DATA_DIR: join(dir, 'data'), STATE_FILE: join(dir, 'state.json'), DB_FILE: join(dir, 'state.db') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp() {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(base + '/health'); if (r.ok) return; } catch {} await sleep(100); }
  throw new Error('server did not start');
}
async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(`${path}: ${data.error || r.status}`);
  return data;
}
const assert = (c, m) => { if (!c) throw new Error(m); };
let fileId = null;

try {
  await waitUp();
  const suffix = Date.now().toString(36);
  const t = await call('/api/teacher/register', { method: 'POST', body: { name: '大文件老师', username: 'big_' + suffix, password: 'Pass12345' } });
  const size = 300 * 1024 * 1024;
  const init = await call('/api/files/init', { method: 'POST', token: t.token, body: { name: '300mb.pdf', size, mime: 'application/octet-stream' } });
  fileId = init.id;
  const earlyComplete = await fetch(base + `/api/files/${init.id}/complete`, { method: 'POST', headers: { authorization: `Bearer ${t.token}`, 'content-type': 'application/json' }, body: '{}' });
  assert(earlyComplete.status === 409, '未上传完成时 complete 必须拒绝');
  const earlyDownload = await fetch(base + `/api/files/${init.id}`, { headers: { authorization: `Bearer ${t.token}` } });
  assert(earlyDownload.status === 409, '未上传完成时不能下载不完整文件');
  const chunk = Buffer.alloc(8 * 1024 * 1024, 7);
  let sent = 0;
  while (sent < size) {
    const len = Math.min(chunk.length, size - sent);
    const body = len === chunk.length ? chunk : chunk.subarray(0, len);
    const r = await fetch(`${base}/api/files/${init.id}/chunk?offset=${sent}`, { method: 'PUT', headers: { authorization: `Bearer ${t.token}`, 'content-type': 'application/octet-stream' }, body });
    const data = await r.json();
    if (!r.ok) throw new Error(`chunk ${sent}: ${data.error}`);
    sent = data.received;
    if (sent % (64 * 1024 * 1024) < 8 * 1024 * 1024) console.log(`uploaded ${(sent / 1024 / 1024).toFixed(0)}MB`);
  }
  const done = await call(`/api/files/${init.id}/complete`, { method: 'POST', token: t.token, body: {} });
  const local = statSync(join(dir, 'data', 'files', init.id)).size;
  assert(done.file.size === size, 'server file size mismatch');
  assert(local === size, 'disk file size mismatch');
  console.log(JSON.stringify({ ok: true, sizeMB: size / 1024 / 1024, received: sent, disk: local, id: init.id }, null, 2));
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  try { if (fileId) rmSync(join(dir, 'data', 'files', fileId), { force: true }); } catch {}
}
