// 本地班级 ID ↔ 云端班级 ID：云端权威校验、显式绑定、持久化、多班、多设备、历史隔离与并发一致性。
import assert from 'node:assert/strict';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as klass from '../src/modules/class/index.js';
import * as assignment from '../src/modules/assignment/index.js';
import * as classMapping from '../src/modules/class/mapping.js';

const KEY = 'tiku.cloud.config';
const store = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k), clear: () => store.clear(),
  },
  configurable: true, writable: true,
});
let pullPayload = [];
let cloudClasses = [];
let cloudVerifyFail = false;
Object.defineProperty(globalThis, 'fetch', {
  value: async (url) => {
    if (String(url).includes('/api/classes')) {
      if (cloudVerifyFail) return new Response(JSON.stringify({ ok: false, error: 'unavailable' }), { status: 503 });
      return new Response(JSON.stringify({ ok: true, classes: cloudClasses }), { status: 200 });
    }
    if (String(url).includes('/api/sync/pull')) {
      return new Response(JSON.stringify({ ok: true, changes: pullPayload, cursor: 100 }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, accepted: [], rejected: [], conflicts: [] }), { status: 200 });
  },
  configurable: true, writable: true,
});

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
console.log('\n班级 ID 映射测试\n');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

let zhangId, clsA, clsB, memberA, studentId;
const cloud = await import('../src/modules/cloud-client/index.js?cas=' + Date.now());
function setCloudUser(id = zhangId, role = 'teacher') {
  store.set(KEY, JSON.stringify({ server: 'http://x', token: 't', user: { id, role }, class: { id: 'cloud-A' }, cursor: 0 }));
}

await test('准备：两个本地班，A 班有学生；教师经云端权威校验后显式绑定', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  zhangId = (await auth.session()).user.id;
  clsA = await klass.create({ name: 'A班' });
  clsB = await klass.create({ name: 'B班' });
  await klass.addMembersText(clsA.id, '小红 001');
  memberA = (await klass.get(clsA.id)).members[0];
  studentId = memberA.studentId;
  cloudClasses = [
    { id: 'cloud-A', teacherId: zhangId }, { id: 'cloud-A2', teacherId: zhangId },
    { id: 'cloud-B', teacherId: zhangId }, { id: 'cloud-B1', teacherId: zhangId },
    { id: 'cloud-B2', teacherId: zhangId }, { id: 'cloud-B3', teacherId: zhangId },
    { id: 'cloud-X', teacherId: zhangId }, { id: 'cloud-Y', teacherId: zhangId },
  ];
  setCloudUser();
  await cloud.bindLocalClass(clsA.id, 'cloud-A');
  await cloud.bindLocalClass(clsB.id, 'cloud-B');
  const map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, clsA.id), 'cloud-A');
  assert.equal(classMapping.toLocal(map, 'cloud-B'), clsB.id);
});

await test('直接调用 bindClass 也必须经过受控云端验证；伪造验证回调一律拒绝', async () => {
  await assert.rejects(() => classMapping.bindClass(clsA.id, 'cloud-forged'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(
    () => classMapping.bindClass(clsA.id, 'cloud-A', { verifyCloudClass: async () => true }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await assert.rejects(
    () => cloud.bindLocalClass(clsA.id, 'cloud-A', { verifyCloudClass: async () => true }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  const map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, clsA.id), 'cloud-A');
});

await test('伪造云班级 ID 与他人云班级 ID 都被拒绝', async () => {
  await assert.rejects(() => cloud.bindLocalClass(clsA.id, 'cloud-forged'), (e) => e.code === 'E_FORBIDDEN');
  cloudClasses.push({ id: 'cloud-other', teacherId: 'other-teacher' });
  await assert.rejects(() => cloud.bindLocalClass(clsA.id, 'cloud-other'), (e) => e.code === 'E_FORBIDDEN');
  const map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, clsA.id), 'cloud-A');
});

await test('云端校验不可用/无登录时拒绝绑定', async () => {
  cloudVerifyFail = true;
  await assert.rejects(() => cloud.bindLocalClass(clsA.id, 'cloud-A2'), (e) => e.code === 'E_CLOUD_UNVERIFIED');
  cloudVerifyFail = false;
  setCloudUser(); store.set(KEY, JSON.stringify({ ...JSON.parse(store.get(KEY)), token: '' }));
  await assert.rejects(() => cloud.bindLocalClass(clsA.id, 'cloud-A2'), (e) => e.code === 'E_CLOUD_UNVERIFIED');
  setCloudUser();
  const map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, clsA.id), 'cloud-A');
});

await test('云端班已被其他本地班占用时拒绝抢占', async () => {
  await assert.rejects(() => cloud.bindLocalClass(clsA.id, 'cloud-B'), (e) => e.code === 'E_CONFLICT');
  const map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, clsB.id), 'cloud-B');
  assert.equal(classMapping.toLocal(map, 'cloud-B'), clsB.id);
});

