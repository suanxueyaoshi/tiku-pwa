// account（账号后台）行为测试：建号、停用、改角色、重置、额度、审计、移交
// 用法：node tools/test-account.mjs
import assert from 'node:assert/strict';
import { test, openFresh, passed } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as account from '../src/modules/account/index.js';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';

await openFresh();

console.log('\naccount 模块测试\n');

let teacherId, adminId;

await test('老师调账号后台：一律 E_FORBIDDEN', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await assert.rejects(() => account.listUsers(), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => account.createUser({ role: 'teacher', name: 'X', account: '13800000009' }), (e) => e.code === 'E_FORBIDDEN');
  await auth.logout();
});

await test('管理员建号：返回初始密码，密码不落明文', async () => {
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const res = await account.createUser({ role: 'teacher', name: '王老师', account: '13800000008' });
  teacherId = res.id;
  assert.ok(res.initialPassword.length >= 8);
  const row = await data.get('user', teacherId);
  assert.ok(!JSON.stringify(row).includes(res.initialPassword), '库里不该出现初始密码');
  assert.equal(row.mustChangePassword, true);
  const me = (await auth.session()).user;
  adminId = me.id;
});

await test('列表：管理员只得到脱敏手机号，不再返回完整账号', async () => {
  const rows = await account.listUsers();
  const wang = rows.find((r) => r.id === teacherId);
  assert.equal(wang.name, '王老师');
  assert.equal('account' in wang, false, '账号列表不得返回明文手机号');
  assert.equal(wang.accountMasked, '138****0008', '只提供脱敏版');
});

await test('列表：非管理员调不到（打码也没有）', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await assert.rejects(() => account.listUsers(), (e) => e.code === 'E_FORBIDDEN');
  await auth.logout();
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
});

await test('改角色：写审计（旧→新）', async () => {
  const r = await account.setRole(teacherId, 'admin');
  assert.equal(r.changed, true);
  const log = await account.auditLog();
  const rec = log.find((a) => a.action === 'set_role' && a.targetId === teacherId);
  assert.equal(rec.before, 'teacher');
  assert.equal(rec.after, 'admin');
  await account.setRole(teacherId, 'teacher');
});

await test('停用：被停的人立刻登不上；启用后能登', async () => {
  const { initialPassword } = await account.resetPassword(teacherId);
  await account.disable(teacherId, '测试');
  await auth.logout();
  await assert.rejects(() => auth.loginTeacher({ account: '13800000008', password: initialPassword }), (e) => e.code === 'E_DISABLED');
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  await account.enable(teacherId);
  await auth.logout();
  const ok = await auth.loginTeacher({ account: '13800000008', password: initialPassword });
  assert.ok(ok.user);
  await auth.logout();
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
});

