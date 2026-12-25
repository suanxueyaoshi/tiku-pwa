// 云同步运行期契约：真的跑一遍，而不是只检查源码里有没有写某个字符串。
// 覆盖第七轮复查的 E-2 / E-3 / E-4 / E-7，以及本地 OCR 自启链路。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { defaultServer } from '../src/modules/cloud-client/index.js';
import { CLOUD_AUTH_EXPIRED, CLOUD_AUTH_RESTORED } from '../src/modules/cloud-client/events.js';
import { assertCorsConfig, allowedOrigins, resolveCorsOrigin } from '../server/src/cors.js';

const KEY = 'tiku.cloud.config';
const read = (p) => readFileSync(p, 'utf8');
const jsonResponse = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

/* ---------- 浏览器环境替身 ---------- */
const store = new Map();
define('localStorage', {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
});
const bus = new EventTarget();
class TestCustomEvent extends Event {
  constructor(type, opts = {}) { super(type, opts); this.detail = opts.detail ?? null; }
}
define('CustomEvent', TestCustomEvent);
define('dispatchEvent', (e) => bus.dispatchEvent(e));
let fetchCalls = [];
let responder = async () => jsonResponse(200, { ok: true });
define('fetch', async (url, opts) => { fetchCalls.push({ url, opts }); return responder(url, opts); });

const setCfg = (obj) => store.set(KEY, JSON.stringify(obj));
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

console.log('\n云同步运行期契约测试\n');

/* ---------- E-3：默认服务器按宿主推断 ---------- */
test('defaultServer：本地与生产都同源，无 location 才回退 8787', () => {
  assert.equal(defaultServer({ hostname: '127.0.0.1', origin: 'http://127.0.0.1:5177' }), 'http://127.0.0.1:5177');
  assert.equal(defaultServer({ hostname: 'localhost', origin: 'http://localhost:5177' }), 'http://localhost:5177');
  assert.equal(defaultServer({ hostname: 'tiku.example.com', origin: 'https://tiku.example.com' }), 'https://tiku.example.com');
  assert.equal(defaultServer(undefined), 'http://127.0.0.1:8787');
});

test('旧配置里残留的 127.0.0.1:8787 自动改回同源（否则被 CSP 拦死）', async () => {
  define('location', { hostname: '127.0.0.1', origin: 'http://127.0.0.1:5177', href: 'http://127.0.0.1:5177/' });
  store.clear();
  const m = await import('../src/modules/cloud-client/index.js?case=legacy-local');
  setCfg({ server: 'http://127.0.0.1:8787', token: 'L1' });
  assert.equal(m.state().server, 'http://127.0.0.1:5177', '跨端口地址会被 CSP 拦，必须自动纠正');
  setCfg({ server: 'https://my.example.com', token: 'L2' });
  assert.equal(m.state().server, 'https://my.example.com', '手动填的远处服务器不能被覆盖');
});

test('生产宿主下 state().server 真的自动同源（不是硬编码 127.0.0.1）', async () => {
  define('location', { hostname: 'tiku.example.com', origin: 'https://tiku.example.com', href: 'https://tiku.example.com/' });
  store.clear();
  const m = await import('../src/modules/cloud-client/index.js?case=prod-server');
  assert.equal(m.state().server, 'https://tiku.example.com');
});

/* ---------- E-4：CORS 生产强制、本地不通配 ---------- */
test('生产漏配 CORS_ORIGIN 时启动期抛错，显式配置才放行', () => {
  assert.throws(() => assertCorsConfig({ configured: '', isProd: true }), /CORS_ORIGIN/);
  assert.throws(() => assertCorsConfig({ configured: '   ', isProd: true }), /CORS_ORIGIN/);
  assert.equal(assertCorsConfig({ configured: 'https://tiku.example.com', isProd: true }), true);
  assert.equal(assertCorsConfig({ configured: '', isProd: false }), true);
});

test('本地默认来源不含 *，陌生 Origin 不会被回显', () => {
  assert.ok(!allowedOrigins('').includes('*'));
  assert.deepEqual(allowedOrigins(''), ['http://127.0.0.1:5177', 'http://localhost:5177']);
  assert.equal(resolveCorsOrigin({ configured: '', requestOrigin: 'https://evil.example.com' }), 'http://127.0.0.1:5177');
  assert.equal(resolveCorsOrigin({ configured: '', requestOrigin: 'http://localhost:5177' }), 'http://localhost:5177');
  assert.equal(resolveCorsOrigin({ configured: 'https://tiku.example.com', requestOrigin: 'https://evil.example.com' }), 'https://tiku.example.com');
  assert.equal(resolveCorsOrigin({ configured: 'https://tiku.example.com', requestOrigin: 'https://tiku.example.com' }), 'https://tiku.example.com');
  assert.throws(() => allowedOrigins('*'), /不允许使用通配/);\n  assert.throws(() => assertCorsConfig({ configured: 'https://tiku.example.com,*', isProd: true }), /不允许使用通配/);
});

/* ---------- E-2 / E-7：401 集中清凭据 + 广播 + 可行动错误 ---------- */
const loadClient = async (tag) => {
  const m = await import(`../src/modules/cloud-client/index.js?case=${tag}`);
  return m;
};

