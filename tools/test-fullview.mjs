import { seedDemo } from './fixtures-demo.mjs';
// 全库视图（D58）测试：管理员可临时看全校私有题，且开关留审计
// 用法：node tools/test-fullview.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as account from '../src/modules/account/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);

console.log('\n全库视图测试\n');

await test('默认：最高权限管理员按新权限口径可查看教师私有题', async () => {
  // 张老师建一道私有题
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await data.put('question', { stem: '张老师的私有题', subject: 'math', type: 'fill', parts: [] });
  await auth.logout();

  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  data.setAdminOverride(false);
  assert.equal((await data.list('question', {})).total, 1, '管理员默认即可查看教师私有题');
});

await test('打开全库视图：管理员仍能看到，并写了审计', async () => {
  await account.setFullBankView(true, '了解全校题库覆盖');
  assert.equal((await data.list('question', {})).total, 1);

  const log = await account.auditLog();
  const rec = log.find((a) => a.action === 'open_full_bank_view');
  assert.ok(rec, '应有 open_full_bank_view 审计');
  assert.equal(rec.after.reason, '了解全校题库覆盖');
});

await test('关闭全库视图：管理员仍保留题目最高权限，并写审计', async () => {
  await account.setFullBankView(false, '看完了');
  assert.equal((await data.list('question', {})).total, 1, '关闭全库视图不降低题目最高权限');
  const log = await account.auditLog();
  assert.ok(log.some((a) => a.action === 'close_full_bank_view'));
});

await test('老师即使知道这个开关也打不开（E_FORBIDDEN）', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await assert.rejects(() => account.setFullBankView(true), (e) => e.code === 'E_FORBIDDEN');
});

await test('重启后恢复上次状态（管理员）', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  await account.setFullBankView(true, '再开一次');
  data.setAdminOverride(false);         // 模拟刷新页面
  const st = await account.restoreFullBankView();
  assert.equal(st.on, true);
  assert.equal((await data.list('question', {})).total, 1);
});

await test('非管理员恢复状态时强制关闭', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const st = await account.restoreFullBankView();
  assert.equal(st.on, false);
  assert.equal((await data.list('question', {})).total, 1, '只看到自己的那 1 条');
});

console.log(`\n通过 ${passed} 项\n`);
