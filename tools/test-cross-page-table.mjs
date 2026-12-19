// 跨页表格拼接（src/modules/parser/cross-page-table.js）
// 用法：node tools/test-cross-page-table.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  columnsAligned, isRepeatedHeader, isPageTopTable, isPageBottomTable, mergeCrossPageTables,
} from '../src/modules/parser/cross-page-table.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n跨页表格拼接\n');

const cols = [10, 60, 110, 160];
const table = (rows, { x = 10, y = 10, h = 100, xs = cols } = {}) => ({
  rows, xs, box: { x, y, w: 150, h }, spans: rows.map((r) => r.map(() => ({}))), pageHeight: 842,
});

await test('列边界对齐：列数相同、每列 x 差 ≤ colTol(6) 才算', () => {
  assert.equal(columnsAligned([10, 60, 110], [12, 59, 113]), true);
  assert.equal(columnsAligned([10, 60, 110], [10, 60, 200]), false);
  assert.equal(columnsAligned([10, 60], [10, 60]), false);   // 少于 3 列不当表
  assert.equal(columnsAligned([10, 60, 110], [10, 60]), false);
});

await test('重复表头：整行每格都一样才算，差一格就不删', () => {
  assert.equal(isRepeatedHeader([['姓名', '成绩', '备注']], [['姓名', '成绩', '备注']]), true);
  assert.equal(isRepeatedHeader([['姓名', '成绩', '备注']], [['姓名', '分数', '备注']]), false);
  assert.equal(isRepeatedHeader([['', '', '']], [['', '', '']]), false);  // 空行不算表头
});

await test('页顶/页底判据：贴边才算，中间的表不算续表', () => {
  assert.equal(isPageTopTable(table([['a']], { y: 30 }), 842), true);
  assert.equal(isPageTopTable(table([['a']], { y: 400 }), 842), false);
  assert.equal(isPageBottomTable(table([['a']], { y: 700, h: 100 }), 842), true);
  assert.equal(isPageBottomTable(table([['a']], { y: 100, h: 100 }), 842), false);
});

await test('跨页拼接：主表贴底 + 续表贴顶 + 列对齐 → 拼成一张，重复表头删掉', () => {
  const main = table([['姓名', '成绩', '备注'], ['甲', '90', '优']], { y: 700, h: 100 });
  const cont = table([['姓名', '成绩', '备注'], ['乙', '85', '良'], ['丙', '77', '中']], { y: 10, h: 100 });
  const tables = [main, cont];
  const r = mergeCrossPageTables(tables, [842, 842]);
  assert.equal(r.merged, 1);
  assert.equal(r.pairs[0].droppedHeader, true);
  assert.deepEqual(main.rows, [['姓名', '成绩', '备注'], ['甲', '90', '优'], ['乙', '85', '良'], ['丙', '77', '中']]);
  assert.deepEqual(cont.rows, []);
  assert.equal(cont.mergedInto, 0);
});

await test('跨页拼接：续表首行不是重复表头 → 整段保留', () => {
  const main = table([['姓名', '成绩', '备注'], ['甲', '90', '优']], { y: 700, h: 100 });
  const cont = table([['乙', '85', '良'], ['丙', '77', '中']], { y: 10, h: 100 });
  const r = mergeCrossPageTables([main, cont], [842, 842]);
  assert.equal(r.merged, 1);
  assert.equal(r.pairs[0].droppedHeader, false);
  assert.equal(main.rows.length, 4);
  assert.equal(main.rows[2][0], '乙');
});

await test('跨页拼接：列不对齐不拼（防把两张无关的表拼起来）', () => {
  const main = table([['姓名', '成绩', '备注'], ['甲', '90', '优']], { y: 700, h: 100 });
  const cont = table([['姓名', '成绩', '备注'], ['乙', '85', '良']], { y: 10, h: 100, xs: [10, 90, 170, 250] });
  const r = mergeCrossPageTables([main, cont], [842, 842]);
  assert.equal(r.merged, 0);
  assert.equal(main.rows.length, 2);
  assert.equal(cont.mergedInto, undefined);
});

await test('跨页拼接：两张表都在页中间不拼（不是页底→页顶关系）', () => {
  const main = table([['a', 'b', 'c'], ['d', 'e', 'f']], { y: 300, h: 100 });
  const cont = table([['g', 'h', 'i'], ['j', 'k', 'l']], { y: 300, h: 100 });
  const r = mergeCrossPageTables([main, cont], [842, 842]);
  assert.equal(r.merged, 0);
});

await test('跨页拼接：不同页高不拼（页高不同说明不是同一份文档的两页）', () => {
  const main = table([['a', 'b', 'c'], ['d', 'e', 'f']], { y: 700, h: 100 });
  const cont = table([['g', 'h', 'i'], ['j', 'k', 'l']], { y: 10, h: 100 });
  const r = mergeCrossPageTables([main, cont], [842, 595]);
  assert.equal(r.merged, 0);
});

await test('三张表连续两页各一张：只拼相邻那对，不串三张', () => {
  const t1 = table([['h1', 'h2', 'h3'], ['a', 'b', 'c']], { y: 700, h: 100 });
  const t2 = table([['h1', 'h2', 'h3'], ['d', 'e', 'f']], { y: 10, h: 100 });
  const t3 = table([['x', 'y', 'z']], { y: 300, h: 80 });
  const r = mergeCrossPageTables([t1, t2, t3], [842, 842, 842]);
  assert.equal(r.merged, 1);
  assert.equal(t1.rows.length, 3);
  assert.equal(t3.rows.length, 1);
});

await test('跨页拼接：spans 跟着拼（行数与 rows 对齐）', () => {
  const main = table([['a', 'b', 'c'], ['d', 'e', 'f']], { y: 700, h: 100 });
  const cont = table([['g', 'h', 'i']], { y: 10, h: 100 });
  mergeCrossPageTables([main, cont], [842, 842]);
  assert.equal(main.spans.length, main.rows.length);
});

await test('接线：pdf.js 调用合并并回读 tableMerge；续表占位符被过滤', () => {
  const src = readFileSync('src/modules/parser/pdf.js', 'utf8');
  assert.match(src, /mergeCrossPageTables\(/);
  assert.match(src, /tableMerge,/);
  assert.match(src, /mergedSlots/);
  // 消费端跳过续表空壳，别挂一张空表到题上
  const idx = readFileSync('src/modules/importer/index.js', 'utf8');
  assert.match(idx, /mergedInto != null/);
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
