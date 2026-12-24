// 云同步客户端：作业/作答/提交按实体分派 push/pull（真跑 data 落库，mock 网络）；
// 班级映射必须经过云端校验，本地改班使旧 cloudClassIds 失效，历史作答归属不被改写。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';

const KEY = 'tiku.cloud.config';
const store = new Map();
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define('localStorage', {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
});
store.set(KEY, JSON.stringify({
  server: 'http://127.0.0.1:1', token: 't', user: { id: 'u_teacher', role: 'teacher' }, class: { id: 'c1' }, cursor: 0,
}));

let pushed = [];
let pullPayload = [];
let cloudClasses = [{ id: 'c1', teacherId: 'u_teacher' }, { id: 'c2', teacherId: 'u_teacher' }];
define('fetch', async (url, opts) => {
  const body = opts?.body ? JSON.parse(opts.body) : {};
  if (String(url).includes('/api/classes')) {
    return new Response(JSON.stringify({ ok: true, classes: cloudClasses }), { status: 200 });
  }
  if (String(url).includes('/api/sync/push')) {
    pushed.push(...(body.changes ?? []));
    return new Response(JSON.stringify({ ok: true, accepted: (body.changes ?? []).map((c, i) => ({ entity: c.entity, entityId: c.entityId, rev: 1 })), rejected: [], conflicts: [] }), { status: 200 });
  }
  if (String(url).includes('/api/sync/pull')) {
    return new Response(JSON.stringify({ ok: true, changes: pullPayload, cursor: 100 }), { status: 200 });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
});

await data.open({ adapter: createMemoryAdapter() });
data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
const cloud = await import('../src/modules/cloud-client/index.js?cas=' + Date.now());

// 建立本地班级并显式绑定到云端班级 c1；没有绑定就不允许把本地 ID 当云端 ID。
await data.put('class', { id: 'local-class', name: '本地班', members: [] });
await cloud.bindLocalClass('local-class', 'c1');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log('\n云同步作业分派测试\n');

await test('布置的作业被 push（entity=assignment，带云端班 id）', async () => {
  await data.put('assignment', { id: 'a1', title: '作业一', classIds: ['local-class'], visibility: 'school' });
  data.setActor({ id: 's_x', role: 'student', name: '小明' });
  await data.put('attempt', { id: 't1', assignmentId: 'a1', studentName: '小明', classIds: ['local-class'] });
  await data.put('assignmentSubmission', { id: 's1', assignmentId: 'a1', studentId: 's_x', visibility: 'school', classIds: ['local-class'] });
  data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
  pushed = [];
  await cloud.pushMine();
  const a = pushed.find((x) => x.entity === 'assignment' && x.entityId === 'a1');
  assert.ok(a, '作业应被推送');
  assert.equal(a.classId, 'c1', '用云端班 id 做可见性');
  assert.equal(a.payload.title, '作业一');
});

await test('学生态只推自己的作答/提交，不推作业', async () => {
  data.setActor({ id: 's_other', role: 'student', name: '别的学生' });
  store.set(KEY, JSON.stringify({ ...JSON.parse(store.get(KEY)), user: { id: 's_other', role: 'student' } }));
  pushed = [];
  await cloud.pushAssignments();
  assert.equal(pushed.some((x) => x.entity === 'assignment'), false, '学生不能推作业');
  assert.equal(pushed.some((x) => x.entity === 'assignmentSubmission' && x.entityId === 's1'), false, '不推别人的提交');
  assert.equal(pushed.some((x) => x.entity === 'attempt' && x.entityId === 't1'), false, '不推别人的作答');
});

await test('pull 按实体落库：作业/作答/提交各回各表，ownerId 不被覆盖', async () => {
  data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
  pullPayload = [
    { seq: 2, entity: 'assignment', entityId: 'a_cloud', rev: 1, op: 'upsert', payload: { id: 'a_cloud', title: '云作业', classIds: ['c1'], visibility: 'school', ownerId: 'u_teacher' } },
    { seq: 3, entity: 'attempt', entityId: 't_cloud', rev: 1, op: 'upsert', payload: { id: 't_cloud', assignmentId: 'a_cloud', ownerId: 's_cloud', studentName: '云端学生', classIds: ['c1'] } },
    { seq: 4, entity: 'assignmentSubmission', entityId: 's_cloud', rev: 1, op: 'upsert', payload: { id: 's_cloud', assignmentId: 'a_cloud', ownerId: 's_cloud', studentId: 's_cloud', studentName: '云端学生', score: 8, total: 10, visibility: 'school', classIds: ['c1'] } },
  ];
  await cloud.pull();
  const a = await data.get('assignment', 'a_cloud');
  const t = await data.get('attempt', 't_cloud');
  const s = await data.get('assignmentSubmission', 's_cloud');
  assert.equal(a?.title, '云作业');
  assert.equal(t?.ownerId, 's_cloud', '作答 ownerId 必须是学生，不是当前老师');
  assert.equal(s?.score, 8);
  assert.equal(s?.ownerId, 's_cloud', '提交 ownerId 必须是学生');
});

await test('pull 的删除变更走软删，不物理删', async () => {
  pullPayload = [{ seq: 5, entity: 'assignment', entityId: 'a_cloud', rev: 2, op: 'delete', payload: { id: 'a_cloud', title: '云作业', ownerId: 'u_teacher' } }];
  await cloud.pull();
  // data.get 对软删行返回 null，要去回收站确认它还在
  assert.equal(await data.get('assignment', 'a_cloud'), null);
  const trashed = await data.trash('assignment');
  assert.ok(trashed.some((x) => x.id === 'a_cloud' && x.deleted), '软删行应在回收站里');
});

async function setTeacherCloudUser() {
  store.set(KEY, JSON.stringify({ ...JSON.parse(store.get(KEY)), user: { id: 'u_teacher', role: 'teacher' } }));
}

await test('没有映射的本地班级：明确跳过并报告 unmapped，不冒充云端班', async () => {
  data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
  setTeacherCloudUser();
  await data.put('assignment', { id: 'a_unmapped', title: '未绑定班作业', classIds: ['local-nomap'], visibility: 'school' });
  pushed = [];
  const r = await cloud.pushMine();
  assert.equal(pushed.some((x) => x.entity === 'assignment' && x.entityId === 'a_unmapped'), false, '未建立映射的作业不应被推送');
  assert.ok((r.unmapped ?? []).some((x) => x.entityId === 'a_unmapped'), '应报告 unmapped');
});

await test('部分映射的本地班级：整条跳过并报告，不能只推已映射的班', async () => {
  data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
  setTeacherCloudUser();
  await data.put('assignment', { id: 'a_partial', title: '部分映射作业', classIds: ['local-class', 'local-nomap'], visibility: 'school' });
  pushed = [];
  const r = await cloud.pushMine();
  assert.equal(pushed.some((x) => x.entity === 'assignment' && x.entityId === 'a_partial'), false, '部分映射的作业不应被推送');
  assert.ok((r.unmapped ?? []).some((x) => x.entityId === 'a_partial' && x.missing.includes('local-nomap')), '应报告缺映射的班级');
  await data.hardDelete('assignment', 'a_partial');
});

await test('多班作业：每个本地班映射到各自云端班，外层带 classIds', async () => {
  data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
  setTeacherCloudUser();
  await data.put('class', { id: 'local-class-2', name: '本地二班', members: [] });
  await cloud.bindLocalClass('local-class-2', 'c2');
  await data.put('assignment', { id: 'a_multi', title: '多班作业', classIds: ['local-class', 'local-class-2'], visibility: 'school' });
  pushed = [];
  await cloud.pushMine();
  const m = pushed.find((x) => x.entity === 'assignment' && x.entityId === 'a_multi');
  assert.ok(m, '多班作业应被推送');
  assert.deepEqual(m.classIds, ['c1', 'c2'], '本地班应映射成两个云端班');
  assert.equal(m.classId, 'c1');
});

await test('本地班级变化后旧 cloudClassIds 失效：push 用新班映射，历史作答仍保原班', async () => {
  data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
  setTeacherCloudUser();
  pullPayload = [{
    seq: 6, entity: 'assignment', entityId: 'a_move', rev: 1, op: 'upsert',
    payload: { id: 'a_move', title: '待转班作业', ownerId: 'u_teacher', visibility: 'school', classIds: ['c1'], classId: 'c1' },
  }];
  await cloud.pull();
  const pulled = await data.get('assignment', 'a_move');
  assert.deepEqual(pulled.classIds, ['local-class']);
  assert.deepEqual(pulled.cloudClassIds, ['c1'], 'pull 时记录来源云端班');

  // 历史作答/提交由学生在原班创建，带原班本地归属
  data.setActor({ id: 's_hist', role: 'student', name: '旧学生' });
  await data.put('attempt', { id: 't_hist', assignmentId: 'a_move', classIds: ['local-class'] });
  await data.put('assignmentSubmission', { id: 's_hist', assignmentId: 'a_move', classIds: ['local-class'], visibility: 'school' });

  // 教师把作业本地改到 B 班：旧 cloudClassIds 必须失效
  data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
  setTeacherCloudUser();
  await data.put('assignment', { id: 'a_move', classIds: ['local-class-2'] });
  const moved = await data.get('assignment', 'a_move');
  assert.equal(moved.cloudClassIds, undefined, '本地改班后旧 cloudClassIds 不得保留');
  assert.deepEqual(moved.classIds, ['local-class-2']);

  pushed = [];
  await cloud.pushMine();
  const changed = pushed.find((x) => x.entity === 'assignment' && x.entityId === 'a_move');
  assert.ok(changed, '改班后的作业应被推送');
  assert.deepEqual(changed.classIds, ['c2'], '必须按新本地班映射成云端 B 班');
  assert.equal(changed.classId, 'c2');
  assert.deepEqual(changed.payload.classIds, ['c2']);
  assert.equal(changed.payload.cloudClassIds, undefined, '不把本地缓存字段带上云');

  // 学生推自己的历史作答/提交：仍使用原班 c1，不被作业的新班带走
  data.setActor({ id: 's_hist', role: 'student', name: '旧学生' });
  store.set(KEY, JSON.stringify({ ...JSON.parse(store.get(KEY)), user: { id: 's_hist', role: 'student' } }));
  pushed = [];
  await cloud.pushAssignments();
  const histAttempt = pushed.find((x) => x.entity === 'attempt' && x.entityId === 't_hist');
  const histSub = pushed.find((x) => x.entity === 'assignmentSubmission' && x.entityId === 's_hist');
  assert.ok(histAttempt, '历史作答应可推送');
  assert.deepEqual(histAttempt.classIds, ['c1'], '历史作答仍归原班 c1');
  assert.deepEqual(histSub.classIds, ['c1'], '历史提交仍归原班 c1');
  const localAttempt = await data.get('attempt', 't_hist');
  assert.deepEqual(localAttempt.classIds, ['local-class'], '本地历史归属不被改写');
  store.set(KEY, JSON.stringify({ ...JSON.parse(store.get(KEY)), user: { id: 'u_teacher', role: 'teacher' } }));
  data.setActor({ id: 'u_teacher', role: 'teacher', name: '老师' });
});

console.log(`\n通过 ${passed} 项\n`);
