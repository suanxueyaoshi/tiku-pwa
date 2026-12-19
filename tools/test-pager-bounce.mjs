import assert from 'node:assert/strict';
// 页内没数据时，应该退到最后一个有数据的页
const bounce = (page, total, size) => (page > 0 && page * size >= total ? Math.max(0, Math.ceil(total / size) - 1) : page);

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n空页回退测试\n');

await test('第 4 页删到只剩 21 条 → 回第 2 页', () => {
  assert.equal(bounce(3, 21, 20), 1);
});
await test('第 2 页，共 21 条 → 不动', () => {
  assert.equal(bounce(1, 21, 20), 1);
});
await test('全删光了 → 回第 1 页', () => {
  assert.equal(bounce(3, 0, 20), 0);
});
await test('第 1 页永远不回退', () => {
  assert.equal(bounce(0, 0, 20), 0);
});
console.log(`\n通过 ${passed} 项\n`);
