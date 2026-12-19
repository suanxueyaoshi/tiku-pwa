// PDF 表格还原（src/modules/parser/pdf.js）的回归测试。
// 用法：node tools/test-pdf-table.mjs
//
// 背景：以前是「全页横线 y 去重 + 竖线 x 去重，凑一个覆盖全页的大网格」，
// 一页只要有两张表（或表外加了条下划线），线就混在一起，列数虚高、格子全是空串。
// 实测「2027 一轮复习要点」输出
//   ["集合运算","","集合的并集","","集合的交集","","","集合的补集"] —— 中间那堆空串
// 就是别的表的竖线混进来的。这里把「按线相交聚簇、一簇一张表」的判据锁住。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clusterTableLines, tableBoxesFromLines, groupRadicals } from '../src/modules/parser/pdf.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

/** 横线：y 是中心 */
const h = (x, y, w) => ({ x, y, w, h: 1 });
/** 竖线：x 是中心 */
const v = (x, y, hh) => ({ x, y, w: 1, h: hh });
const VIEW = { width: 595, height: 842 };

/** 造一个 rows×cols 的网格线框 */
function grid(x0, y0, w, hh, rows, cols) {
  const hs = [];
  const vs = [];
  for (let r = 0; r <= rows; r += 1) hs.push(h(x0, y0 + (hh / rows) * r, w));
  for (let c = 0; c <= cols; c += 1) vs.push(v(x0 + (w / cols) * c, y0, hh));
  return { hs, vs };
}

/* ---------- 聚簇 ---------- */

await test('两张表挨在一页上：聚成两簇，各用自己的线', () => {
  const a = grid(60, 100, 200, 80, 2, 3);
  const b = grid(60, 300, 300, 60, 2, 4);
  const cl = clusterTableLines([...a.hs, ...b.hs], [...a.vs, ...b.vs]);
  assert.equal(cl.length, 2, '两张表必须分开，混在一起就会有空列');
});

await test('一张表 + 表外一条下划线：下划线单独成簇（然后被门槛筛掉）', () => {
  const a = grid(60, 100, 200, 80, 2, 3);
  const underline = h(60, 250, 400);            // 表格下方的一段正文下划线
  const cl = clusterTableLines([...a.hs, underline], a.vs);
  assert.equal(cl.length, 2);
  const boxes = tableBoxesFromLines([...a.hs, underline], a.vs, VIEW);
  assert.equal(boxes.length, 1, '下划线不能把表格撑大，也不能自己成表');
});

/* ---------- 成表门槛 ---------- */

await test('2×2 的最小表格认得出来', () => {
  const g = grid(60, 100, 120, 40, 2, 2);
  const boxes = tableBoxesFromLines(g.hs, g.vs, VIEW);
  assert.equal(boxes.length, 1);
  assert.deepEqual(boxes[0].xs.length, 3);
  assert.deepEqual(boxes[0].ys.length, 3);
});

await test('只有外框（1×1）：不成表', () => {
  const g = grid(60, 100, 200, 80, 1, 1);
  assert.equal(tableBoxesFromLines(g.hs, g.vs, VIEW).length, 0);
});

await test('竖线只画了半截（装饰线）：不过簇高 60% 的门槛', () => {
  const g = grid(60, 100, 200, 80, 2, 3);
  g.vs.push(v(300, 100, 20));                   // 半截竖线，接不上底边
  const boxes = tableBoxesFromLines(g.hs, g.vs, VIEW);
  assert.equal(boxes.length, 1, '半截线不该另起一张表');
  assert.ok(!boxes[0].xs.includes(300) || boxes[0].xs.length <= 4);
});

await test('整页被框住（面积 > 60% 页）：不认，避免把正文当成一大格', () => {
  const g = grid(20, 20, 555, 800, 3, 3);
  assert.equal(tableBoxesFromLines(g.hs, g.vs, VIEW).length, 0);
});

/* ---------- 根号聚组 ---------- */

