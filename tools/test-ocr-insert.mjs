// 插入逻辑：包裹 $...$、光标位置、替换选中
import assert from 'node:assert/strict';

function insertInto(value, cursor, latex, { selEnd = null } = {}) {
  const snippet = `$${latex}$`;
  const s0 = cursor ?? value.length;
  const s1 = selEnd ?? s0;
  return value.slice(0, s0) + snippet + value.slice(s1);
}

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n公式插入测试\n');

await test('插到末尾', () => {
  assert.equal(insertInto('已知函数', 4, '\\frac{1}{2}'), '已知函数$\\frac{1}{2}$');
});
await test('插到光标处', () => {
  assert.equal(insertInto('已知，求最小值', 2, 'x^{2}'), '已知$x^{2}$，求最小值');
});
await test('替换选中内容', () => {
  assert.equal(insertInto('已知ABC，求', 2, 'x', { selEnd: 5 }), '已知$x$，求');
});
await test('空题干也能插', () => {
  assert.equal(insertInto('', 0, '\\sqrt{5}'), '$\\sqrt{5}$');
});
console.log(`\n通过 ${passed} 项\n`);
