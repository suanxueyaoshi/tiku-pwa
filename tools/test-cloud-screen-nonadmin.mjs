// 云同步页：非管理员/未登录打开不能崩（回归 2026-11-26 的 data-backup 空引用 bug）
// 真跑 render(el)：用最小 DOM 替身，断言非 admin 状态下不抛异常、渲染出页面。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n云同步页非管理员渲染测试\n');

const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

// ---- 浏览器环境替身 ----
const store = new Map();
define('localStorage', {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
});
// fetch 立刻失败，beat()/presence() 的 catch 吞掉，不会挂起
define('fetch', async () => { throw new Error('offline'); });
define('navigator', { onLine: false });
define('setInterval', () => 0);
define('clearInterval', () => {});

// 最小 DOM：记录 innerHTML 文本；querySelector 返回一个带常用属性的 stub；
// 所有元素都存在（用 true 参数），用于验证「无条件绑定的元素必须都渲染出来」。
function makeEl() {
  const el = {
    _html: '',
    isConnected: true,
    // 关键：元素是否存在取决于真实渲染出的 HTML。条件分支里的元素（如 data-backup
    // 只在 admin 渲染）在非 admin 时返回 null，才能复现 null.onclick 崩溃。
    querySelector(sel) {
      const m = /^\[(data-[a-z0-9-]+)\]$/.exec(String(sel || ''));
      if (m && !this._html.includes(m[1])) return null;
      return makeStub();
    },
    querySelectorAll() { return []; },
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return this._html; },
    set(v) { this._html = String(v); },
  });
  return el;
}
function makeStub() {
  return {
    innerHTML: '', textContent: '', value: '', files: [], disabled: false,
    dataset: {}, style: {},
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute() { return null; },
    closest() { return null; }, focus() {}, click() {},
  };
}

const KEY = 'tiku.cloud.config';
const { render } = await import('../src/screens/cloud.js?nonadmin=' + Date.now());

await test('未登录（user=null）打开云同步页：不抛异常且渲染出服务器/老师卡片', async () => {
  store.set(KEY, JSON.stringify({ server: 'http://127.0.0.1:8787', user: null, authExpired: false }));
  const el = makeEl();
  await render(el);
  assert.match(el._html, /云同步/);
  assert.match(el._html, /data-save-server/);
  assert.match(el._html, /data-reg/);
  // 关键回归点：非管理员不应出现 backup 按钮
  assert.doesNotMatch(el._html, /data-backup/);
});

await test('老师身份（role=teacher）打开云同步页：不抛异常', async () => {
  store.set(KEY, JSON.stringify({ server: 'http://127.0.0.1:8787', user: { name: '张老师', role: 'teacher' }, authExpired: false }));
  const el = makeEl();
  await render(el);
  assert.match(el._html, /云同步/);
  assert.doesNotMatch(el._html, /data-backup/);
  assert.doesNotMatch(el._html, /data-admin-panel/);
});

await test('管理员身份：渲染出备份按钮与 admin 面板（保护原有功能不回退）', async () => {
  store.set(KEY, JSON.stringify({ server: 'http://127.0.0.1:8787', user: { name: '管理员', role: 'admin' }, token: 'x', authExpired: false }));
  const el = makeEl();
  await render(el);
  assert.match(el._html, /data-backup/);
  assert.match(el._html, /data-restore/);
  assert.match(el._html, /data-admin-panel/);
});

await test('源码守卫：条件元素 data-backup/data-restore 不得再用无条件 .onclick 绑定', () => {
  const src = readFileSync('src/screens/cloud.js', 'utf8');
  assert.doesNotMatch(src, /querySelector\('\[data-backup\]'\)\.onclick\s*=/);
  assert.doesNotMatch(src, /querySelector\('\[data-restore\]'\)\.onclick\s*=/);
});

console.log(`\n通过 ${passed} 项\n`);
