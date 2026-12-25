import { seedDemo } from './fixtures-demo.mjs';
// class（班级）行为测试：建班、贴名单、班级码、转班、学生进班
// 用法：node tools/test-class.mjs
import assert from 'node:assert/strict';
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

console.log('\nclass 模块测试\n');

let cid;

await test('建班：拿到 8 位十六进制班级码（与服务端一致）', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const { id } = await klass.create({ name: '高二(3)班', grade: '高二' });
  cid = id;
  const c = await klass.get(cid);
  assert.equal(c.joinCode.length, 8);
  assert.ok(/^[0-9A-F]{8}$/.test(c.joinCode), '班级码应是 8 位大写十六进制');
});

await test('贴名单：同学号去重、重名不同学号都进', async () => {
  const res = await klass.addMembersText(cid, ['张三,01', '张三,02', '李四,03', '张三,01'].join('\n'));
  assert.equal(res.added, 3);
  assert.equal(res.skipped.length, 1);
  const c = await klass.get(cid);
  assert.equal(c.members.length, 3);
});

await test('resolveByCode：只回名单，不含成绩字段', async () => {
  const c = await klass.get(cid);
  const out = await klass.resolveByCode(c.joinCode);
  assert.equal(out.members.length, 3);
  assert.equal(JSON.stringify(out).includes('score'), false);
  assert.equal(out.joinCode, undefined, '名单查询不能返回邀请码');
  assert.equal(out.teacherIds, undefined, '名单查询不能返回教师内部归属');
  assert.deepEqual(Object.keys(out.members[0]).sort(), ['name', 'studentId', 'studentNo']);
});

await test('班级码归一化：带横杠、小写、空格都能用', async () => {
  const c = await klass.get(cid);
  const raw = `${c.joinCode.slice(0, 4).toLowerCase()}-${c.joinCode.slice(4).toLowerCase()}`;
  const out = await klass.resolveByCode(raw);
  assert.equal(out.members.length, c.members.length);
  assert.equal(klass.normalizeCode(raw), c.joinCode);
});

await test('班级码不对 / 长度不对 / 历史 6 位码：E_AUTH', async () => {
  await assert.rejects(() => klass.resolveByCode('ZZZZZZ'), (e) => e.code === 'E_AUTH');
  await assert.rejects(() => klass.resolveByCode('12'), (e) => e.code === 'E_AUTH');
  await assert.rejects(() => klass.resolveByCode('ABCDEF'), (e) => e.code === 'E_AUTH');
  await assert.rejects(() => klass.resolveByCode('AB12CD345'), (e) => e.code === 'E_AUTH');
});

await test('换班级码：老班级码立刻失效', async () => {
  const before = (await klass.get(cid)).joinCode;
  const { joinCode } = await klass.rotateCode(cid);
  assert.notEqual(joinCode, before);
  await assert.rejects(() => klass.resolveByCode(before), (e) => e.code === 'E_AUTH');
  assert.ok((await klass.resolveByCode(joinCode)).members.length === 3);
});

await test('别人的班管不了（越权被拒）', async () => {
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  const denied = (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_NOT_FOUND';
  await assert.rejects(() => klass.get(cid), denied);
  await assert.rejects(() => klass.addMembersText(cid, '王五'), denied);
});

await test('移出成员', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const c = await klass.get(cid);
  const target = c.members[0];
  await klass.removeMember(cid, target.studentId);
  assert.equal((await klass.get(cid)).members.length, 2);
});

await test('转班：老班没有他、新班有他', async () => {
  const { id: cid2 } = await klass.create({ name: '高二(5)班' });
  const from = await klass.get(cid);
  const student = from.members[0];
  await klass.transferStudent(student.studentId, cid, cid2);
  assert.equal((await klass.get(cid)).members.some((m) => m.studentId === student.studentId), false);
  assert.equal((await klass.get(cid2)).members.some((m) => m.studentId === student.studentId), true);
});

await test('学生进班：班级码 + 点自己 → 拿到学生会话', async () => {
  const c = await klass.get(cid);
  const target = c.members[0];
  const res = await auth.loginStudent({ joinCode: c.joinCode, studentId: target.studentId });
  assert.equal(res.user.role, 'student');
  assert.equal(res.user.name, target.name);
  assert.equal((await auth.session()).role, 'student');
  await auth.logout();
});

await test('学生进班：名单外的人被拒', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const c = await klass.get(cid);
  await assert.rejects(
    () => auth.loginStudent({ joinCode: c.joinCode, studentId: 's_not_exist' }),
    (e) => e.code === 'E_AUTH',
  );
});

await test('学生能看到自己的班（list 对学生按名单过滤）', async () => {
  const c = await klass.get(cid);
  const target = c.members[0];
  await auth.loginStudent({ joinCode: c.joinCode, studentId: target.studentId });
  const mine = await klass.list();
  assert.equal(mine.length, 1, '学生应只看到自己那一个班');
  assert.equal(mine[0].id, cid);
  assert.equal(mine[0].name, c.name, '应能拿到班名');
  assert.equal(mine[0].joinCode, undefined, '学生班级列表不得暴露邀请码');
  assert.equal(mine[0].members, undefined, '学生班级列表不得暴露完整花名册');
  assert.equal(mine[0].teacherIds, undefined, '学生班级列表不得暴露教师内部归属字段');
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
});

await test('班级码查询：目标班级不在前 200 条时仍可直接命中', async () => {
  // 旧实现只取最新 200 个班级再遍历；大量班级时，较早创建的班会无法被找到。
  for (let i = 0; i < 205; i++) {
    await data.put('class', {
      id: `lookup_stress_${i}`,
      name: `索引压力班级 ${i}`,
      grade: '测试',
      joinCode: (0xA0000000 + i).toString(16).toUpperCase(),
      members: [],
    });
  }
  const found = await klass.resolveByCode((await klass.get(cid)).joinCode);
  assert.equal(found.id, cid, '索引查询必须找到早于最新 200 个班级创建的目标班');
});


console.log(`\n通过 ${passed} 项\n`);
