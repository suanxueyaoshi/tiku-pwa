import assert from 'node:assert/strict';
import { normalizeLayout, pageSize, pageTwips, htmlStyle } from '../src/modules/compose/layout.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n纸张版式测试\n');

await test('默认 A4 竖版', () => {
  const s = pageSize({});
  assert.deepEqual([s.w, s.h], [210, 297]);
});
await test('A4 横版：宽高对调', () => {
  const s = pageSize({ orientation: 'landscape' });
  assert.deepEqual([s.w, s.h], [297, 210]);
});
await test('A3 竖版', () => {
  const s = pageSize({ paper: 'A3' });
  assert.deepEqual([s.w, s.h], [297, 420]);
});
await test('A3 横版', () => {
  const s = pageSize({ paper: 'A3', orientation: 'landscape' });
  assert.deepEqual([s.w, s.h], [420, 297]);
});
await test('填错纸张 → 回到 A4 竖版', () => {
  const l = normalizeLayout({ paper: 'B5', orientation: '斜的' });
  assert.equal(l.paper, 'A4');
  assert.equal(l.orientation, 'portrait');
});
await test('Word 的 twips 换算：A4 = 11906 × 16838', () => {
  const t = pageTwips({});
  assert.deepEqual([t.w, t.h], [11906, 16838]);
});
await test('A3 横版的 twips = 23811 × 16838', () => {
  const t = pageTwips({ paper: 'A3', orientation: 'landscape' });
  assert.deepEqual([t.w, t.h], [23811, 16838]);
});
await test('网页样式里带 @page 尺寸', () => {
  const css = htmlStyle({ paper: 'A3', orientation: 'landscape' });
  assert.ok(css.includes('@page{size:420mm 297mm'), css.slice(0, 120));
});
await test('打印时表格不拆行、表头跨页重复', () => {
  const css = htmlStyle({ paper: 'A4' });
  assert.match(css, /table\.math-table thead\{display:table-header-group\}/);
  assert.match(css, /table\.math-table tr\{page-break-inside:avoid/);
});
console.log(`\n通过 ${passed} 项\n`);
