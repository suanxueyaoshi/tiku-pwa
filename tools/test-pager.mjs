import assert from 'node:assert/strict';
const pageCount = (total, size) => Math.max(1, Math.ceil(total / size));
const clampPage = (page, total, size) => Math.min(Math.max(0, page), pageCount(total, size) - 1);
const windowOf = (page, total, size, span = 2) => {
  const pages = pageCount(total, size);
  const from = Math.max(0, page - span);
  const to = Math.min(pages - 1, page + span);
  return { from, to, pages };
};

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n分页测试\n');

await test('页数：63 题、每页 20 → 4 页', () => assert.equal(pageCount(63, 20), 4));
await test('页数：正好整除', () => assert.equal(pageCount(60, 20), 3));
await test('没有题也有 1 页（不显示 NaN）', () => assert.equal(pageCount(0, 20), 1));
await test('页码越界会被夹住', () => {
  assert.equal(clampPage(99, 63, 20), 3);
  assert.equal(clampPage(-5, 63, 20), 0);
});
await test('页码窗口：中间页前后各 2 页', () => {
  const w = windowOf(2, 200, 20, 2);   // 共 10 页
  assert.equal(w.from, 0);
  assert.equal(w.to, 4);
  assert.equal(w.pages, 10);
});
await test('页码窗口：最后一页不会超出', () => {
  const w = windowOf(9, 200, 20, 2);
  assert.equal(w.to, 9);
});
console.log(`\n通过 ${passed} 项\n`);
