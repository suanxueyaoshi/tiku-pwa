// 深链回跳与后退回落的行为级回归：直接跑落地页决策纯函数，并验证调用链真的接上了。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  pickLanding, pickPopstate, PENDING_KEY, storePending, readPending, clearPending,
} from '../src/modules/shell/landing.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(p, 'utf8');
const SCREENS = ['login', 'bank', 'proof', 'compose', 'classes', 'student-home', 'knowledge'];
const teacher = { role: 'teacher' };
const student = { role: 'student' };

console.log('\n深链回跳 / 浏览器后退测试\n');

test('未登录访问深链：先落登录页，并记住原目标', () => {
  const r = pickLanding({ session: null, hash: 'compose', screenIds: SCREENS });
  assert.equal(r.screen, 'login');
  assert.equal(r.remember, 'compose');
  assert.equal(r.consumePending, false);
});

test('未登录无 hash / 目标是 login：不产生无意义的待回跳项', () => {
  assert.deepEqual(pickLanding({ session: null, hash: '', screenIds: SCREENS }).remember, null);
  assert.deepEqual(pickLanding({ session: null, hash: 'login', screenIds: SCREENS }).remember, null);
  assert.deepEqual(pickLanding({ session: null, hash: 'not-a-screen', screenIds: SCREENS }).remember, null);
});

test('登录后优先回跳待办深链，且只消费一次', () => {
  const r = pickLanding({ session: teacher, hash: 'compose', pending: 'compose', screenIds: SCREENS });
  assert.equal(r.screen, 'compose');
  assert.equal(r.consumePending, true);
  const again = pickLanding({ session: teacher, hash: '', pending: '', screenIds: SCREENS });
  assert.equal(again.screen, 'workbench', '消费后不能继续回跳到旧目标');
});

test('已登录按角色取默认页，学生不会被丢到老师页', () => {
  assert.equal(pickLanding({ session: teacher, screenIds: SCREENS }).screen, 'workbench');
  assert.equal(pickLanding({ session: student, screenIds: SCREENS }).screen, 'student-home');
});

test('已登录且 hash 有效：沿用 URL 深链', () => {
  assert.equal(pickLanding({ session: teacher, hash: 'proof', screenIds: SCREENS }).screen, 'proof');
});

test('浏览器后退：有 state / hash 用之，空 hash 按角色回落', () => {
  assert.equal(pickPopstate({ stateScreen: 'bank', hash: 'proof' }), 'bank');
  assert.equal(pickPopstate({ hash: 'proof', role: 'teacher' }), 'proof');
  assert.equal(pickPopstate({ hash: '', role: null }), 'login');
  assert.equal(pickPopstate({ hash: '', role: 'teacher' }), 'workbench');
  assert.equal(pickPopstate({ hash: '', role: 'student' }), 'student-home');
});

test('待回跳目标在会话存储里可写入、读取、清除', () => {
  const map = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  storePending('compose');
  assert.equal(map.get(PENDING_KEY), 'compose');
  assert.equal(readPending(), 'compose');
  clearPending();
  assert.equal(readPending(), '');
  delete globalThis.sessionStorage;
});

test('无 sessionStorage 的嵌入环境不抛错', () => {
  delete globalThis.sessionStorage;
  assert.doesNotThrow(() => storePending('compose'));
  assert.equal(readPending(), '');
  assert.doesNotThrow(() => clearPending());
});

test('调用链已接线：门禁存目标、登录成功回跳、后退空 hash 补地址栏', () => {
  const shell = read('src/modules/shell/index.js');
  const login = read('src/screens/login.js');
  assert.ok(shell.includes('storePending(screenId)'), '未登录门禁没有记住目标');
  assert.ok(shell.includes('pickPopstate('), '后退没有走回落决策');
  assert.ok(shell.includes('history.replaceState'), '空 hash 时地址栏没有补回');
  assert.ok(shell.includes('readPending()'), '落地页没有读待回跳项');
  assert.equal((login.match(/goAfterLogin\(\)/g) || []).length, 3, '登录成功三处入口都要走回跳');
  assert.ok(!login.includes("goScreen('bank')"), '还有写死落到题库的入口');
});

console.log(`\n通过 ${passed} 项\n`);