test('401 login_required：清 token、持久化 authExpired、广播事件、抛可识别错误', async () => {
  const m = await loadClient('expired');
  setCfg({ server: 'https://tiku.example.com', token: 'T1', user: { id: 'u1' }, authExpired: false });
  const seen = [];
  const onExpired = () => seen.push('expired');
  bus.addEventListener(CLOUD_AUTH_EXPIRED, onExpired);
  fetchCalls = [];
  responder = async () => jsonResponse(401, { ok: false, error: 'login_required' });
  await assert.rejects(m.raw('/api/me'), (e) => e.status === 401 && e.code === 'login_required' && /重新登录/.test(e.message));
  assert.equal(m.state().token, null, 'token 没清掉');
  assert.equal(m.state().authExpired, true, '过期标记没持久化');
  assert.deepEqual(seen, ['expired'], '没广播过期事件');
  assert.equal(fetchCalls[0].url, 'https://tiku.example.com/api/me');
  assert.match(fetchCalls[0].opts.headers.authorization, /Bearer T1/, '探活没带 token');
  bus.removeEventListener(CLOUD_AUTH_EXPIRED, onExpired);
});

test('登录接口的 401 bad_login 不会误清凭据', async () => {
  const m = await loadClient('bad-login');
  setCfg({ server: 'https://tiku.example.com', token: 'T2', authExpired: false });
  fetchCalls = [];
  responder = async () => jsonResponse(401, { ok: false, error: 'bad_login' });
  await assert.rejects(m.loginTeacher('u', 'wrong'), (e) => e.status === 401);
  assert.equal(m.state().token, 'T2');
  assert.equal(m.state().authExpired, false);
});

test('重新登录成功会清掉过期标记并广播恢复事件', async () => {
  const m = await loadClient('restored');
  setCfg({ server: 'https://tiku.example.com', token: null, authExpired: true });
  const seen = [];
  const onRestored = () => seen.push('restored');
  bus.addEventListener(CLOUD_AUTH_RESTORED, onRestored);
  responder = async () => jsonResponse(200, { ok: true, token: 'T3', user: { id: 'u1', name: '老师' } });
  await m.loginTeacher('u', 'p');
  assert.equal(m.state().token, 'T3');
  assert.equal(m.state().authExpired, false);
  assert.deepEqual(seen, ['restored']);
  bus.removeEventListener(CLOUD_AUTH_RESTORED, onRestored);
});

test('主动退出 / 换服务器都不会被误标成「需要重新登录」', async () => {
  const m = await loadClient('logout');
  setCfg({ server: 'https://tiku.example.com', token: 'T4', authExpired: false });
  responder = async () => jsonResponse(401, { ok: false, error: 'login_required' });
  await m.logout();
  assert.equal(m.state().authExpired, false, 'logout 不应留下过期标记');
  assert.equal(m.state().token, null);
  setCfg({ server: 'http://127.0.0.1:8787', token: 'T5', authExpired: true });
  m.setServer('https://other.example.com');
  assert.equal(m.state().authExpired, false, '换服务器应清掉旧的过期标记');
});

test('网络失败仍判为同步离线（不带 status），不会被当成登录过期', async () => {
  const m = await loadClient('network');
  setCfg({ server: 'https://tiku.example.com', token: 'T6', authExpired: false });
  responder = async () => { const e = new Error('boom'); e.name = 'TypeError'; throw e; };
  await assert.rejects(m.raw('/api/me'), (e) => e.code === 'network_error' && e.status === undefined);
  assert.equal(m.state().token, 'T6', '网络问题不该清掉凭据');
  assert.equal(m.state().authExpired, false);
});

/* ---------- 防误删的契约断言（补充，不替代上面的行为测试） ---------- */
test('外壳探活不再打免鉴权的 /health，且接了重登状态与事件', () => {
  const shell = read('src/modules/shell/index.js');
  assert.ok(!/await fetch\([^\n]*\/health/.test(shell), '探活又退回 /health 了');
  assert.ok(shell.includes("'/api/me'"), '没打需要鉴权的 /api/me');
  assert.ok(shell.includes('MSG.relogin') && shell.includes('toastAction'), '缺需要重新登录状态与重登入口');
  assert.ok(shell.includes('CLOUD_AUTH_EXPIRED') && shell.includes('CLOUD_AUTH_RESTORED'), '没监听会话状态事件');
  // 契约断言需覆盖 app.js 与拆分后的 routes/ 全部文件（合并读，避免迁代码后误判）。
  const routeSrc = readdirSync('server/src/routes').filter((f) => f.endsWith('.js')).map((f) => read(`server/src/routes/${f}`)).join('\n');
  const app = `${read('server/src/app.js')}\n${routeSrc}`;
  assert.ok(!/CORS_ORIGIN \|\| '\*'/.test(app), 'CORS 又退回通配默认了');
  assert.ok(app.includes('assertCorsConfig'), '没做生产启动期断言');
  assert.ok(read('deploy/tiku.service').includes('NODE_ENV=production'), 'systemd 没标记生产环境');
});

test('本地 OCR 启动链路已退役（识别统一走云端）', () => {
  for (const f of ['start-tiku.cmd', 'start-tiku-server.cmd', '启动提库.cmd']) {
    assert.ok(!read(f).includes('start-ocr-service.cmd'), `${f} 不应再拉起本地 OCR`);
  }
  for (const f of ['start-ocr-service.cmd', '启动OCR服务.cmd', 'tools/ocr-service.py', 'tools/pp-server.py']) {
    assert.ok(!existsSync(f), `${f} 应已随本地模型一起删除`);
  }
  assert.ok(read('start-tiku-server.cmd').includes('dev-server.mjs'), '主程序启动链路不能被误删');
});

/* ---------- 执行 ---------- */
let passed = 0;
for (const [name, fn] of cases) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log(`\n共 ${cases.length} 项：通过 ${passed}，失败 ${cases.length - passed}\n`);