await test('根号 = 斜钩 + 顶横线：两段聚起来认得出', () => {
  const segs = [
    { x: 569.2, y: 690.3, w: 12.5, h: 1 },      // 顶横线（在最高处）
    { x: 569.2, y: 681.2, w: 12.5, h: 10.1 },   // 钩 + 斜线（实测 23 级月考卷）
  ];
  const out = groupRadicals(segs);
  assert.equal(out.length, 1);
  assert.ok(Math.abs(out[0].w - 12.5) < 0.1 && Math.abs(out[0].h - 10.1) < 0.1);
});

await test('单段 12.5×10.1 的整条折线也认（pdf.js 把根号画成一条 15 点折线）', () => {
  assert.equal(groupRadicals([{ x: 569.2, y: 681.2, w: 12.5, h: 10.1 }]).length, 1);
});

await test('方点 / 圆圈（宽高比接近 1）不当根号', () => {
  assert.equal(groupRadicals([{ x: 100, y: 700, w: 6, h: 6 }]).length, 0);
  assert.equal(groupRadicals([{ x: 100, y: 700, w: 5.5, h: 5.4 }]).length, 0);
});

await test('太宽 / 太高 / 太小的都不当根号（分数线、竖线、句点）', () => {
  assert.equal(groupRadicals([{ x: 100, y: 700, w: 80, h: 1 }]).length, 0, '分数线');
  assert.equal(groupRadicals([{ x: 100, y: 700, w: 1, h: 40 }]).length, 0, '竖线');
  assert.equal(groupRadicals([{ x: 100, y: 700, w: 3, h: 3 }]).length, 0, '句点');
});

await test('聚成组但没有顶横线的（两段斜线交叉）：不认', () => {
  const segs = [
    { x: 100, y: 700, w: 3.5, h: 10 },          // 左上到右下的斜线
    { x: 100, y: 700, w: 10, h: 3.5 },          // 另一条斜线
  ];
  assert.equal(groupRadicals(segs).length, 0);
});

/* ---------- 接线 ---------- */

// 表格纯函数已拆到 pdf-table.js，pdf.js 保留调用点与再导出；拼起来守护完整实现
const src = readFileSync('src/modules/parser/pdf.js', 'utf8')
  + '\n' + readFileSync('src/modules/parser/pdf-table.js', 'utf8');

await test('接线：表格走聚簇，不再全页去重凑一个大网格', () => {
  assert.match(src, /const tables = tableBoxesFromLines\(hs, vs, viewport\)/);
  assert.ok(!/const uy = \[\.\.\.new Set\(hs/.test(src.replace(/\/\/.*$/gm, '')),
    '全页去重的老写法应该已经删掉');
});

await test('接线：单元格文字按 viewport 坐标升序（写成降序会上下颠倒）', () => {
  assert.match(src, /Math\.abs\(a\.y - b\.y\) > T\.table\.rowSortTol \? a\.y - b\.y : a\.x - b\.x/);
});

await test('接线：用字块中心定列（用左边界会把跨格正文塞进小格）', () => {
  assert.match(src, /const cx = x \+ w \/ 2/);
  assert.match(src, /cx >= xs\[i\] && cx < xs\[i \+ 1\]/);
});

await test('接线：装满一段话的「表」直接判废（表格框把正文框住了）', () => {
  assert.match(src, /n > T\.table\.longCellMin && n > avg \* T\.table\.longCellRatio/);
});

await test('拆分后 pdf.js 仍再导出全部表格函数（老调用方路径不变）', () => {
  const pdf = readFileSync('src/modules/parser/pdf.js', 'utf8');
  for (const name of ['groupRadicals', 'clusterTableLines', 'tableBoxesFromLines', 'tableRows', 'tableSpans', 'mergeTableText', 'pickVectorFigures']) {
    assert.match(pdf, new RegExp(`export \\{[^}]*\\b${name}\\b[^}]*\\}`), `${name} 必须从 pdf.js 再导出`);
  }
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
