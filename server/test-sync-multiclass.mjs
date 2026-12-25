// 云端多班边界：一个作业可布置给多个班；学生只能在"全部目标班都属于自己"时写入。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8812;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-multiclass-sync-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root, env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json') }, stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
function assert(c, m) { if (!c) throw new Error(m); passed++; }
async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch {} await sleep(100); }
  const sfx = Date.now().toString(36);
  const teacher = await call('/api/teacher/register', { method: 'POST', body: { name: '多班老师', username: 'mc_' + sfx, password: 'Pass12345' } });
  assert(teacher.data.token, '老师注册应拿到 token');

  const mkClass = async (name, studentNo) => {
    const c = await call('/api/classes', { method: 'POST', token: teacher.data.token, body: { name } });
    const classId = c.data.class.id;
    const roster = await call(`/api/classes/${classId}/roster`, { method: 'POST', token: teacher.data.token, body: { students: [{ name: '学生' + studentNo, studentNo }] } });
    const joinCode = roster.data.roster[0].joinCode;
    const st = await call('/api/student/join', { method: 'POST', body: { code: c.data.class.code, name: '学生' + studentNo, studentNo, joinCode } });
    return { classId, code: c.data.class.code, token: st.data.token, userId: st.data.user.id };
  };
  const A = await mkClass('A班', '1');
  const B = await mkClass('B班', '2');
  assert(A.token && B.token, '两名学生都应加入成功');

  const aid = 'a_multi_' + sfx;
  const assignment = { id: aid, title: '多班作业', questionCount: 1, classIds: [A.classId, B.classId], items: [{ questionId: 'q1', type: 'choice', stem: '1+1=?', score: 5, answer: 'B' }], visibility: 'school' };
  const p1 = await call('/api/sync/push', { method: 'POST', token: teacher.data.token, body: { changes: [{ entity: 'assignment', entityId: aid, op: 'upsert', baseRev: 0, classId: A.classId, classIds: [A.classId, B.classId], payload: assignment }] } });
  assert(p1.data.accepted?.length === 1, '多班作业应被接受：' + JSON.stringify(p1.data.rejected));

  // B 班学生虽然外层 classId 是 A，但 classIds 含 B，应能拉到。
  const bPull = await call('/api/sync/pull?cursor=0', { token: B.token });
  const got = bPull.data.changes?.find((x) => x.entity === 'assignment' && x.entityId === aid);
  assert(got?.payload?.title === '多班作业', 'B 班学生应拉到多班作业');
  assert(Array.isArray(got.classIds) && got.classIds.includes(B.classId), '变更应携带完整 classIds');
  assert(Array.isArray(got.payload?.classIds) && got.payload.classIds.length === 2, 'payload 也应带完整 classIds');

  const mkAttempt = (id, ownerId, classIds, classId) => ({ entity: 'attempt', entityId: id, op: 'upsert', baseRev: 0, classId, classIds, payload: { id, assignmentId: aid, ownerId, studentName: 'x', gotScore: 1, totalScore: 5 } });

  const okB = await call('/api/sync/push', { method: 'POST', token: B.token, body: { changes: [mkAttempt('att_b_' + sfx, B.userId, [B.classId], B.classId)] } });
  assert(okB.data.accepted?.length === 1, 'B 班学生写本班作答应成功：' + JSON.stringify(okB.data.rejected));
  const okA = await call('/api/sync/push', { method: 'POST', token: A.token, body: { changes: [mkAttempt('att_a_' + sfx, A.userId, [A.classId], A.classId)] } });
  assert(okA.data.accepted?.length === 1, 'A 班学生写本班作答应成功');

  const cross = await call('/api/sync/push', { method: 'POST', token: B.token, body: { changes: [mkAttempt('att_cross_' + sfx, B.userId, [A.classId], A.classId)] } });
  assert(cross.data.rejected?.some((x) => x.reason === 'not_member'), 'B 班学生不能往 A 班写作答');

  const partial = await call('/api/sync/push', { method: 'POST', token: B.token, body: { changes: [mkAttempt('att_partial_' + sfx, B.userId, [A.classId, B.classId], A.classId)] } });
  assert(partial.data.rejected?.some((x) => x.reason === 'not_member'), '只属于其中一个班时，写多班目标必须整体拒绝');

  const bPull2 = await call('/api/sync/pull?cursor=0', { token: B.token });
  assert(!bPull2.data.changes?.some((x) => x.entity === 'attempt' && x.entityId === 'att_a_' + sfx), 'B 班学生不能拉 A 班同学的作答');
  assert(bPull2.data.changes?.some((x) => x.entity === 'attempt' && x.entityId === 'att_b_' + sfx), 'B 班学生应能拉自己的作答');

  const tPull = await call('/api/sync/pull?cursor=0', { token: teacher.data.token });
  assert(tPull.data.changes?.some((x) => x.entityId === 'att_a_' + sfx), '老师应能拉 A 班学情');
  assert(tPull.data.changes?.some((x) => x.entityId === 'att_b_' + sfx), '老师应能拉 B 班学情');

  console.log(JSON.stringify({ ok: true, passed, multiClassPulled: Boolean(got), crossRejected: cross.data.rejected?.[0]?.reason }, null, 2));
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
