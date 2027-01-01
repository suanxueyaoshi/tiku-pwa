// 硬操作授权：hardPut/hardDelete、云同步回放、备份恢复、班级同步各自独立受控。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as klass from '../src/modules/class/index.js';
import { seedDemo, loginDemo } from './fixtures-demo.mjs';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
console.log('\n硬操作授权测试\n');

let t1, t2, admin, s1, classId;
await test('准备：真实账号登录取得教师/管理员/学生身份', async () => {
  await loginDemo(auth, 'zhang');
  t1 = (await auth.session()).user.id;
  await loginDemo(auth, 'li');
  t2 = (await auth.session()).user.id;
  await loginDemo(auth, 'admin');
  admin = (await auth.session()).user.id;

  await loginDemo(auth, 'zhang');
  const cls = await klass.create({ name: '硬操作测试班' });
  classId = cls.id;
  await klass.addMembersText(cls.id, '学生1 101');
  const full = await klass.get(cls.id);
  s1 = full.members[0].studentId;
  await auth.logout();
  await auth.loginStudent({ joinCode: full.joinCode, studentId: s1 });
  assert.ok(t1 && t2 && admin && s1);
});
async function asT1() { await loginDemo(auth, 'zhang'); }
async function asT2() { await loginDemo(auth, 'li'); }
async function asAdmin() { await loginDemo(auth, 'admin'); }
async function asS1() {
  await auth.logout();
  await loginDemo(auth, 'zhang');
  const cls = (await klass.list()).find((c) => c.name === '硬操作测试班');
  const full = await klass.get(cls.id);
  await auth.logout();
  await auth.loginStudent({ joinCode: full.joinCode, studentId: s1 });
}

