// class 系统表读取/写入边界：学生只见班级身份，教师只见自己管理的班，邀请码/花名册不外泄。
import assert from 'node:assert/strict';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as klass from '../src/modules/class/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
console.log('\nclass 访问边界测试\n');

let zhangClass, liClass, member;

await test('准备：张老师/Li 老师各一个班，张老师班有一名学生', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  zhangClass = await klass.create({ name: '张老师班' });
  await klass.addMembersText(zhangClass.id, '小明 001');
  member = (await klass.get(zhangClass.id)).members[0];
  await auth.logout();
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  liClass = await klass.create({ name: '李老师班' });
  await auth.logout();
});

await test('教师只能看到自己管理的班，读不到他人班级', async () => {
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  const list = await klass.list();
  assert.deepEqual(list.map((c) => c.id), [liClass.id]);
  await assert.rejects(() => klass.get(zhangClass.id), (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_NOT_FOUND');
  const indexed = await data.byIndex('class', 'teacherIds', '13800000001', 10).catch(() => []);
  assert.equal(indexed.length, 0, '非本班教师不能通过索引读到他人班级');
  await auth.logout();
});

await test('普通教师直接写班级时归属被写死，不能伪造 teacherIds', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const zhangId = (await auth.session()).user.id;
  const forged = await data.put('class', { name: '伪造归属', teacherIds: ['some-other-teacher'], members: [] });
  const row = await data.get('class', forged.id);
  assert.deepEqual(row.teacherIds, [zhangId]);
  await auth.logout();
});

await test('hardPut 不能给教师兜底写系统表班级', async () => {
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  await assert.rejects(
    () => data.hardPut('class', { id: zhangClass.id, name: '越权覆盖', teacherIds: ['13800000002'], members: [] }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await auth.logout();
});

await test('学生列表/读取：只有班级身份，没有邀请码、花名册、教师归属', async () => {
  const full = await klass.get(zhangClass.id).catch(async () => {
    await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
    const c = await klass.get(zhangClass.id);
    await auth.logout();
    return c;
  });
  await auth.loginStudent({ joinCode: full.joinCode, studentId: member.studentId });
  const list = await klass.list();
  assert.equal(list.length, 1);
  const c = list[0];
  assert.equal(c.joinCode, undefined);
  assert.equal(c.members, undefined);
  assert.equal(c.teacherIds, undefined);
  for (const f of ['joinCode', 'members', 'teacherIds']) assert.equal(f in c, false);
  const got = await data.get('class', zhangClass.id);
  assert.equal(got.joinCode, undefined);
  assert.equal(got.members, undefined);
  await auth.logout();
});

await test('学生读不到别班；也拿不到他人班邀请码', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const zc = await klass.get(zhangClass.id);
  await auth.logout();
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  const lc = await klass.get(liClass.id);
  await auth.logout();
  const login = await auth.loginStudent({ joinCode: zc.joinCode, studentId: member.studentId });
  assert.equal(login.user.role, 'student');
  await assert.rejects(() => data.get('class', liClass.id), (e) => e.code === 'E_NOT_FOUND');
  await assert.rejects(() => klass.get(zhangClass.id), (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_NOT_FOUND');
  const hits = await data.byIndex('class', 'joinCode', lc.joinCode, 10);
  assert.equal(hits.some((r) => 'joinCode' in r && r.joinCode), false, '索引查询结果不得带邀请码');
  await auth.logout();
});

await test('登录前班级码解析仍可用，且只返回名单投影', async () => {
  const full = await (async () => {
    await auth.logout();
    await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
    const c = await klass.get(zhangClass.id);
    await auth.logout();
    return c;
  })();
  const resolved = await klass.resolveByCode(full.joinCode);
  assert.equal(resolved.id, zhangClass.id);
  assert.ok(resolved.members.some((m) => m.studentId === member.studentId));
  assert.equal(JSON.stringify(resolved).includes('teacherIds'), false);
});

await test('管理员可读取完整班级行', async () => {
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const row = await data.get('class', zhangClass.id);
  assert.ok(row.joinCode);
  assert.ok(Array.isArray(row.members));
  assert.ok(Array.isArray(row.teacherIds));
  await auth.logout();
});

console.log(`\n通过 ${passed} 项\n`);
