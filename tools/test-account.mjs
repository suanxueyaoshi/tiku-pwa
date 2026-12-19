// account（账号后台）行为测试：建号、停用、改角色、重置、额度、审计、移交
// 用法：node tools/test-account.mjs
import assert from 'node:assert/strict';
import { test, openFresh, passed } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as account from '../src/modules/account/index.js';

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

await test('列表：管理员能看明文手机号，同时提供打码版', async () => {
  const rows = await account.listUsers();
  const wang = rows.find((r) => r.id === teacherId);
  assert.equal(wang.name, '王老师');
  assert.equal(wang.account, '13800000008', '管理员要看明文（方便联系）');
  assert.equal(wang.accountMasked, '138****0008', '打码版同时保留，界面可切换');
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

await test('不能停用最后一个管理员', async () => {
  await assert.rejects(() => account.disable(adminId, '自锁'), (e) => e.code === 'E_FORBIDDEN');
});

await test('额度：0 表示不限，负数被拒', async () => {
  await account.setQuota(teacherId, 100);
  assert.equal((await account.listUsers()).find((u) => u.id === teacherId).quota, 100);
  await account.setQuota(teacherId, 0);
  assert.equal((await account.listUsers()).find((u) => u.id === teacherId).quota, null);
  await assert.rejects(() => account.setQuota(teacherId, -5), (e) => e.code === 'E_VALIDATION');
});

await test('移交：题目归属换人，且管理员仍未看到内容', async () => {
  // 老师建一道题（管理员此时看不到）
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
  assert.equal(before, 0, '管理员看不到老师的私有题');

  const target = (await account.listUsers()).find((u) => u.name === '李老师');
  const res = await account.transfer(teacherId, target.id, 'bank');
  assert.ok(res.result.some((r) => r.table === 'question' && r.moved === 1));

  const after = await data.list('question', {}).then((r) => r.total);
  assert.equal(after, 0, '移交后管理员仍然看不到内容');
  const row = await data.get('question', qid).catch(() => null);
  assert.equal(row, null, '内容对管理员仍不可见');
});

await test('移交对象不能是自己', async () => {
  await assert.rejects(() => account.transfer(adminId, adminId, 'all'), (e) => e.code === 'E_VALIDATION');
});

console.log(`\n通过 ${passed} 项\n`);