await test('source 参数不再能绕过所有者检查', async () => {
  await asT1();
  const { id } = await data.put('question', { stem: '原题', visibility: 'school', type: 'fill', parts: [] });
  const original = await data.get('question', id);
  await asT2();
  await assert.rejects(
    () => data.hardPut('question', { ...original, stem: '越权' }, { source: 'sync' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await asT1();
  assert.equal((await data.get('question', id)).stem, '原题');
});

await test('云同步回放：学生只能回放自己的作答，不能回放作业布置', async () => {
  await asT1();
  const { id: aid } = await data.put('assignment', { title: '作业', visibility: 'school' });
  await asS1();
  await assert.rejects(
    () => data.syncApplyEntity('assignment', { id: aid, title: '改作业', ownerId: s1 }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await data.syncApplyEntity('attempt', { id: 'att_s1', assignmentId: aid, ownerId: s1 });
  await assert.rejects(
    () => data.syncApplyEntity('attempt', { id: 'att_s2', assignmentId: aid, ownerId: 's2' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
});

await test('云同步回放：教师只能回放自己布置的作业/本作业的学情', async () => {
  await asT1();
  const { id: aid } = await data.put('assignment', { title: 'T1作业', visibility: 'school', classIds: [classId] });
  await asT2();
  await assert.rejects(
    () => data.syncApplyEntity('assignment', { id: aid, title: 'T2改', ownerId: t2 }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await assert.rejects(
    () => data.syncApplyEntity('assignmentSubmission', { id: 'sub_x', assignmentId: aid, ownerId: 's9' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await asT1();
  await data.syncApplyEntity('assignmentSubmission', { id: 'sub_ok', assignmentId: aid, ownerId: s1, studentId: s1, classIds: [classId], visibility: 'school' });
  assert.equal((await data.get('assignmentSubmission', 'sub_ok')).ownerId, s1);
});

await test('云同步回放拒绝非同步实体与未登录', async () => {
  await asT1();
  await assert.rejects(
    () => data.syncApplyEntity('question', { id: 'q', ownerId: t1 }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await auth.logout();
  await assert.rejects(
    () => data.syncApplyEntity('attempt', { id: 'a', ownerId: s1 }),
    (e) => e.code === 'E_AUTH',
  );
});

await test('备份恢复入口仅管理员；教师不能用 hardPut 兜底写系统表', async () => {
  await asT1();
  await assert.rejects(() => data.restorePut('question', { id: 'q_restore', ownerId: 'x' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardPut('user', { id: 'u_x', role: 'admin' }), (e) => e.code === 'E_FORBIDDEN');
  await asAdmin();
  assert.equal(await data.restorePut('question', { id: 'q_restore', ownerId: 'x', stem: '恢复' }), 'q_restore');
});

await test('物理删除：学生禁止，教师仅能删自己的内容，管理员可管全库', async () => {
  await asT1();
  const { id } = await data.put('question', { stem: '待删', visibility: 'private', type: 'fill', parts: [] });
  await asS1();
  await assert.rejects(() => data.hardDelete('question', id), (e) => e.code === 'E_FORBIDDEN');
  await asT2();
  await assert.rejects(() => data.hardDelete('question', id), (e) => e.code === 'E_FORBIDDEN');
  await asT1();
  assert.equal(await data.hardDelete('question', id), true);
  await asAdmin();
  const { id: q2 } = await data.put('question', { stem: '管理员硬写', visibility: 'private', type: 'fill', parts: [] });
  // 管理员通用 put 也不能改他人内容，但 hardPut 可以（受控入口）
  await data.hardPut('question', { id: q2, ownerId: 'someone', stem: '管理员恢复', parts: [] });
  assert.equal(await data.hardDelete('question', q2), true);
});

await test('班级同步：教师只能同步自己的班级，不能伪造 teacherIds', async () => {
  await asT1();
  await data.applyClassSync({
    id: 'c_new', name: '新班', joinCode: 'AAAAAAAA',
    teacherIds: [t1, 'forged-teacher'], members: [{ studentId: 's1', name: '小明' }],
  });
  let row = await data.get('class', 'c_new');
  assert.deepEqual(row.teacherIds, [t1]);
  assert.ok(row.members.some((m) => m.studentId === 's1'));

  // 合并：成员并集、teacherIds 不被扩写、邀请码冲突保留本地
  await data.applyClassSync({ id: 'c_other', name: '别班', joinCode: 'BBBBBBBB', members: [] });
  await data.applyClassSync({
    id: 'c_new', name: '新班改名', joinCode: 'BBBBBBBB',
    teacherIds: ['forged-teacher'], members: [{ studentId: 's2', name: '小红' }],
  });
  row = await data.get('class', 'c_new');
  assert.equal(row.name, '新班改名');
  assert.deepEqual(row.teacherIds, [t1]);
  assert.equal(row.joinCode, 'AAAAAAAA', '邀请码冲突时保留本地码');
  assert.deepEqual(row.members.map((m) => m.studentId).sort(), ['s1', 's2']);

  await asT2();
  await assert.rejects(
    () => data.applyClassSync({ id: 'c_new', name: '越权', members: [] }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  // 本地没有这个班时，也不能借同步包接管别的老师已经声明归属的班级。
  await assert.rejects(
    () => data.applyClassSync({ id: 'c_evil', name: '冒名班', teacherIds: [t1], members: [] }),
    (e) => e.code === 'E_FORBIDDEN',
  );

  await asAdmin();
  await data.applyClassSync({ id: 'c_new', name: '管理员改', teacherIds: [t1, t2], members: [] });
  row = await data.get('class', 'c_new');
  assert.deepEqual(row.teacherIds, [t1, t2]);
});

await test('applySyncRow 按表分派：班级/作业/普通内容', async () => {
  await asT1();
  await data.applySyncRow('class', { id: 'c_dispatch', name: '分派班', members: [] });
  assert.deepEqual((await data.get('class', 'c_dispatch')).teacherIds, [t1]);
  await data.applySyncRow('assignment', { id: 'a_dispatch', title: '同步作业', ownerId: t1, visibility: 'school' });
  assert.equal((await data.get('assignment', 'a_dispatch')).title, '同步作业');
  const { id: qid } = await data.put('question', { stem: '同步题', visibility: 'private', type: 'fill', parts: [] });
  await data.applySyncRow('question', { ...(await data.get('question', qid)), stem: '同步题2' });
  assert.equal((await data.get('question', qid)).stem, '同步题2');
});

console.log(`\n通过 ${passed} 项\n`);
