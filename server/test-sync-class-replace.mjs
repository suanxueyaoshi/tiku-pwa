// 云同步班级替换端到端：A 班 pull → 作业改到 B 班 push → B 班 pull 新版本、A 班不再收到，
// 历史作答归属保留，越权教师不能把作业转到不属于自己的班。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8813;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-class-replace-'));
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
  const teacher = await call('/api/teacher/register', { method: 'POST', body: { name: '甲老师', username: 'cr_t_' + sfx, password: 'pass12345' } });
  const teacher2 = await call('/api/teacher/register', { method: 'POST', body: { name: '乙老师', username: 'cr_t2_' + sfx, password: 'pass12345' } });
  assert(teacher.data.token && teacher2.data.token, '两名教师应注册成功');

  const mkClass = async (token, name, studentNo) => {
    const c = await call('/api/classes', { method: 'POST', token, body: { name } });
    const classId = c.data.class.id;
    const roster = await call(`/api/classes/${classId}/roster`, { method: 'POST', token, body: { students: [{ name: '学生' + studentNo, studentNo }] } });
    const joinCode = roster.data.roster[0].joinCode;
    const st = await call('/api/student/join', { method: 'POST', body: { code: c.data.class.code, name: '学生' + studentNo, studentNo, joinCode } });
    return { classId, code: c.data.class.code, token: st.data.token, userId: st.data.user.id };
  };
  const A = await mkClass(teacher.data.token, 'A班', '1');
  const B = await mkClass(teacher.data.token, 'B班', '2');
  const C = await mkClass(teacher2.data.token, 'C班', '3');
  assert(A.token && B.token && C.token, '三班学生应加入成功');

  const aid = 'a_replace_' + sfx;
  const p1 = await call('/api/sync/push', { method: 'POST', token: teacher.data.token, body: { changes: [{
    entity: 'assignment', entityId: aid, op: 'upsert', baseRev: 0, classId: A.classId, classIds: [A.classId],
    payload: { id: aid, title: '转班作业', ownerId: teacher.data.user.id, classIds: [A.classId], classId: A.classId, items: [{ questionId: 'q1', stem: '1+1=?', answer: 'B', score: 5 }] },
  }] } });
  assert(p1.data.accepted?.length === 1 && p1.data.accepted[0].rev === 1, 'A 班作业 rev1 应被接受：' + JSON.stringify(p1.data.rejected));

  const aPull1 = await call('/api/sync/pull?cursor=0', { token: A.token });
  const aRev1 = aPull1.data.changes?.find((x) => x.entity === 'assignment' && x.entityId === aid);
  assert(aRev1?.rev === 1 && aRev1.classIds?.includes(A.classId), 'A 班学生应拉到 rev1');
  assert(aPull1.data.changes?.some((x) => x.classIds?.includes(C.classId)) === false, 'A 班不应看到 C 班内容');

  const attA = 'att_a_' + sfx;
  const pAtt = await call('/api/sync/push', { method: 'POST', token: A.token, body: { changes: [{
    entity: 'attempt', entityId: attA, op: 'upsert', baseRev: 0, classId: A.classId, classIds: [A.classId],
    payload: { id: attA, assignmentId: aid, ownerId: A.userId, classIds: [A.classId], classId: A.classId, gotScore: 5, totalScore: 5, finishedAt: Date.now() },
  }] } });
  assert(pAtt.data.accepted?.length === 1, 'A 班学生应能写入本班作答：' + JSON.stringify(pAtt.data.rejected));

  const bBefore = await call('/api/sync/pull?cursor=0', { token: B.token });
  assert(!bBefore.data.changes?.some((x) => x.entityId === aid), '转班前 B 班不应看到 A 班作业');
  assert(!bBefore.data.changes?.some((x) => x.entityId === attA), 'B 班不应看到 A 班学生作答');

  // 乙老师无权改甲老师作业；甲老师也不能把作业转到自己不属于的 C 班
  const t2Hijack = await call('/api/sync/push', { method: 'POST', token: teacher2.data.token, body: { changes: [{
    entity: 'assignment', entityId: aid, op: 'upsert', baseRev: 1, classId: C.classId, classIds: [C.classId],
    payload: { id: aid, title: '被劫持', classIds: [C.classId], classId: C.classId },
  }] } });
  assert(t2Hijack.data.rejected?.some((x) => x.reason === 'not_owner'), '其他老师不能改他人作业');
  const toForbidden = await call('/api/sync/push', { method: 'POST', token: teacher.data.token, body: { changes: [{
    entity: 'assignment', entityId: aid, op: 'upsert', baseRev: 1, classId: C.classId, classIds: [C.classId],
    payload: { id: aid, title: '越权转班', ownerId: teacher.data.user.id, classIds: [C.classId], classId: C.classId },
  }] } });
  assert(toForbidden.data.rejected?.some((x) => x.reason === 'not_member'), '教师不能把作业转到自己不属于的班');

  const p2 = await call('/api/sync/push', { method: 'POST', token: teacher.data.token, body: { changes: [{
    entity: 'assignment', entityId: aid, op: 'upsert', baseRev: 1, classId: B.classId, classIds: [B.classId],
    payload: { id: aid, title: '转班更新', ownerId: teacher.data.user.id, classIds: [B.classId], classId: B.classId, items: [{ questionId: 'q1', stem: '1+1=?', answer: 'B', score: 5 }] },
  }] } });
  assert(p2.data.accepted?.length === 1 && p2.data.accepted[0].rev === 2, '转班更新应被接受 rev=2：' + JSON.stringify(p2.data.rejected));

  const bPull = await call('/api/sync/pull?cursor=0', { token: B.token });
  const bGot = bPull.data.changes?.filter((x) => x.entity === 'assignment' && x.entityId === aid) ?? [];
  assert(bGot.length === 1 && bGot[0].rev === 2, 'B 班只应拿到新版本 rev2（旧 rev1 不给 B 班）');
  assert(bGot[0].payload?.title === '转班更新', 'B 班应看到更新后的标题');
  assert(bGot[0].classIds?.length === 1 && bGot[0].classIds[0] === B.classId, '新班级列表只保留 B 班，不再并集旧 A 班');
  assert(bGot[0].payload?.classIds?.length === 1 && bGot[0].payload.classIds[0] === B.classId, 'payload 也不得残留旧 A 班');

  const aAfterCursor = await call('/api/sync/pull?cursor=' + aPull1.data.cursor, { token: A.token });
  assert(!aAfterCursor.data.changes?.some((x) => x.entity === 'assignment' && x.entityId === aid), 'A 班增量 pull 不应收到新版本');
  const aAfterZero = await call('/api/sync/pull?cursor=0', { token: A.token });
  assert(!aAfterZero.data.changes?.some((x) => x.entity === 'assignment' && x.entityId === aid), 'A 班全量 pull 也不应再看到已转走作业');
  assert(aAfterZero.data.changes?.some((x) => x.entity === 'attempt' && x.entityId === attA), 'A 班历史作答归属保留，仍可见');

  assert(!bPull.data.changes?.some((x) => x.entity === 'attempt' && x.entityId === attA), 'B 班不能下载 A 班历史作答');
  const attB = 'att_b_' + sfx;
  const pAttB = await call('/api/sync/push', { method: 'POST', token: B.token, body: { changes: [{
    entity: 'attempt', entityId: attB, op: 'upsert', baseRev: 0, classId: B.classId, classIds: [B.classId],
    payload: { id: attB, assignmentId: aid, ownerId: B.userId, classIds: [B.classId], classId: B.classId, gotScore: 5, totalScore: 5, finishedAt: Date.now() },
  }] } });
  assert(pAttB.data.accepted?.length === 1, 'B 班学生用新班作答应成功：' + JSON.stringify(pAttB.data.rejected));

  const oldClassAttempt = await call('/api/sync/push', { method: 'POST', token: A.token, body: { changes: [{
    entity: 'attempt', entityId: 'att_old_' + sfx, op: 'upsert', baseRev: 0, classId: A.classId, classIds: [A.classId],
    payload: { id: 'att_old_' + sfx, assignmentId: aid, ownerId: A.userId, classIds: [A.classId], classId: A.classId },
  }] } });
  assert(oldClassAttempt.data.rejected?.some((x) => x.reason === 'assignment_class_mismatch'), '作业转到 B 班后 A 班不能再写入其作答');

  console.log(JSON.stringify({ ok: true, passed, revAfterMove: bGot[0].rev, oldClassPullAfterMove: aAfterCursor.data.changes?.length ?? 0 }, null, 2));
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
