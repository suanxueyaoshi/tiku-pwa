// 导航过滤：开发自测页默认不显示，?dev=1 才显示
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { navVisible } from '../src/modules/shell/index.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n开发者模式测试\n');

const screens = readdirSync('src/screens').filter((f) => f.endsWith('.js')).map((f) => {
  const src = readFileSync(`src/screens/${f}`, 'utf8');
  const m = src.match(/export const meta = \{[\s\S]{0,300}?\}/)?.[0] ?? '';
  return {
    file: f,
    id: (m.match(/id: '([^']+)'/) ?? [])[1] ?? f,
    devOnly: /devOnly:\s*true/.test(m),
  };
});

test('普通页面：开发者模式关着也显示', () => {
  assert.equal(navVisible({ id: 'bank' }, false, 'teacher'), true);
  assert.equal(navVisible({ id: 'bank' }, true, 'teacher'), true);
});

test('开发页：默认不显示', () => {
  assert.equal(navVisible({ id: 'boot', devOnly: true }, false, 'teacher'), false);
});

test('开发页：?dev=1 时显示', () => {
  assert.equal(navVisible({ id: 'boot', devOnly: true }, true, 'teacher'), true);
});

test('五个开发页都被标记了 devOnly', () => {
  for (const id of ['boot', 'walkthrough', 'demo-bank']) {
    const s = screens.find((x) => x.id === id);
    assert.ok(s, `找不到 ${id}`);
    assert.equal(s.devOnly, true, `${id} 没标 devOnly`);
  }
});

test('业务页没被误标（题库/组卷/黑板/试卷微操/学情）', () => {
  for (const id of ['bank', 'compose', 'board', 'paper', 'analytics', 'import', 'proof']) {
    const s = screens.find((x) => x.id === id);
    assert.ok(s, `找不到 ${id}`);
    assert.equal(s.devOnly, false, `${id} 不该是 devOnly`);
  }
});

test('老师登录后不再落到"题库演示"', () => {
  const main = readFileSync('src/main.js', 'utf8');
  const login = readFileSync('src/screens/login.js', 'utf8');
  assert.ok(!main.includes("goScreen('demo-bank')"), 'main.js 还在跳 demo-bank');
  assert.ok(!login.includes("goScreen('demo-bank')"), 'login.js 还在跳 demo-bank');
  assert.ok(main.includes(": 'bank'"), 'main.js 没改成 bank');
});

test('关掉开发者模式后，菜单里看不到开发页', () => {
  const visible = screens.filter((s) => navVisible(s, false, 'teacher')).map((s) => s.id);
  assert.ok(!visible.includes('boot'));
  assert.ok(!visible.includes('walkthrough'));
  assert.ok(visible.length >= 12, `可见页面只有 ${visible.length} 个，太少`);
});

console.log(`\n通过 ${passed} 项\n`);

