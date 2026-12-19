// auth（门卫）行为测试：密码哈希、登录、锁定、改密、权限
// 用法：node tools/test-auth.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });

console.log('\nauth 模块测试\n');

let teacherId, adminId;

await test('建号：密码不落明文，只存哈希+盐', async () => {
  const t = await auth.createUser({ role: 'teacher', name: '张老师', account: '13900000001', password: 'zhang12345' });
  teacherId = t.id;
  const a = await auth.createUser({ role: 'admin', name: '管理员', account: '13900000000', password: 'admin12345', mustChangePassword: false });
  adminId = a.id;
  const row = await data.get('user', teacherId);
  assert.ok(row.passwordHash && row.salt, '应有哈希与盐');
  assert.equal(row.password, undefined, '不能有明文密码');
  assert.ok(!JSON.stringify(row).includes('zhang12345'), '整行里不该出现密码原文');
  assert.equal(row.mustChangePassword, true, '新号首登必须改密');
});

await test('建号：手机号重复要被挡住', async () => {
  await assert.rejects(
    () => auth.createUser({ role: 'teacher', name: '李四', account: '13900000001', password: 'abcd12345' }),
    (e) => e.code === 'E_CONFLICT',
  );
});

await test('建号：弱密码被拒', async () => {
  await assert.rejects(
    () => auth.createUser({ role: 'teacher', name: '王五', account: '13900000009', password: '12345678' }),
    (e) => e.code === 'E_WEAK_PASSWORD',
  );
});

await test('登录成功：拿到会话，且归属写入 data', async () => {
  const { user, session } = await auth.loginTeacher({ account: '13900000001', password: 'zhang12345' });
  assert.equal(user.name, '张老师');
  assert.equal(session.role, 'teacher');
  assert.equal(data.getActor().id, teacherId, 'data 的当前身份应同步');
});

await test('登录失败：账号/密码错都是同一句话（不泄露账号是否存在）', async () => {
  const a = await auth.loginTeacher({ account: '13900000001', password: 'wrongpass1' }).catch((e) => e);
  const b = await auth.loginTeacher({ account: '13911111111', password: 'wrongpass1' }).catch((e) => e);
  assert.equal(a.message, b.message);
  assert.equal(a.code, 'E_AUTH');
});

await test('连续错 5 次：锁定，且正确密码也进不去', async () => {
  for (let i = 0; i < 4; i++) {
    await auth.loginTeacher({ account: '13900000001', password: 'nope12345' }).catch(() => {});
  }
  await assert.rejects(
    () => auth.loginTeacher({ account: '13900000001', password: 'zhang12345' }),
    (e) => e.code === 'E_LOCKED',
  );
  // 解锁（模拟 10 分钟后）
  await data.put('user', { id: teacherId, lockedUntil: 0, failedCount: 0 });
});

await test('会话：session() 能读回，logout() 之后为 null', async () => {
  await auth.loginTeacher({ account: '13900000001', password: 'zhang12345' });
  assert.ok(await auth.session());
  await auth.logout();
  assert.equal(await auth.session(), null);
});

await test('改密：旧密码错要拒；改完旧密码失效', async () => {
  await auth.loginTeacher({ account: '13900000001', password: 'zhang12345' });
  await assert.rejects(() => auth.changePassword('badold12', 'newpass123'), (e) => e.code === 'E_AUTH');
  await auth.changePassword('zhang12345', 'newpass123');
  await auth.logout();
  await assert.rejects(() => auth.loginTeacher({ account: '13900000001', password: 'zhang12345' }), (e) => e.code === 'E_AUTH');
  await auth.loginTeacher({ account: '13900000001', password: 'newpass123' });
  await auth.logout();
});

await test('管理员重置密码：生成临时密码，且要求下次改密', async () => {
  await auth.loginTeacher({ account: '13900000000', password: 'admin12345' });
  const { initialPassword } = await auth.adminResetPassword(teacherId);
  assert.ok(initialPassword.length >= 8);
  await auth.logout();
  const { user } = await auth.loginTeacher({ account: '13900000001', password: initialPassword });
  assert.ok(user);
  const s = await auth.session();
  assert.equal(s.mustChangePassword, true);
  await auth.logout();
});

let teacherPw = null;
await test('权限 can()：本人可改、他人不可改、管理员也不可改别人内容', async () => {
  await auth.loginTeacher({ account: '13900000000', password: 'admin12345' });
  const reset = await auth.adminResetPassword(teacherId);
  teacherPw = reset.initialPassword;
  await auth.logout();
  await auth.loginTeacher({ account: '13900000001', password: teacherPw });
  const mine = { ownerId: teacherId, visibility: 'private' };
  const others = { ownerId: 'someone-else', visibility: 'private' };
  assert.equal(auth.can('edit', mine), true);
  assert.equal(auth.can('edit', others), false);
  assert.equal(auth.can('view', others), false);
  assert.equal(auth.can('view', { ownerId: 'x', visibility: 'school' }), true);
  await auth.logout();

  await auth.loginTeacher({ account: '13900000000', password: 'admin12345' });
  assert.equal(auth.can('edit', others), false, '管理员也不能改别人内容（D34）');
  assert.equal(auth.can('manage_user'), true);
  await auth.logout();
});

await test('停用后：登录被拒；已有会话也失效', async () => {
  await auth.loginTeacher({ account: '13900000001', password: teacherPw });
  await data.put('user', { id: teacherId, status: 'disabled' });
  assert.equal(await auth.session(), null, '会话应立刻失效');
  await assert.rejects(() => auth.loginTeacher({ account: '13900000001', password: teacherPw }), (e) => e.code === 'E_DISABLED');
  await data.put('user', { id: teacherId, status: 'active' });
});

console.log(`\n通过 ${passed} 项\n`);
