// 作业云同步端到端：老师布置上云 → 学生换设备拉到 → 学生交卷上云 → 老师拉到成绩。
// 同时守住边界：学生仍不能 push 题目/作业。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8811;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-assign-sync-'));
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

  const teacher = await call('/api/teacher/register', { method: 'POST', body: { name: '作业老师', username: 'asg_' + sfx, password: 'Pass12345' } });
  assert(teacher.data.token, '老师注册应拿到 token');
  const cls = await call('/api/classes', { method: 'POST', token: teacher.data.token, body: { name: '作业班' } });
  const classId = cls.data.class.id;
  assert(classId, '应建出云端班级');
  const roster = await call(`/api/classes/${classId}/roster`, { method: 'POST', token: teacher.data.token, body: { students: [{ name: '小明', studentNo: '1' }, { name: '小红', studentNo: '2' }] } });
  assert(roster.data.roster?.length === 2, '名单应有两名学生');
  // 加入要用名单里给这名学生的一次性加入码，不是班级码
  const personalCode = roster.data.roster[0].joinCode;
  const secondPersonalCode = roster.data.roster[1].joinCode;
  assert(personalCode && secondPersonalCode, '名单里应有两名学生的个人加入码');
  const student = await call('/api/student/join', { method: 'POST', body: { code: cls.data.class.code, name: '小明', studentNo: '1', joinCode: personalCode } });
  const student2 = await call('/api/student/join', { method: 'POST', body: { code: cls.data.class.code, name: '小红', studentNo: '2', joinCode: secondPersonalCode } });
  assert(student.data.token && student2.data.token, '两名学生加入应拿到 token');

  const aid = 'asg_' + sfx;
  const assignment = { id: aid, title: '换设备作业', questionCount: 2, classIds: [classId], items: [{ questionId: 'q1', type: 'choice', stem: '1+1=?', score: 5, answer: 'B' }], visibility: 'school' };
  const p1 = await call('/api/sync/push', { method: 'POST', token: teacher.data.token, body: { changes: [{ entity: 'assignment', entityId: aid, op: 'upsert', baseRev: 0, classId, payload: assignment }] } });
  assert(p1.data.accepted?.length === 1 && p1.data.accepted[0].rev === 1, '老师布置应被接受 rev=1');

  const sPull = await call('/api/sync/pull?cursor=0', { token: student.data.token });
  const got = sPull.data.changes?.find((x) => x.entity === 'assignment' && x.entityId === aid);
  assert(got?.payload?.title === '换设备作业', '学生换设备应拉到这份作业');

  const attemptId = 'att_' + sfx;
  const subId = 'sub_' + sfx;
  const p2 = await call('/api/sync/push', { method: 'POST', token: student.data.token, body: { changes: [
    { entity: 'attempt', entityId: attemptId, op: 'upsert', baseRev: 0, classId, payload: { id: attemptId, assignmentId: aid, ownerId: student.data.user.id, studentName: '小明', gotScore: 5, totalScore: 10, finishedAt: Date.now() } },
    { entity: 'assignmentSubmission', entityId: subId, op: 'upsert', baseRev: 0, classId, payload: { id: subId, assignmentId: aid, ownerId: student.data.user.id, studentId: student.data.user.id, studentName: '小明', score: 5, total: 10, visibility: 'school', submittedAt: Date.now() } },
  ] } });
  assert(p2.data.accepted?.length === 2, '学生的作答与提交都应被接受：' + JSON.stringify(p2.data.rejected));

  const tPull = await call('/api/sync/pull?cursor=' + p1.data.pushCursor, { token: teacher.data.token });
  const sub = tPull.data.changes?.find((x) => x.entity === 'assignmentSubmission' && x.entityId === subId);
  assert(sub?.payload?.score === 5 && sub?.payload?.studentName === '小明', '老师应拉到学生成绩');

  const peerPull = await call('/api/sync/pull?cursor=0', { token: student2.data.token });
  assert(!peerPull.data.changes?.some((x) => x.entity === 'attempt' && x.entityId === attemptId), '同班学生不能拉取他人的作答记录');
  assert(!peerPull.data.changes?.some((x) => x.entity === 'assignmentSubmission' && x.entityId === subId), '同班学生不能拉取他人的成绩提交');

  const bad = await call('/api/sync/push', { method: 'POST', token: student.data.token, body: { changes: [{ entity: 'question', entityId: 'evil', op: 'upsert', baseRev: 0, classId, payload: { stem: '注入' } }] } });
  assert(bad.status === 403 && bad.data.error === 'student_read_only', '学生 push 题目仍必须 403');

  const wrongOwner = await call('/api/sync/push', { method: 'POST', token: student.data.token, body: { changes: [{ entity: 'assignmentSubmission', entityId: 'fake', op: 'upsert', baseRev: 0, classId, payload: { id: 'fake', ownerId: 'teacher-id', studentName: '假' } }] } });
  assert(wrongOwner.data.rejected?.some((x) => x.reason === 'not_owner'), '学生不能替别人写提交');

  const fakeStudent = await call('/api/sync/push', { method: 'POST', token: teacher.data.token, body: { changes: [{ entity: 'attempt', entityId: 'cross-class', op: 'upsert', baseRev: 0, classId, payload: { id: 'cross-class', ownerId: 'not-a-class-member', studentName: '伪造学生' } }] } });
  assert(fakeStudent.data.rejected?.some((x) => x.reason === 'student_not_in_class'), '教师代写时服务端必须核实目标学生确属该班');

  console.log(JSON.stringify({ ok: true, passed, teacherPulledScore: sub.payload.score, studentBlocked: bad.status }, null, 2));
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
