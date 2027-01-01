// settings key 级权限：session/classIdMap 只能走内部受控入口，adminView 仅管理员，
// 通用 get/list/byIndex/scan/put/remove/restore/hardPut/restorePut 均不能绕过。
import assert from 'node:assert/strict';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as klass from '../src/modules/class/index.js';
import * as account from '../src/modules/account/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
console.log('\nsettings 访问边界测试\n');

let adminId, zhangId, studentId, zhangClass;
await test('准备：管理员/教师/学生身份与一条真实会话', async () => {
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  adminId = (await auth.session()).user.id;
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  zhangId = (await auth.session()).user.id;
  zhangClass = await klass.create({ name: '张老师班' });
  await klass.addMembersText(zhangClass.id, '小明 001');
  const full = await klass.get(zhangClass.id);
  const member = full.members[0];
  await auth.logout();
  const res = await auth.loginStudent({ joinCode: full.joinCode, studentId: member.studentId });
  studentId = res.user.id;
});

async function asTeacher() {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
}
async function asAdmin() {
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
}
async function attackSettings(expectedCode = 'E_FORBIDDEN') {
  for (const [id, row] of [
    ['session', { id: 'session', userId: adminId, role: 'admin', expiresAt: Date.now() + 86400000 }],
    ['classIdMap', { id: 'classIdMap', localToCloud: { evil: 'cloud-evil' }, cloudToLocal: { 'cloud-evil': 'evil' } }],
  ]) {
    await assert.rejects(() => data.get('settings', id), (e) => e.code === expectedCode, `get ${id}`);
    await assert.rejects(() => data.put('settings', row), (e) => e.code === expectedCode, `put ${id}`);
    await assert.rejects(() => data.remove('settings', id), (e) => e.code === expectedCode, `remove ${id}`);
    await assert.rejects(() => data.restore('settings', id), (e) => e.code === expectedCode, `restore ${id}`);
    await assert.rejects(() => data.hardPut('settings', row), (e) => e.code === expectedCode, `hardPut ${id}`);
    await assert.rejects(() => data.restorePut('settings', row), (e) => e.code === expectedCode, `restorePut ${id}`);
    await assert.rejects(() => data.hardDelete('settings', id), (e) => e.code === expectedCode, `hardDelete ${id}`);
    await assert.rejects(() => data.setSyncedRev('settings', id, 9), (e) => e.code === expectedCode, `setSyncedRev ${id}`);
  }
}

await test('学生：直接读取/篡改 session 与 classIdMap 全部被拒', async () => {
  await auth.loginStudent({ joinCode: (await (async () => {
    await auth.logout(); await asTeacher(); const c = await klass.get(zhangClass.id); await auth.logout(); return c.joinCode;
  })()), studentId });
  await attackSettings();
  const s = await auth.session();
  assert.equal(s.user.id, studentId, '既有学生会话不被篡改');
});

await test('教师：直接读取/篡改 session 与 classIdMap 全部被拒', async () => {
  await auth.logout();
  await asTeacher();
  await attackSettings();
  const session = await auth.session();
  assert.equal(session.user.id, zhangId, '既有教师会话不被篡改');
});

await test('管理员：通用入口也不能读写 session/classIdMap（仅内部专用入口）', async () => {
  await auth.logout();
  await asAdmin();
  await attackSettings();
  const session = await auth.session();
  assert.equal(session.user.id, adminId);
});

await test('列表/索引/扫描不泄露受控 settings', async () => {
  await auth.logout();
  await asTeacher();
  const listed = await data.list('settings', { limit: 5000, includeDeleted: true });
  assert.equal(listed.rows.some((r) => r.id === 'session' || r.id === 'classIdMap'), false);
  const indexed = await data.byIndex('settings', 'id', 'session', 10);
  assert.equal(indexed.some((r) => r.id === 'session'), false);
  const scanned = await data.scan('settings', { limit: 5000 });
  assert.equal(scanned.some((r) => r.id === 'session' || r.id === 'classIdMap'), false);
  await assert.rejects(() => data.getMany('settings', ['session']), (e) => e.code === 'E_FORBIDDEN');
  await auth.logout();
  await asAdmin();
  const raw = await data.exportRowsRaw('settings');
  assert.equal(raw.some((r) => r.id === 'session' || r.id === 'classIdMap'), false, '管理员原始导出也不含会话/映射内部状态');
});

await test('adminView 仅管理员可读写，普通教师被拒', async () => {
  await auth.logout();
  await asTeacher();
  await assert.rejects(() => data.get('settings', 'adminView'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.put('settings', { id: 'adminView', on: true }), (e) => e.code === 'E_FORBIDDEN');
  await auth.logout();
  await asAdmin();
  await data.put('settings', { id: 'adminView', on: true, at: Date.now(), by: adminId });
  assert.equal((await data.get('settings', 'adminView')).on, true);
  await account.setFullBankView(false);
  assert.equal((await data.get('settings', 'adminView')).on, false);
  await auth.logout();
});

await test('映射/会话内部受控入口无能力或伪造能力一律拒绝', async () => {
  await auth.logout();
  await assert.rejects(() => data.readClassIdMapSetting(Object.freeze(Object.create(null))), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.writeClassIdMapSetting({}, Object.freeze(Object.create(null))), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.getSessionSetting(Object.freeze(Object.create(null))), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.saveSessionSetting(Object.freeze(Object.create(null)), {}), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.clearSessionSetting('auth'), (e) => e.code === 'E_FORBIDDEN');
});

await test('正常本地设置与认证会话仍可用，未误伤合法业务', async () => {
  await asTeacher();
  await data.put('settings', { id: 'cart', ids: ['q1'], updatedAt: Date.now(), cloudRev: 0 });
  assert.deepEqual((await data.get('settings', 'cart')).ids, ['q1']);
  assert.equal((await auth.session()).user.id, zhangId);
  await auth.logout();
  assert.equal(await auth.session(), null);
});

console.log(`\n通过 ${passed} 项\n`);
