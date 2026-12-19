import { seedDemo } from './fixtures-demo.mjs';
﻿// 删账号：登录不了 + 班级名单同步摘掉（老师报的"移除后账号后台没变"）
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as account from '../src/modules/account/index.js';
import * as klass from '../src/modules/class/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
console.log('\n删账号测试\n');

let cls, stu, memberId;
await test('准备：一个班 + 一个学生（账号 + 名单）', async () => {
  cls = await klass.create({ name: '高一（1）班' });
  stu = await account.createUser({ name: '小明', account: '13900000001', role: 'student', password: 'x1234567' });
  await klass.addMembersText(cls.id, '小明 001');
  const c = await klass.get(cls.id);
  memberId = (c.members ?? [])[0]?.studentId;
  assert.ok(memberId, '名单没加进去');
  const users = await account.listUsers();
  assert.ok(users.some((u) => u.id === stu.id), '学生没建出来');
});

await test('学生确实在名单里', async () => {
  const c = await klass.get(cls.id);
  assert.ok((c.members ?? []).some((m) => m.studentId === memberId));
});

await test('删账号后：账号后台里没了', async () => {
  await account.removeUser(stu.id);
  const users = await account.listUsers();
  assert.ok(!users.some((u) => u.id === stu.id), '账号还在列表里');
});

await test('删账号后：班级名单里也没了（不会再出现"名单有人、账号没有"）', async () => {
  const c = await klass.get(cls.id);
  assert.ok(!(c.members ?? []).some((m) => m.studentId === stu.id), '名单里还留着（按账号 id 摘）');
});

await test('删账号后：他登录不了', async () => {
  await auth.logout();
  let failed = false;
  try { await auth.loginStudent({ account: '13900000001', password: 'x1234567', code: '000000' }); }
  catch { failed = true; }
  assert.equal(failed, true, '被删的账号居然还能登录');
});

await test('不能删自己', async () => {
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const me = await auth.session();
  await assert.rejects(() => account.removeUser(me.user.id), (e) => e.code === 'E_FORBIDDEN');
});

await test('classesOfStudent 能说出他还在哪个班（按名单 id）', async () => {
  await klass.addMembersText(cls.id, '小红 002');
  const c = await klass.get(cls.id);
  const hong = (c.members ?? []).find((m) => m.name === '小红');
  assert.ok(hong, '小红没进名单');
  const list = await account.classesOfStudent(hong.studentId);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, '高一（1）班');
});

console.log(`\n通过 ${passed} 项\n`);