await test('映射写进受控设置并持久保存；通用 settings 接口和伪造能力都不能读写 classIdMap', async () => {
  const map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, clsB.id), 'cloud-B');
  await assert.rejects(() => data.get('settings', 'classIdMap'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.put('settings', { id: 'classIdMap', localToCloud: {}, cloudToLocal: {} }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.remove('settings', 'classIdMap'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.restore('settings', 'classIdMap'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.readClassIdMapSetting(Object.freeze(Object.create(null))), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.writeClassIdMapSetting({ localToCloud: {}, cloudToLocal: {} }, null), (e) => e.code === 'E_FORBIDDEN');
  const list = await data.list('settings', { limit: 5000 });
  assert.equal(list.rows.some((r) => r.id === 'classIdMap'), false, '列表不能暴露映射记录');
});

await test('多班/多设备：同一本地班重绑会替换旧云端班，保持一一对应', async () => {
  await cloud.bindLocalClass(clsA.id, 'cloud-A2');
  let map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, clsA.id), 'cloud-A2');
  assert.equal(classMapping.toLocal(map, 'cloud-A'), null, '旧云端班要解绑');
  assert.equal(Object.values(map.cloudToLocal).filter((x) => x === clsA.id).length, 1);
  await cloud.bindLocalClass(clsA.id, 'cloud-A');
});

await test('越权绑定：别的老师/未登录都不能改写映射', async () => {
  await auth.logout();
  await assert.rejects(() => cloud.bindLocalClass(clsA.id, 'cloud-evil'), (e) => e.code === 'E_AUTH');
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  setCloudUser('li-id');
  await assert.rejects(() => cloud.bindLocalClass(clsA.id, 'cloud-A2'), (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_NOT_FOUND');
  const map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, clsA.id), 'cloud-A');
  await auth.logout();
  setCloudUser();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
});

await test('批量映射：未建立的 ID 进入 missing，绝不当作已映射', () => {
  const map = { cloudToLocal: { 'c1': 'l1' }, localToCloud: { 'l1': 'c1' } };
  assert.deepEqual(classMapping.mapCloudIds(map, ['c1', 'cX']), { mapped: ['l1'], missing: ['cX'] });
  assert.deepEqual(classMapping.mapLocalIds(map, ['l1', 'lX']), { mapped: ['c1'], missing: ['lX'] });
});

await test('并发绑定：同一班级并发改绑后仍是一一对应，不留双写', async () => {
  await Promise.allSettled([
    cloud.bindLocalClass(clsB.id, 'cloud-B1'),
    cloud.bindLocalClass(clsB.id, 'cloud-B2'),
    cloud.bindLocalClass(clsB.id, 'cloud-B3'),
  ]);
  const map = await classMapping.readMap();
  const cloudIds = Object.entries(map.cloudToLocal).filter(([, l]) => l === clsB.id).map(([c]) => c);
  assert.equal(cloudIds.length, 1, '一个本地班只能对应一个云端班');
  assert.equal(map.localToCloud[clsB.id], cloudIds[0]);
  await cloud.bindLocalClass(clsB.id, 'cloud-B');
});

await test('服务端下发已映射班级的作业：学生能收到且只落在自己班', async () => {
  await auth.logout();
  const zc = await (async () => {
    await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
    const c = await klass.get(clsA.id);
    await auth.logout();
    return c;
  })();
  await auth.loginStudent({ joinCode: zc.joinCode, studentId });
  store.set(KEY, JSON.stringify({ server: 'http://x', token: 't', user: { id: studentId, role: 'student' }, class: { id: 'cloud-A' }, cursor: 0 }));
  pullPayload = [
    {
      seq: 1, entity: 'assignment', entityId: 'a_cloud', rev: 1, op: 'upsert',
      payload: { id: 'a_cloud', title: '云端作业', ownerId: zhangId, visibility: 'school', classIds: ['cloud-A'], classId: 'cloud-A' },
    },
    {
      seq: 2, entity: 'attempt', entityId: 't_cloud', rev: 1, op: 'upsert',
      payload: { id: 't_cloud', assignmentId: 'a_cloud', ownerId: studentId, classIds: ['cloud-A'], classId: 'cloud-A' },
    },
  ];
  await cloud.pull();
  const list = await assignment.listForStudent();
  assert.ok(list.some((a) => a.id === 'a_cloud'), '已建立映射的班级作业应可见');
  assert.deepEqual((await data.get('assignment', 'a_cloud')).classIds, [clsA.id], '落库必须是本地班 ID');
});

await test('未映射云端班：标 pending、学生列表不可见，绝不当成全校作业', async () => {
  pullPayload = [{
    seq: 3, entity: 'assignment', entityId: 'a_pending', rev: 1, op: 'upsert',
    payload: { id: 'a_pending', title: '未绑定班作业', ownerId: zhangId, visibility: 'school', classIds: ['cloud-unknown'], classId: 'cloud-unknown' },
  }];
  await cloud.pull();
  const row = await data.get('assignment', 'a_pending');
  assert.equal(row.classMappingPending, true);
  assert.deepEqual(row.classIds, []);
  const list = await assignment.listForStudent();
  assert.equal(list.some((a) => a.id === 'a_pending'), false, 'pending 作业不能进入学生列表');
  await auth.logout();
});

await test('转班后历史不串：旧作答保留原班，作业按当前班隔离', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await klass.transferStudent(studentId, clsA.id, clsB.id);
  await auth.logout();
  const zc = await (async () => {
    await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
    const c = await klass.get(clsB.id);
    await auth.logout();
    return c;
  })();
  await auth.loginStudent({ joinCode: zc.joinCode, studentId });
  const list = await assignment.listForStudent();
  assert.equal(list.some((a) => a.id === 'a_cloud'), false, '转班后不应再看到 A 班作业');
  const raw = await data.get('assignment', 'a_cloud');
  assert.deepEqual(raw.classIds, [clsA.id], '历史数据仍属于原班，不被改写');
  const attempt = await data.get('attempt', 't_cloud');
  assert.deepEqual(attempt.classIds, [clsA.id], '转班不改写旧作答的班级归属');
  assert.equal(attempt.ownerId, studentId);
});

console.log(`\n通过 ${passed} 项\n`);
