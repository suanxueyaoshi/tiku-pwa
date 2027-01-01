// PR72 第三阶段信任根加固：内部能力交付、云班级受控验证、actor 身份防伪造与正常业务保留。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as klass from '../src/modules/class/index.js';
import * as account from '../src/modules/account/index.js';
import { seedDemo, loginDemo } from './fixtures-demo.mjs';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const KEY = 'tiku.cloud.config';
const store = new Map();
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define('localStorage', {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
});
let cloudClasses = [];
let cloudFail = false;
define('fetch', async (url) => {
  if (String(url).includes('/api/classes')) {
    if (cloudFail) return new Response(JSON.stringify({ ok: false, error: 'unavailable' }), { status: 503 });
    return new Response(JSON.stringify({ ok: true, classes: cloudClasses }), { status: 200 });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
});

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await loginDemo(auth, 'zhang');
const zhangId = (await auth.session()).user.id;
await loginDemo(auth, 'li');
const liId = (await auth.session()).user.id;
await loginDemo(auth, 'admin');
const adminId = (await auth.session()).user.id;
await auth.logout();

const frozenFake = () => Object.freeze(Object.create(null));

console.log('\n信任边界加固测试\n');

await test('1. 内部能力交付：无公开注册入口，重复/伪造/抢先注册均不能取得权限', async () => {
  assert.equal(data.bindInternalCapability, undefined, '旧的公开注册入口必须移除');
  assert.equal(typeof auth.bindAuthTrust, 'function');
  assert.throws(() => auth.bindAuthTrust(frozenFake()), (e) => e.code === 'E_FORBIDDEN', '重复绑定必须被拒');
  assert.throws(() => auth.bindAuthTrust(null), (e) => e.code === 'E_FORBIDDEN');
  assert.throws(() => auth.bindAuthTrust('auth'), (e) => e.code === 'E_FORBIDDEN');

  // 尝试用独立模块实例抢注：即便该副本接受对象，也无法把权限落到真实数据模块上
  const attackerAuth = await import('../src/modules/auth/index.js?attacker=' + Date.now());
  try { attackerAuth.bindAuthTrust(frozenFake()); } catch { /* 抢注被拒也可 */ }
  await assert.rejects(
    () => attackerAuth.loginTeacher({ account: '13800000001', password: 'zhang12345' }),
    (e) => e.code === 'E_FORBIDDEN',
    '抢注副本不能登录/读取真实数据',
  );
  await assert.rejects(
    () => attackerAuth.createUser({ role: 'admin', name: '伪造', account: '13800009999', password: 'admin12345' }),
    (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_AUTH',
  );
  assert.equal(await auth.countUsers(), 3, '不能因此多出账号');
});

await test('2. 伪造内部能力访问认证凭据/会话/映射/建号/身份全部拒绝', async () => {
  const caps = [frozenFake(), null, 'auth', 'mapping', {}, undefined];
  for (const cap of caps) {
    await assert.rejects(() => data.getUserAuth(zhangId, cap), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.findUserAuthByAccount('13800000001', cap), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.updateUserCredentials(zhangId, { status: 'disabled' }, cap), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.resetUserLoginState(zhangId, cap), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.createAdminUserRecord(cap, { role: 'admin', name: '假管理员', account: '13800007777' }), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.bootstrapFirstAdminRecord(cap, { role: 'admin', name: '假首位', account: '13800007778' }), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.getSessionSetting(cap), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.saveSessionSetting(cap, { userId: adminId, role: 'admin', expiresAt: Date.now() + 9e6 }), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.clearSessionSetting(cap), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.readClassIdMapSetting(cap), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.writeClassIdMapSetting({ localToCloud: {}, cloudToLocal: {} }, cap), (e) => e.code === 'E_FORBIDDEN');
    await assert.rejects(() => data.joinStudentByCode(cap, { joinCode: 'AAAAAAAA', classId: 'c', studentId: 's' }), (e) => e.code === 'E_FORBIDDEN');
    assert.throws(() => data.setActor(cap, { id: adminId, role: 'admin', name: '假管理员' }), (e) => e.code === 'E_FORBIDDEN');
    assert.throws(() => data.setAdminOverride(cap, true), (e) => e.code === 'E_FORBIDDEN');
    assert.throws(() => data.getAdminOverride(cap), (e) => e.code === 'E_FORBIDDEN');
  }
  assert.equal(data.getActor().role, 'guest', '身份未被伪造改变');
});

await test('3. 云班级验证只能走受控云端流程：伪造回调/无令牌/他人班/服务不可用/身份不符均拒绝', async () => {
  const classMapping = await import('../src/modules/class/mapping.js');
  const cloud = await import('../src/modules/cloud-client/index.js?trust=' + Date.now());
  const setCloud = ({ id = zhangId, role = 'teacher', token = 't' } = {}) => {
    store.set(KEY, JSON.stringify({ server: 'http://x', token, user: { id, role }, class: { id: 'cloud-A' }, cursor: 0 }));
  };
  await loginDemo(auth, 'zhang');
  const cls = await klass.create({ name: '信任测试班' });
  cloudClasses = [
    { id: 'cloud-A', teacherId: zhangId },
    { id: 'cloud-other', teacherId: 'other-teacher' },
  ];
  setCloud();

  await assert.rejects(
    () => classMapping.bindClass(cls.id, 'cloud-A', { verifyCloudClass: async () => true }),
    (e) => e.code === 'E_FORBIDDEN',
    'mapping.bindClass 必须拒绝外部验证回调',
  );
  await assert.rejects(
    () => classMapping.bindClass(cls.id, 'cloud-A', async () => true),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await assert.rejects(
    () => cloud.bindLocalClass(cls.id, 'cloud-A', { verifyCloudClass: async () => true }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  setCloud({ token: '' });
  await assert.rejects(() => cloud.bindLocalClass(cls.id, 'cloud-A'), (e) => e.code === 'E_CLOUD_UNVERIFIED', '无令牌必须拒绝');
  setCloud();
  await assert.rejects(() => cloud.bindLocalClass(cls.id, 'cloud-other'), (e) => e.code === 'E_FORBIDDEN', '他人云班级必须拒绝');
  await assert.rejects(() => classMapping.bindClass(cls.id, 'cloud-none'), (e) => e.code === 'E_FORBIDDEN', '不存在的云班级必须拒绝');
  cloudFail = true;
  await assert.rejects(() => cloud.bindLocalClass(cls.id, 'cloud-A'), (e) => e.code === 'E_CLOUD_UNVERIFIED', '服务不可用必须拒绝');
  cloudFail = false;
  setCloud({ id: liId });
  await assert.rejects(() => cloud.bindLocalClass(cls.id, 'cloud-A'), (e) => e.code === 'E_FORBIDDEN', '云端账号与本地登录人不一致必须拒绝');
  let map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, cls.id), null, '所有失败路径都不得写入映射');

  setCloud();
  await cloud.bindLocalClass(cls.id, 'cloud-A');
  map = await classMapping.readMap();
  assert.equal(classMapping.toCloud(map, cls.id), 'cloud-A', '合法绑定仍成功');
  await loginDemo(auth, 'li');
  await assert.rejects(() => cloud.bindLocalClass(cls.id, 'cloud-A'), (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_NOT_FOUND', '非本地班管理者不能绑定');
  await auth.logout();
});

await test('4. actor 身份伪造与身份状态入口全部关闭', async () => {
  await loginDemo(auth, 'zhang');
  assert.equal(data.getActor().id, zhangId);
  const before = data.getActor();
  assert.equal(auth.setCurrentSession, undefined, '会话缓存写入入口不得再对外暴露');
  assert.throws(() => data.setActor({ id: adminId, role: 'admin', name: '伪造管理员' }), (e) => e.code === 'E_FORBIDDEN');
  assert.throws(() => data.setActor(frozenFake()), (e) => e.code === 'E_FORBIDDEN');
  assert.throws(() => data.setActor('auth', { id: adminId, role: 'admin', name: '伪造管理员' }), (e) => e.code === 'E_FORBIDDEN');
  assert.throws(() => data.setAdminOverride(true), (e) => e.code === 'E_FORBIDDEN');
  assert.throws(() => data.getAdminOverride(), (e) => e.code === 'E_FORBIDDEN');
  assert.throws(() => auth.exitLocalStudent(), (e) => e.code === 'E_FORBIDDEN', '线上版不能借单机版入口伪造教师身份');
  assert.deepEqual(data.getActor(), before, 'actor 未被任何伪造入口改变');

  // 伪造尝试后也不能读取/修改 user、adminView、仅管理员功能
  await assert.rejects(() => data.get('user', adminId), (e) => e.code === 'E_NOT_FOUND');
  await assert.rejects(() => data.put('user', { id: zhangId, role: 'admin', status: 'active' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.get('settings', 'adminView'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.put('settings', { id: 'adminView', on: true, at: Date.now() }), (e) => e.code === 'E_FORBIDDEN');
  const settings = await data.list('settings', { limit: 5000, includeDeleted: true });
  assert.equal(settings.rows.some((r) => r.id === 'adminView' || r.id === 'session' || r.id === 'classIdMap'), false);
  await assert.rejects(() => account.listUsers(), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => account.setFullBankView(true), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.transferOwner('question', zhangId, liId), (e) => e.code === 'E_FORBIDDEN');

  // 经典越权：改他人班级
  await loginDemo(auth, 'li');
  const liCls = await klass.create({ name: '李老师班' });
  await loginDemo(auth, 'zhang');
  await assert.rejects(() => data.put('class', { id: liCls.id, name: '被张老师改写' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.remove('class', liCls.id), (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_NOT_FOUND');
  await assert.rejects(() => data.get('class', liCls.id), (e) => e.code === 'E_NOT_FOUND');
  await auth.logout();
});

await test('5. 合法业务流程保留：教师建班/出题、学生登录、管理员账号管理与全库视图', async () => {
  await loginDemo(auth, 'zhang');
  const cls = await klass.create({ name: '正常教学班' });
  await klass.addMembersText(cls.id, '小刚 301');
  const full = await klass.get(cls.id);
  const sid = full.members[0].studentId;
  await data.put('question', { stem: '张老师私有题', visibility: 'private', type: 'fill', parts: [] });
  await auth.logout();

  await auth.loginStudent({ joinCode: full.joinCode, studentId: sid });
  assert.equal(data.getActor().role, 'student');
  assert.throws(() => data.setActor({ id: zhangId, role: 'teacher', name: '伪造老师' }), (e) => e.code === 'E_FORBIDDEN');
  const s = await auth.session();
  assert.equal(s.user.id, sid);
  await assert.rejects(() => data.put('class', { id: cls.id, name: '学生改班' }), (e) => e.code === 'E_FORBIDDEN');
  await auth.logout();

  await loginDemo(auth, 'admin');
  const users = await account.listUsers();
  assert.ok(Array.isArray(users) && users.length >= 4, '管理员应能列出账号');
  const zhangRow = users.find((u) => u.id === zhangId);
  assert.ok(zhangRow && zhangRow.accountMasked.includes('****'), '账号列表必须脱敏');
  assert.equal('account' in zhangRow, false, '列表不得返回完整账号');
  assert.equal(JSON.stringify(users).includes('13800000001'), false, '列表不得出现明文手机号');
  const beforeView = await data.list('question', { limit: 100 });
  assert.equal(beforeView.rows.some((r) => r.stem === '张老师私有题'), true, '管理员默认可以查看教师私有题');
  await account.setFullBankView(true, '验收');
  const all = await data.list('question', { limit: 100 });
  assert.ok(all.rows.some((r) => r.stem === '张老师私有题'), '管理员全库视图仍可用');
  await account.setFullBankView(false);
  assert.equal((await data.list('question', { limit: 100 })).rows.some((r) => r.stem === '张老师私有题'), true, '关闭全库视图开关不能撤销管理员既定权限');
  const created = await auth.createUser({ role: 'teacher', name: '新老师', account: '13800004444', password: 'newteach12345', mustChangePassword: false });
  assert.ok(created.id);
  await auth.logout();
  assert.equal(data.getActor().role, 'guest');
  assert.equal(await auth.session(), null);
  assert.equal(auth.can('manage_user'), false);
});

console.log(`\n通过 ${passed} 项\n`);
