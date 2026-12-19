// 动态图象讲题演示：模板、步骤、全屏适配、老师确认。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync('src/dynamic-graph-demo.html', 'utf8');
let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n动态图象讲题演示测试\n');

test('5 个学科模板都在', () => {
  for (const key of ['quad', 'line', 'trig', 'proj', 'pend']) assert.ok(html.includes(`${key}:`), `缺模板 ${key}`);
  assert.ok(html.includes('二次函数') && html.includes('抛体') && html.includes('单摆'));
});

test('讲题步骤 + 上一步/下一步 + 老师确认在', () => {
  for (const key of ['STEPS', 'stepbar', 'prevStep', 'nextStep', '确认用于讲题']) assert.ok(html.includes(key), `缺 ${key}`);
});

test('填满屏幕：100dvh + 手机/平板/横屏断点', () => {
  assert.ok(html.includes('100dvh'));
  assert.ok(html.includes('@media(max-width:620px)'));
  assert.ok(html.includes('@media(orientation:landscape)'));
});

test('原生 SVG，无外部图形库', () => {
  assert.ok(html.includes("document.createElementNS"));
  assert.ok(!/geogebra|desmos|phet/i.test(html));
});

console.log(`\n通过 ${passed} 项\n`);
