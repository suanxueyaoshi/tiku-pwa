// 首位管理员 bootstrap：不得信任普通字符串 mode，必须走不可伪造内部能力与数据层原子初始化。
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
console.log('\n首位管理员 bootstrap 安全测试\n');

await test('伪造 mode/内部能力的并发调用全部拒绝，不会建出管理员', async () => {
  const attempts = await Promise.allSettled([
    () => data.createUserRow({ role: 'admin', name: '假A', account: '13800001001' }, { mode: 'bootstrap' }),
    () => data.createUserRow({ role: 'admin', name: '假B', account: '13800001002' }, { mode: 'bootstrap' }),
    () => data.bootstrapFirstAdminRecord(Object.freeze(Object.create(null)), { role: 'admin', name: '假C', account: '13800001003' }),
    () => data.bootstrapFirstAdminRecord(null, { role: 'admin', name: '假D', account: '13800001004' }),
    () => data.bootstrapFirstAdminRecord('bootstrap', { role: 'admin', name: '假E', account: '13800001005' }),
  ].map((fn) => fn()));
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 0, '伪造入口不得成功');
  assert.ok(attempts.every((r) => r.status === 'rejected' && r.reason.code === 'E_FORBIDDEN'));
  assert.equal(await data.countUsers(), 0, '伪造入口不得写入任何账号');
});

await test('真实入口并发调用只成功创建一个首位管理员', async () => {
  const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => auth.bootstrapAdmin({
    name: '首位管理员' + i, account: '1380000200' + i, password: 'admin12345',
  })));
  const ok = results.filter((r) => r.status === 'fulfilled');
  const bad = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1, '只能有一个成功');
  assert.equal(bad.length, 5, '其余必须在数据层原子校验处失败');
  assert.ok(bad.every((r) => r.reason.code === 'E_CONFLICT'));
  assert.equal(await auth.countUsers(), 1);
  const raw = await auth.loginTeacher({ account: ok[0].value.account, password: 'admin12345' });
  assert.equal(raw.user.role, 'admin');
  await auth.logout();
});

await test('初始化完成后再次调用 bootstrap 与旧 mode 入口均拒绝', async () => {
  await assert.rejects(() => auth.bootstrapAdmin({ name: '第二个管理员', account: '13800009999', password: 'admin12345' }), (e) => e.code === 'E_CONFLICT');
  await assert.rejects(() => data.createUserRow({ role: 'admin', name: '旧入口', account: '13800008888' }, { mode: 'bootstrap' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.bootstrapFirstAdminRecord(Object.freeze(Object.create(null)), { role: 'admin', name: '伪造', account: '13800007777' }), (e) => e.code === 'E_FORBIDDEN');
  assert.equal(await data.countUsers(), 1);
});

console.log(`\n通过 ${passed} 项\n`);
