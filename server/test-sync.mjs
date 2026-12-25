// 双端同步回归：推→拉→再推→删除下发，不产生假冲突或丢变更。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8806;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-sync-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root, env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json') }, stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch {} await sleep(100); }
  const sfx = Date.now().toString(36);
  const reg = await call('/api/teacher/register', { method: 'POST', body: { name: '双端老师', username: 'sync_' + sfx, password: 'Pass12345' } });
  const login2 = await call('/api/teacher/login', { method: 'POST', body: { username: 'sync_' + sfx, password: 'Pass12345' } });
  const cls = await call('/api/classes', { method: 'POST', token: reg.data.token, body: { name: '双端班' } });
  const qid = 'sync-' + sfx;
  const q = { id: qid, stem: '原题', subject: 'math', parts: [{ answer: '1' }], updatedAt: new Date().toISOString() };

  const p1 = await call('/api/sync/push', { method: 'POST', token: reg.data.token, body: { changes: [{ entity: 'question', entityId: qid, op: 'upsert', baseRev: 0, classId: cls.data.class.id, payload: q }] } });
  assert(p1.data.accepted.length === 1 && p1.data.accepted[0].rev === 1, '第一次 push 应 rev=1');
  assert(typeof p1.data.pushCursor === 'number', 'push 必须返回 pushCursor');

  const a1 = await call('/api/sync/pull?cursor=0', { token: login2.data.token });
  assert(a1.data.changes.some((x) => x.entityId === qid && x.rev === 1), '第二端应拉到 rev=1');

  const p2 = await call('/api/sync/push', { method: 'POST', token: login2.data.token, body: { changes: [{ entity: 'question', entityId: qid, op: 'upsert', baseRev: 1, classId: cls.data.class.id, payload: { ...q, stem: '第二端改' } }] } });
  assert(p2.data.conflicts.length === 0 && p2.data.accepted.length === 1 && p2.data.accepted[0].rev === 2, '第二端改不应假冲突，rev 应=2');

  const a2 = await call('/api/sync/pull?cursor=0', { token: reg.data.token });
  assert(a2.data.changes.some((x) => x.entityId === qid && x.rev === 2), '第一端应拉到 rev=2');

  const del = await call('/api/sync/push', { method: 'POST', token: reg.data.token, body: { changes: [{ entity: 'question', entityId: qid, op: 'delete', baseRev: 2, classId: cls.data.class.id }] } });
  assert(del.data.accepted.length === 1, '删除应被接受');

  const a3 = await call('/api/sync/pull?cursor=0', { token: login2.data.token });
  assert(a3.data.changes.some((x) => x.entityId === qid && x.op === 'delete'), '第二端应拉到删除');

  console.log(JSON.stringify({ ok: true, push: p1.data.accepted[0].rev, edit: p2.data.accepted[0].rev, delete: del.data.accepted[0].rev, changes: a3.data.changes.length }, null, 2));
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
