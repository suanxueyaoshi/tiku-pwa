// 3 客户端云同步冒烟测试：老师 + 学生A + 学生B
// 用法：node server/test-smoke.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8799;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-sync-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root,
  env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 2026-11-15 自检修复：PGlite（STORE=pglite）首次初始化 WASM 在本机实测约 7 秒，
// 原来只等 40×100ms=4 秒必然超时，被误报成「server did not start」。
// 按存储模式给足预算，sqlite 仍几乎立刻返回，不会拖慢其它用例。
const STARTUP_TIMEOUT_MS = process.env.STORE === 'pglite' ? 20000 : 6000;
async function waitUp() {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try { const r = await fetch(base + '/health'); if (r.ok) return; } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`server did not start（等了 ${STARTUP_TIMEOUT_MS}ms，STORE=${process.env.STORE || 'sqlite'}）`);
}
async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`${path}: ${data.error || r.status}`);
  return data;
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

try {
  await waitUp();
  const suffix = Date.now().toString(36);
  const teacher = await call('/api/teacher/register', { method: 'POST', body: { name: '老师', username: 't_' + suffix, password: 'Pass12345' } });
  const c = await call('/api/classes', { method: 'POST', token: teacher.token, body: { name: '测试班' } });
  const roster = await call(`/api/classes/${c.class.id}/roster`, { method: 'POST', token: teacher.token, body: { students: [{ name: '学生A', studentNo: 'A1' }, { name: '学生B', studentNo: 'B1' }] } });
  const codeOf = (n) => roster.roster.find((x) => x.name === n)?.joinCode;
  let wrong = 0;
  try { await call('/api/student/join', { method: 'POST', body: { code: c.class.code, name: '学生A' } }); } catch (e) { wrong = e.message.includes('join_code_required') ? 1 : 0; }
  assert(wrong === 1, '名单模式下缺个人加入码必须 401 join_code_required');
  const a = await call('/api/student/join', { method: 'POST', body: { code: c.class.code, name: '学生A', studentNo: 'A1', joinCode: codeOf('学生A') } });
  const b = await call('/api/student/join', { method: 'POST', body: { code: c.class.code, name: '学生B', studentNo: 'B1', joinCode: codeOf('学生B') } });
  assert(a.user.id !== b.user.id, '两个学生必须是不同账号');

  const q = { id: 'q_' + suffix, stem: '原题', subject: 'math', visibility: 'school', parts: [{ answer: '1' }], updatedAt: new Date().toISOString() };
  await call('/api/sync/push', { method: 'POST', token: teacher.token, body: { changes: [{ entity: 'question', entityId: q.id, op: 'upsert', baseRev: 0, classId: c.class.id, payload: q }] } });

  const pa = await call('/api/sync/pull?cursor=0', { token: a.token });
  const pb = await call('/api/sync/pull?cursor=0', { token: b.token });
  assert(pa.changes.some((x) => x.entityId === q.id), '学生A应拉到题');
  assert(pb.changes.some((x) => x.entityId === q.id), '学生B应拉到题');

  let leakBlocked = 0;
  try { await call('/api/sync/push', { method: 'POST', token: a.token, body: { changes: [{ entity: 'question', entityId: q.id, op: 'upsert', baseRev: 999, classId: c.class.id, payload: { ...q, stem: '试图偷看' } }] } }); } catch (e) { leakBlocked = e.message.includes('student_read_only') ? 1 : 0; }
  assert(leakBlocked === 1, '学生 push 题目必须 403 student_read_only');

  const t2 = await call('/api/teacher/login', { method: 'POST', body: { username: 't_' + suffix, password: 'Pass12345' } });
  const conflict = await call('/api/sync/push', { method: 'POST', token: t2.token, body: { changes: [{ entity: 'question', entityId: q.id, op: 'upsert', baseRev: 0, classId: c.class.id, payload: { ...q, stem: '老师第二版' } }] } });
  assert(conflict.conflicts.length === 1, '第二台设备应撞冲突');
  assert(conflict.conflicts[0].local.stem === '老师第二版', '冲突要带本机版');
  assert(conflict.conflicts[0].cloud.stem === '原题', '冲突要带云端版');
  assert(Boolean(conflict.conflicts[0].cloudAt), '冲突要带云端时间');

  const resolve = await call('/api/sync/push', { method: 'POST', token: t2.token, body: { changes: [{ entity: 'question', entityId: q.id, op: 'upsert', baseRev: conflict.conflicts[0].cloudRev, classId: c.class.id, payload: { ...q, stem: '最终版' } }] } });
  assert(resolve.accepted.length === 1, '冲突后选本机应被接受');
  assert(resolve.pushCursor >= 1, 'push 必须返回 pushCursor');
  assert(resolve.accepted[0].rev === Number(resolve.accepted[0].rev), 'accepted 必须带 rev');

  let rejectedBlocked = 0;
  try { await call('/api/sync/push', { method: 'POST', token: a.token, body: { changes: [{ entity: 'question', entityId: q.id, op: 'upsert', baseRev: resolve.accepted[0].rev, classId: c.class.id, payload: { ...q, stem: '学生越权改' } }] } }); } catch (e) { rejectedBlocked = e.message.includes('student_read_only') ? 1 : 0; }
  assert(rejectedBlocked === 1, '学生越权改必须 403 student_read_only');

  const del = await call('/api/sync/push', { method: 'POST', token: teacher.token, body: { changes: [{ entity: 'question', entityId: q.id, op: 'delete', baseRev: resolve.accepted[0].rev, classId: c.class.id }] } });
  assert(del.accepted.length === 1, '删除应被接受');
  const pd = await call('/api/sync/pull?cursor=0', { token: a.token });
  assert(pd.changes.some((x) => x.entityId === q.id && x.op === 'delete'), '学生必须拉到删除变更');

  const p0 = await call('/api/presence', { method: 'POST', token: teacher.token, body: { deviceId: 'device-T' } });
  const p1 = await call('/api/presence', { method: 'POST', token: a.token, body: { deviceId: 'device-A' } });
  const p2 = await call('/api/presence', { method: 'POST', token: b.token, body: { deviceId: 'device-B' } });
  assert(p2.total >= 3, '在线人数应至少 3');
  console.log(JSON.stringify({ ok: true, classCode: c.class.code, pulledA: pa.changes.length, pulledB: pb.changes.length, conflict: conflict.conflicts[0].local.stem + ' vs ' + conflict.conflicts[0].cloud.stem, online: p2.total, resolve: resolve.accepted.length, p0 }, null, 2));
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
