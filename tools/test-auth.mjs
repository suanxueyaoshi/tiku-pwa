// auth（门卫）行为测试：密码哈希、登录、锁定、改密、权限
// 用法：node tools/test-auth.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as account from '../src/modules/account/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
console.log('\\nauth 模块测试\\n');

let teacherId, adminId;
const adminAccount = '13900000000';
const adminPassword = 'admin12345';
const teacherAccount = '13900000001';
const teacherPassword = 'zhang12345';

const admin = await auth.bootstrapAdmin({
  name: '管理员', account: adminAccount, password: adminPassword,
});
adminId = admin.id;

await test('安全：未登录时不能通过 createUser 创建账号', async () => {
  await auth.logout();
  await assert.rejects(
    () => auth.createUser({ role: 'teacher', name: '未授权', account: '13900000008', password: 'unauth12345' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  assert.equal(await auth.countUsers(), 1, '未授权调用不能增加账号');
});

await test('首次初始化：管理员只能 bootstrap 一次', async () => {
  await assert.rejects(
    () => auth.bootstrapAdmin({ name: '第二管理员', account: '13900000007', password: 'second12345' }),
    (e) => e.code === 'E_CONFLICT',
  );
  assert.equal(await auth.countUsers(), 1);
});

await test('建号：管理员登录后可创建账号，密码不落明文', async () => {
  await auth.loginTeacher({ account: adminAccount, password: adminPassword });
  const t = await auth.createUser({
    role: 'teacher', name: '张老师', account: teacherAccount, password: teacherPassword,
  });
  teacherId = t.id;
  await assert.rejects(() => data.getUserAuth(teacherId), (e) => e.code === 'E_FORBIDDEN');
  const projected = await data.get('user', teacherId);
  assert.equal(projected.passwordHash, undefined, '通用投影不得暴露密码哈希');
  assert.ok(!JSON.stringify(projected).includes(teacherPassword), '整行里不该出现密码原文');
  assert.equal(projected.mustChangePassword, true, '新号首登必须改密');
});

await test('建号：手机号重复要被挡住', async () => {
  await assert.rejects(
    () => auth.createUser({ role: 'teacher', name: '李四', account: teacherAccount, password: 'abcd12345' }),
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
  const { user, session } = await auth.loginTeacher({ account: teacherAccount, password: teacherPassword });
  assert.equal(user.name, '张老师');
  assert.equal(session.role, 'teacher');
  assert.equal(data.getActor().id, teacherId, 'data 的当前身份应同步');
  await assert.rejects(
    () => auth.createUser({ role: 'teacher', name: '越权建号', account: '13900000006', password: 'blocked12345' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  assert.equal(await auth.countUsers(), 2, '普通教师不能创建额外账号');
});

await test('登录失败：账号/密码错都是同一句话（不泄露账号是否存在）', async () => {
  const a = await auth.loginTeacher({ account: teacherAccount, password: 'wrongpass1' }).catch((e) => e);
  const b = await auth.loginTeacher({ account: '13911111111', password: 'wrongpass1' }).catch((e) => e);
  assert.equal(a.message, b.message);
  assert.equal(a.code, 'E_AUTH');
});

await test('连续错 5 次：锁定，且正确密码也进不去', async () => {
  for (let i = 0; i < 4; i++) {
    await auth.loginTeacher({ account: teacherAccount, password: 'nope12345' }).catch(() => {});
  }
  await assert.rejects(
    () => auth.loginTeacher({ account: teacherAccount, password: teacherPassword }),
    (e) => e.code === 'E_LOCKED',
  );
  await assert.rejects(() => data.resetUserLoginState(teacherId), (e) => e.code === 'E_FORBIDDEN');
  await auth.loginTeacher({ account: adminAccount, password: adminPassword });
  await auth.adminClearLoginLock(teacherId);
  await auth.logout();
});

await test('会话：session() 能读回，logout() 之后为 null', async () => {
  await auth.loginTeacher({ account: teacherAccount, password: teacherPassword });
  assert.ok(await auth.session());
  await auth.logout();
  assert.equal(await auth.session(), null);
});

await test('改密：旧密码错要拒；改完旧密码失效', async () => {
  await auth.loginTeacher({ account: teacherAccount, password: teacherPassword });
  await assert.rejects(() => auth.changePassword('badold12', 'newpass123'), (e) => e.code === 'E_AUTH');
  await auth.changePassword(teacherPassword, 'newpass123');
  await auth.logout();
  await assert.rejects(() => auth.loginTeacher({ account: teacherAccount, password: teacherPassword }), (e) => e.code === 'E_AUTH');
  await auth.loginTeacher({ account: teacherAccount, password: 'newpass123' });
  await auth.logout();
});

await test('管理员重置密码：生成临时密码，且要求下次改密', async () => {
  await auth.loginTeacher({ account: adminAccount, password: adminPassword });
  const { initialPassword } = await auth.adminResetPassword(teacherId);
  assert.ok(initialPassword.length >= 8);
  await auth.logout();
  const { user } = await auth.loginTeacher({ account: teacherAccount, password: initialPassword });
  assert.ok(user);
  const s = await auth.session();
  assert.equal(s.mustChangePassword, true);
  await auth.logout();
});

let teacherPw = null;
await test('权限 can()：本人可改、他人不可改、管理员也不可改别人内容', async () => {
  await auth.loginTeacher({ account: adminAccount, password: adminPassword });
  const reset = await auth.adminResetPassword(teacherId);
  teacherPw = reset.initialPassword;
  await auth.logout();
  await auth.loginTeacher({ account: teacherAccount, password: teacherPw });
  const mine = { ownerId: teacherId, visibility: 'private' };
  const others = { ownerId: 'someone-else', visibility: 'private' };
  assert.equal(auth.can('edit', mine), true);
  assert.equal(auth.can('edit', others), false);
  assert.equal(auth.can('view', others), false);
  assert.equal(auth.can('view', { ownerId: 'x', visibility: 'school' }), true);
  await auth.logout();

  await auth.loginTeacher({ account: adminAccount, password: adminPassword });
  assert.equal(auth.can('edit', others), false, '管理员也不能改别人内容（D34）');
  assert.equal(auth.can('manage_user'), true);
  await auth.logout();
});

await test('停用后：登录被拒；伪造管理员身份写账号被拒', async () => {
  await auth.loginTeacher({ account: teacherAccount, password: teacherPw });
  await assert.rejects(
    async () => data.setActor({ id: adminId, role: 'admin', name: '管理员' }),
    (e) => e.code === 'E_FORBIDDEN',
    '普通模块不能伪造管理员 actor 停用他人',
  );
  await auth.logout();
  await auth.loginTeacher({ account: adminAccount, password: adminPassword });
  await account.disable(teacherId, '测试停用账号');
  await auth.logout();
  await assert.rejects(() => auth.loginTeacher({ account: teacherAccount, password: teacherPw }), (e) => e.code === 'E_DISABLED');
  await auth.loginTeacher({ account: adminAccount, password: adminPassword });
  await account.enable(teacherId);
  await auth.logout();
});

await test('直接调用原始凭据与建号入口一律拒绝', async () => {
  await auth.loginTeacher({ account: teacherAccount, password: teacherPw });
  await assert.rejects(() => data.getUserAuth(teacherId), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.findUserAuthByAccount(teacherAccount), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.updateUserCredentials(teacherId, { passwordHash: 'x' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.resetUserLoginState(teacherId), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.createUserRow({ role: 'admin' }, { mode: 'bootstrap' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.createUserRow({ role: 'student' }, { mode: 'student-join', classId: 'c', studentId: 's' }), (e) => e.code === 'E_FORBIDDEN');
  await auth.logout();
});

console.log(`\\n通过 ${passed} 项\\n`);
