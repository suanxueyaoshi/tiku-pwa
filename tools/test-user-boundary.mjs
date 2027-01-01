// user 系统表访问边界：敏感字段不可读、建号/首管理员/学生建档/改密走专用入口。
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
console.log('\nuser 访问边界测试\n');

const adminPw = 'admin12345';
const teacherPw = 'teach12345';
let admin, t1, t2;

await test('首次管理员初始化：并发调用只有一个成功', async () => {
  const results = await Promise.allSettled([
    auth.bootstrapAdmin({ name: '管理员A', account: '13800000000', password: adminPw }),
    auth.bootstrapAdmin({ name: '管理员B', account: '13800000001', password: adminPw }),
    auth.bootstrapAdmin({ name: '管理员C', account: '13800000002', password: adminPw }),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const bad = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1, '只能有一个 bootstrap 成功');
  assert.equal(bad.length, 2, '其余必须失败');
  assert.ok(bad.every((r) => r.reason.code === 'E_CONFLICT'));
  assert.equal(await auth.countUsers(), 1);
  admin = ok[0].value;
});

await test('管理员建号：写审计前必须已有真实管理员会话；密码不落明文', async () => {
  await auth.loginTeacher({ account: '13800000000', password: adminPw })
    .catch(async () => auth.loginTeacher({ account: '13800000001', password: adminPw }));
  t1 = await auth.createUser({ role: 'teacher', name: '张老师', account: '13900000001', password: teacherPw, mustChangePassword: false });
  t2 = await auth.createUser({ role: 'teacher', name: '李老师', account: '13900000002', password: 'li12345678', mustChangePassword: false });
  await assert.rejects(() => data.getUserAuth(t1.id), (e) => e.code === 'E_FORBIDDEN');
  assert.ok(!JSON.stringify(await data.list('user', { limit: 10 })).includes(teacherPw), '通用列表不得出现密码哈希或明文');
  assert.ok(!JSON.stringify(await data.list('user', { limit: 10 })).includes('passwordHash'), '通用列表不得出现密码哈希字段');
});

await test('普通教师不能调用 auth.createUser 建号', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13900000001', password: teacherPw });
  await assert.rejects(
    () => auth.createUser({ role: 'admin', name: '伪造管理员', account: '13911111111', password: 'hack12345' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  assert.equal(await auth.countUsers(), 3);
});

await test('教师通用读取只能看自己，且不含认证敏感字段', async () => {
  const { rows } = await data.list('user', { limit: 100 });
  assert.equal(rows.length, 1, '教师不应枚举其他账号');
  assert.equal(rows[0].id, t1.id);
  for (const f of ['salt', 'passwordHash', 'iterations', 'failedCount', 'lockedUntil']) {
    assert.equal(f in rows[0], false, `通用读取不得暴露 ${f}`);
  }
  await assert.rejects(() => data.get('user', t2.id), (e) => e.code === 'E_NOT_FOUND');
});

await test('管理员通用读取：可见账号字段，但仍不含密码哈希/登录状态字段', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000000', password: adminPw })
    .catch(async () => auth.loginTeacher({ account: '13800000001', password: adminPw }));
  const { rows } = await data.list('user', { limit: 100 });
  assert.ok(rows.length >= 3);
  const teacher = rows.find((u) => u.id === t1.id);
  assert.equal(teacher.account, '139****0001');
  for (const f of ['salt', 'passwordHash', 'iterations', 'failedCount', 'lockedUntil']) {
    assert.equal(f in teacher, false, `管理员通用读取也不得暴露 ${f}`);
  }
});

await test('通用 put 不能伪造角色、不能写密码字段、不能绕过专用入口', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13900000001', password: teacherPw });
  await assert.rejects(() => data.put('user', { id: t1.id, role: 'admin' }), (e) => e.code === 'E_FORBIDDEN');

  await auth.logout();
  await auth.loginTeacher({ account: '13800000000', password: adminPw })
    .catch(async () => auth.loginTeacher({ account: '13800000001', password: adminPw }));
  await assert.rejects(() => data.put('user', { id: t1.id, passwordHash: 'x' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.put('user', { id: t1.id, failedCount: 0 }), (e) => e.code === 'E_FORBIDDEN');
  // 管理员合法管理字段仍可用
  const r = await data.put('user', { id: t2.id, quota: 10 });
  assert.ok(r.id === t2.id);
});

await test('登录失败计数与改密走专用入口，改密后旧密码失效', async () => {
  await auth.logout();
  for (let i = 0; i < 3; i++) await auth.loginTeacher({ account: '13900000001', password: 'bad12345' }).catch(() => {});
  await assert.rejects(() => data.getUserAuth(t1.id), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.updateUserCredentials(t1.id, { failedCount: 0 }), (e) => e.code === 'E_FORBIDDEN');
  await auth.loginTeacher({ account: '13900000001', password: teacherPw });
  await auth.changePassword(teacherPw, 'newTeach123');
  await auth.logout();
  await assert.rejects(() => auth.loginTeacher({ account: '13900000001', password: teacherPw }), (e) => e.code === 'E_AUTH');
  await auth.loginTeacher({ account: '13900000001', password: 'newTeach123' });
  await auth.logout();
});

await test('学生邀请码建档：必须真的在名单里，且只能建学生', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13900000002', password: 'li12345678' });
  const cls = await klass.create({ name: '高一(9)班' });
  await klass.addMembersText(cls.id, '小明 001');
  const full = await klass.get(cls.id);
  const member = full.members[0];

  await assert.rejects(
    () => data.createUserRow({ id: 's_forged', role: 'student', name: '名单外' }, { mode: 'student-join', classId: cls.id, studentId: 's_forged' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await assert.rejects(
    () => data.createUserRow({ id: member.studentId, role: 'teacher', name: '假老师' }, { mode: 'student-join', classId: cls.id, studentId: member.studentId }),
    (e) => e.code === 'E_FORBIDDEN',
  );

  await auth.logout();
  const res = await auth.loginStudent({ joinCode: full.joinCode, studentId: member.studentId });
  assert.equal(res.user.role, 'student');
  const me = await data.get('user', member.studentId);
  assert.ok((me.classIds ?? []).includes(cls.id));
  assert.equal('passwordHash' in me, false, '投影不得暴露密码哈希');
  await assert.rejects(() => data.getUserAuth(member.studentId), (e) => e.code === 'E_FORBIDDEN');
});

await test('学生本人可读自己的投影，但读不到其他账号', async () => {
  const s = await auth.session();
  const me = await data.get('user', s.user.id);
  assert.equal(me.id, s.user.id);
  assert.equal('salt' in me, false);
  await assert.rejects(() => data.get('user', t1.id), (e) => e.code === 'E_NOT_FOUND');
});

await test('countRows 只能统计当前账号有权看到的记录', async () => {
  await auth.logout();
  // 前面的改密测试已将该教师密码改为 newTeach123；这里必须使用改密后的凭据。
  await auth.loginTeacher({ account: '13900000001', password: 'newTeach123' });
  const teacherVisible = await data.count('user');
  assert.equal(teacherVisible, 1);
  assert.equal(await data.countRows('user'), teacherVisible, '教师不能通过计数推测其他账号数量');
  const teacherStorage = await data.storageInfo();
  assert.equal(teacherStorage.byTable.user, teacherVisible, '存储概览不能泄露其他账号数量');

  await auth.logout();
  await auth.loginTeacher({ account: admin.account, password: adminPw });
  assert.equal(await data.countRows('user'), 4, '管理员仍可统计全部账号（含前面建档的学生）');
});

console.log(`\n通过 ${passed} 项\n`);