await test('最后管理员保护不能被角色修改、通用写入、硬删除或软删除绕过', async () => {
  await assert.rejects(() => account.disable(adminId, '自锁'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => account.setRole(adminId, 'teacher'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.put('user', { id: adminId, role: 'teacher' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.put('user', { id: adminId, status: 'disabled' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.put('user', { id: adminId, classIds: [] }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.remove('user', adminId), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardPut('user', { id: adminId, role: 'teacher' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardDelete('user', adminId), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardDelete('class', 'any-class'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardDelete('audit', 'any-audit'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardPut('class', { id: 'any-class', ownerId: adminId }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardPut('audit', { id: 'any-audit', ownerId: adminId }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardPut('attempt', { id: 'student-attempt', ownerId: 'student-x' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardPut('assignmentSubmission', { id: 'student-submission', ownerId: 'student-x' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.restorePut('user', { id: adminId, role: 'teacher', status: 'active' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.restorePut('user', { id: 'forged-admin', role: 'admin', status: 'active' }), (e) => e.code === 'E_FORBIDDEN');
  const rawUsers = await data.exportRowsRaw('user');
  await data.restoreTablesAtomic({ user: rawUsers.filter((u) => u.id !== adminId) });
  assert.equal((await data.get('user', adminId)).role, 'admin', '整表恢复即使缺少管理员行，也必须保留当前管理员');
  await assert.rejects(() => data.restoreTablesAtomic({
    user: rawUsers.map((u) => u.id === adminId ? { ...u, role: 'teacher' } : u),
  }), (e) => e.code === 'E_FORBIDDEN');
});


await test('最后管理员保护：并发降级与并发删除也只能成功一个', async () => {
  const updateAdapter = createMemoryAdapter();
  await updateAdapter.init(['user', 'class']);
  await updateAdapter.put('user', { id: 'admin-a', role: 'admin', status: 'active', deleted: false, rev: 1 });
  await updateAdapter.put('user', { id: 'admin-b', role: 'admin', status: 'active', deleted: false, rev: 1 });
  const updates = await Promise.allSettled([
    updateAdapter.updateAccountUserAtomic('admin-a', { role: 'teacher' }),
    updateAdapter.updateAccountUserAtomic('admin-b', { status: 'disabled' }),
  ]);
  assert.equal(updates.filter((r) => r.status === 'fulfilled').length, 1, '两个并发降级中只能有一个成功');
  assert.equal(updates.filter((r) => r.status === 'rejected' && r.reason.code === 'E_FORBIDDEN').length, 1);
  const activeAfterUpdate = (await updateAdapter.all('user')).filter((u) => !u.deleted && u.role === 'admin' && u.status !== 'disabled');
  assert.equal(activeAfterUpdate.length, 1, '并发降级后必须至少保留一个有效管理员');

  const removeAdapter = createMemoryAdapter();
  await removeAdapter.init(['user', 'class']);
  await removeAdapter.put('user', { id: 'admin-a', role: 'admin', name: '管理员甲', status: 'active', deleted: false, rev: 1 });
  await removeAdapter.put('user', { id: 'admin-b', role: 'admin', name: '管理员乙', status: 'active', deleted: false, rev: 1 });
  await removeAdapter.put('class', { id: 'class-a', members: [{ studentId: 'admin-a', name: '管理员甲' }] });
  const removals = await Promise.allSettled([
    removeAdapter.removeAccountUserAtomic('admin-a'),
    removeAdapter.removeAccountUserAtomic('admin-b'),
  ]);
  assert.equal(removals.filter((r) => r.status === 'fulfilled').length, 1, '两个并发删除中只能有一个成功');
  assert.equal(removals.filter((r) => r.status === 'rejected' && r.reason.code === 'E_FORBIDDEN').length, 1);
  const usersAfterRemove = await removeAdapter.all('user');
  assert.equal(usersAfterRemove.filter((u) => !u.deleted && u.role === 'admin' && u.status !== 'disabled').length, 1,
    '并发删除后必须至少保留一个有效管理员');
  assert.equal(usersAfterRemove.filter((u) => u.deleted).length, 1);
  assert.equal((await removeAdapter.get('class', 'class-a')).members.length, 0,
    '删除账号时应在同一操作中清理班级名单');
});

await test('额度：0 表示不限，负数被拒', async () => {
  await account.setQuota(teacherId, 100);
  assert.equal((await account.listUsers()).find((u) => u.id === teacherId).quota, 100);
  await account.setQuota(teacherId, 0);
  assert.equal((await account.listUsers()).find((u) => u.id === teacherId).quota, null);
  await assert.rejects(() => account.setQuota(teacherId, -5), (e) => e.code === 'E_VALIDATION');
});

await test('移交：只允许交给启用中的教师，管理员保留查看权限', async () => {
  // 老师建一道题（管理员按项目规则可以查看教师私有题）
  await auth.logout();
  await auth.loginTeacher({ account: '13800000008', password: (await (async () => {
    await auth.logout();
    await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
    const r = await account.resetPassword(teacherId);
    await auth.logout();
    await auth.loginTeacher({ account: '13800000008', password: r.initialPassword });
    return r.initialPassword;
  })()) });
  const { id: qid } = await data.put('question', { stem: '移交给别人的题', subject: 'math', type: 'fill', parts: [] });
  await auth.logout();

  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const before = await data.list('question', {}).then((r) => r.total);
  assert.equal(before, 1, '管理员按产品规则可以查看老师私有题');

  const student = await account.createUser({ role: 'student', name: '移交测试学生', account: '13900000001', password: 'StudentPass123' });
  await assert.rejects(() => account.transfer(teacherId, student.id, 'bank'), (e) => e.code === 'E_FORBIDDEN');
  const inactive = await account.createUser({ role: 'teacher', name: '停用接收人', account: '13900000002', password: 'TeacherPass123' });
  await account.disable(inactive.id, '测试无效移交接收人');
  await assert.rejects(() => account.transfer(teacherId, inactive.id, 'bank'), (e) => e.code === 'E_FORBIDDEN');
  await account.removeUser(inactive.id, '测试账号删除原子清理');
  const removedRaw = (await data.exportRowsRaw('user')).find((u) => u.id === inactive.id);
  assert.equal(removedRaw.deleted, true);
  assert.equal(removedRaw.status, 'disabled');
  assert.deepEqual(removedRaw.classIds, []);

  const target = (await account.listUsers()).find((u) => u.name === '李老师');
  const res = await account.transfer(teacherId, target.id, 'bank');
  assert.ok(res.result.some((r) => r.table === 'question' && r.moved === 1));

  const after = await data.list('question', {}).then((r) => r.total);
  assert.equal(after, 1, '移交不撤销管理员查看教师私有题的权限');
  const row = await data.get('question', qid);
  assert.equal(row.ownerId, target.id, '内容归属必须转给指定教师');
});

await test('移交对象不能是自己', async () => {
  await assert.rejects(() => account.transfer(adminId, adminId, 'all'), (e) => e.code === 'E_VALIDATION');
});

console.log(`\n通过 ${passed} 项\n`);
