// 第五轮：默认图标窄栏、可选自动隐藏、校对/黑板自动专注、版本号回顶栏。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync('src/modules/shell/index.js', 'utf8');
const css = readFileSync('src/ui/app.css', 'utf8');
const settings = readFileSync('src/screens/settings.js', 'utf8');
const sw = readFileSync('sw.js', 'utf8');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\nUI 第五轮测试\n');

test('默认图标窄栏，旧 open 偏好会迁移', () => {
  assert.match(shell, /rail: 'closed'/);
  assert.match(shell, /if \(!p\.railV2\) \{ p\.rail = 'closed'; p\.railV2 = true; \}/);
  assert.match(shell, /aria-label="更多"/);
  assert.match(shell, /NAV_ICON/);
  assert.match(shell, /railHint\.v1/);
  assert.match(sw, /skipWaiting\(\)/);
});

test('自动隐藏侧栏：设置开关 + 左边缘 + 500ms 收回', () => {
  assert.match(settings, /data-ui-auto-side/);
  assert.match(shell, /autoSide/);
  assert.match(shell, /side-edge/);
  assert.match(shell, /setTimeout\(\(\) => autoSideEl\?\.classList\.remove\('auto-open'\), 500\)/);
  assert.match(css, /data-auto-side="on"/);
  assert.match(css, /data-rail="closed"\] \.nav \.nav-ico \{ display: none; \}/, '手机抽屉不能图标+文字叠一起');
});

test('校对/黑板自动专注，Esc/按钮可退出', () => {
  assert.match(shell, /FOCUS_SCREENS = new Set\(\['proof', 'board'\]\)/);
  assert.match(shell, /data-focus-exit/);
  assert.match(shell, /appEl\.dataset\.focus/);
  assert.match(settings, /data-ui-auto-focus/);
  assert.match(css, /data-focus="on"/);
});

test('版本号回顶栏', () => {
  assert.match(shell, /data-build title="构建版本">v\$\{BUILD\.id\}/);
});

console.log(`\n通过 ${passed} 项\n`);
