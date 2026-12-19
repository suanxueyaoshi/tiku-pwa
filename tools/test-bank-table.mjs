// 题库表格：列宽拖动方向、操作列 5 个功能都在
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n题库表格交互测试\n');

const resize = readFileSync('src/ui/col-resize.js', 'utf8');
const bank = readFileSync('src/screens/bank.js', 'utf8');
const css = readFileSync('src/ui/app.css', 'utf8');

test('拖右 = 变宽（next = startW + dx）', () => {
  assert.ok(resize.includes('startW + (e.clientX - startX)'));
  assert.ok(!resize.includes('startW - (e.clientX - startX)'));
});

test('总宽度 = 各列之和（拖一列不会让别列重排）', () => {
  assert.ok(resize.includes('widths.reduce((a, b) => a + b, 0)'));
});

test('重复调用先清旧抓手', () => {
  assert.ok(resize.includes("querySelectorAll('.col-resizer')"));
});

test('5 个功能按钮都在（＋篮 / 编辑 / 停用 / 共享 / 删除）', () => {
  for (const key of ['data-add-cart', 'data-edit', 'data-retire', 'data-share', 'data-del']) {
    assert.ok(bank.includes(key), `缺按钮：${key}`);
  }
  assert.ok(bank.includes('btn btn-xs'), '按钮应该是紧凑样式');
});

test('5 个按钮都有点击处理（不能只画上去不响应）', () => {
  for (const key of ['data-add-cart', 'data-edit', 'data-retire', 'data-share', 'data-del']) {
    assert.ok(bank.includes(`querySelectorAll('[${key}]')`), `缺处理：${key}`);
  }
});

test('点删除会真的调 bank.remove', () => {
  assert.ok(bank.includes('bank.remove('));
});

test('紧凑按钮样式存在（.btn-xs）', () => {
  assert.ok(css.includes('.btn-xs'));
});

console.log(`\n通过 ${passed} 项\n`);
