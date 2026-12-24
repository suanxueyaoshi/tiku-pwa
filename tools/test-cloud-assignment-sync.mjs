// 云同步客户端：作业/作答/提交按实体分派 push/pull（真跑 data 落库，mock 网络）。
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
define('fetch', async (url, opts) => {
  const body = opts?.body ? JSON.parse(opts.body) : {};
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

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log('\n云同步作业分派测试\n');

await test('布置的作业被 push（entity=assignment，带云端班 id）', async () => {
  await data.put('assignment', { id: 'a1', title: '作业一', classIds: ['local-class'], visibility: 'school' });
  data.setActor({ id: 's_x', role: 'student', name: '小明' });
  await data.put('attempt', { id: 't1', assignmentId: 'a1', studentName: '小明' });
  await data.put('assignmentSubmission', { id: 's1', assignmentId: 'a1', studentId: 's_x', visibility: 'school' });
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
    { seq: 3, entity: 'attempt', entityId: 't_cloud', rev: 1, op: 'upsert', payload: { id: 't_cloud', assignmentId: 'a_cloud', ownerId: 's_cloud', studentName: '云端学生' } },
    { seq: 4, entity: 'assignmentSubmission', entityId: 's_cloud', rev: 1, op: 'upsert', payload: { id: 's_cloud', assignmentId: 'a_cloud', ownerId: 's_cloud', studentId: 's_cloud', studentName: '云端学生', score: 8, total: 10, visibility: 'school' } },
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

console.log(`\n通过 ${passed} 项\n`);
