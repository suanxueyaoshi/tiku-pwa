// PDF 行内公式重组（分式 / 上标 / 下标）的回归测试。
// 背景：PDF 文字层把公式拆成一个个字块，分式是「上面一小块 + 线 + 下面一小块」，
// 上标是抬起来的小字。以前只认纯数字上标、不认下标，且「整行只要有分母就不出上标」，
// 一行里既有分式又有幂时幂会被整行吃掉。这里把判据锁住。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  dominantHeight, dominantBaseline, joinInline, findFractions, findFractionsByPairing,
} from '../src/modules/parser/pdf-math.js';
import { pickVectorFigures } from '../src/modules/parser/pdf.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

/** 造字块：x 起点、宽、基线 y、字高、文字 */
const tk = (x, w, y, h, str) => ({ x, w, y, h, str });

/* ---------- 主字号 ---------- */

await test('主字号：括号比正文大 3pt 时不被带偏', () => {
  // 实测自 2024 山东卷：14pt 括号 + 10.8pt 数字，一对括号只有 2 个字，挡在门槛外
  const items = [
    tk(297.6, 9.6, 159.8, 10.5, 'C.'),
    tk(314.0, 3.5, 160.2, 14.0, '('),
    tk(318.3, 7.7, 161.0, 10.8, '2,'),
    tk(327.1, 5.9, 161.0, 10.8, '−'),
    tk(332.7, 5.4, 161.0, 10.8, '3'),
    tk(338.1, 3.5, 160.2, 14.0, ')'),
  ];
  assert.equal(dominantHeight(items), 10.8);
});

await test('主字号：选项行的分式小字再多也压不过正文', () => {
  // 实测自 23 级月考第 7 题选项行：8 个小字（分子分母）vs 4 个「A.」，
  // 按字数加权会选 7.0，结果整行分式一个都配不出来（A.−6365B.6365）
  const items = [
    tk(93.8, 12, 222.6, 10.5, 'A.'), tk(102.6, 6, 222.8, 10.0, '−'),
    tk(112.6, 8, 228.6, 7.0, '63'), tk(112.6, 8, 217.7, 7.0, '65'),
    tk(152.4, 12, 222.6, 10.5, 'B.'),
    tk(160.8, 8, 228.6, 7.0, '63'), tk(160.8, 8, 217.7, 7.0, '65'),
  ];
  assert.equal(dominantHeight(items), 10.5);
});

await test('主字号：全是碎片也返回一个数（不返回 0）', () => {
  const items = [tk(0, 5, 100, 7.5, '1'), tk(6, 5, 102, 7.0, '2')];
  assert.ok(dominantHeight(items) > 0);
});

await test('基线：只认主字号那批字，不被上标拉低', () => {
  const items = [
    tk(60, 8, 700, 10.4, 'x'), tk(68, 8, 700, 10.4, 'y'),
    tk(76, 8, 700, 10.4, 'z'), tk(84, 4, 703.4, 6.9, '2'),
  ];
  assert.equal(dominantBaseline(items, 10.4), 700);
});

/* ---------- 上标 ---------- */

await test('上标：数字照旧（sin^{4}）', () => {
  const items = [
    tk(60, 12, 700, 10.4, 'sin'), tk(74, 4, 703.4, 6.9, '4'),
    tk(80, 8, 700, 10.4, 'α'), tk(90, 10, 700, 10.4, 'cos'),
  ];
  assert.equal(joinInline(items), 'sin^{4}αcos');
});

await test('上标：字母也认（x^{n}，以前只认纯数字）', () => {
  const items = [
    tk(60, 8, 700, 10.4, 'x'), tk(70, 5, 703.6, 7.0, 'n'),
    tk(78, 6, 700, 10.4, '+'), tk(86, 8, 700, 10.4, 'y'),
  ];
  assert.equal(joinInline(items), 'x^{n}+y');
});

await test('上标：连续两个小字合成一个花括号（x^{2n}）', () => {
  const items = [
    tk(60, 8, 700, 10.4, 'x'), tk(70, 4, 703.6, 7.0, '2'), tk(74, 5, 703.6, 7.0, 'n'),
  ];
  assert.equal(joinInline(items), 'x^{2n}');
});

await test('上标：抬升不够的不算（1.2pt 抖动是排版噪声）', () => {
  const items = [
    tk(60, 8, 700, 10.4, 'a'), tk(70, 8, 701.0, 10.0, 'b'), tk(80, 8, 700, 10.4, 'c'),
  ];
  assert.equal(joinInline(items), 'abc');
});

/* ---------- 下标 ---------- */

await test('下标：紧跟前字的小字（a_{n}）', () => {
  const items = [
    tk(60, 8, 700, 10.4, 'a'), tk(69, 5, 697.0, 7.0, 'n'),
    tk(78, 8, 700, 10.4, '='), tk(88, 8, 700, 10.4, '1'),
  ];
  assert.equal(joinInline(items), 'a_{n}=1');
});

await test('下标：离得远的不当下标（防把下一列的字吞进来）', () => {
  const items = [
    tk(60, 8, 700, 10.4, 'a'),
    tk(140, 5, 697.0, 7.0, 'n'),          // 隔了 70pt，不是下标
  ];
  assert.equal(joinInline(items), 'an');
});

await test('下标：中文小字不当下标（宁平铺，别包进花括号）', () => {
  const items = [
    tk(60, 8, 700, 10.4, 'S'), tk(69, 14, 697.0, 7.0, '注：'),
  ];
  assert.equal(joinInline(items), 'S注：');
});

/* ---------- 分式：上下配对 ---------- */

await test('分式：3 在上 5 在下（没有分数线）', () => {
  const items = [
    tk(60, 12, 700, 10.4, 'sin'), tk(72, 4, 706, 7.0, '3'), tk(72, 4, 694, 7.0, '5'),
  ];
  assert.equal(joinInline(items), 'sin\\frac{3}{5}');
});

await test('分式：分子里的字不被再判一次上标（\\frac{3}{5} 不写成 \\frac{^{3}}{5}）', () => {
  // 分子整体比整行基线高 6pt；用整行 baseY 去量，分子里每个字都会被判成上标
  const items = [
    tk(60, 20, 700, 10.4, '已知'), tk(84, 4, 706, 7.0, '3'), tk(84, 4, 694, 7.0, '5'),
    tk(92, 8, 700, 10.4, '='),
  ];
  const out = joinInline(items);
  assert.match(out, /\\frac\{3\}\{5\}/);
  assert.ok(!out.includes('\\frac{^{'), out);
});

await test('分式：分子里真有上标时照样还原', () => {
  const items = [
    tk(60, 20, 700, 10.4, '已知'), tk(84, 6, 706, 7.0, 'x'), tk(91, 4, 709, 5.2, '2'),
    tk(84, 6, 694, 7.0, '2'), tk(94, 8, 700, 10.4, '='),
  ];
  assert.match(joinInline(items), /\\frac\{x\^\{2\}\}\{2\}/);
});

/* ---------- 分式：矢量分数线 ---------- */

await test('分式：靠矢量线配，分子分母 x 不重叠也能配', () => {
  // 上下配对要求 x 有交叠（overlap ≥ -4）；\frac{a+b}{c} 里分母偏右、gap 32pt，只有线能救
  const items = [
    tk(60, 20, 700, 10.4, '已知'), tk(100, 26, 709, 7.0, 'a+b'),
    tk(132, 5, 694, 7.0, 'c'), tk(146, 8, 700, 10.4, '='),
  ];
  const hLines = [{ x: 100, y: 703, w: 40, h: 1 }];
  assert.match(joinInline(items, { hLines }), /\\frac\{a\+b\}\{c\}/);
  // 同一批数据不给线时配不出来（说明确实是线起的作用）
  assert.ok(!joinInline(items).includes('\\frac'));
});

await test('分式：填空横线（远长于上方文字）不被当分数线', () => {
  const items = [
    tk(60, 20, 700, 10.4, '答案'), tk(100, 20, 706, 7.0, '对'),
    tk(100, 6, 694, 7.0, '错'),
  ];
  const hLines = [{ x: 100, y: 700, w: 200, h: 1 }];
  assert.ok(!joinInline(items, { hLines }).includes('\\frac'));
});

await test('分式：线离基线太远（下划线/页眉装饰线）不参与', () => {
  const items = [
    tk(60, 20, 700, 10.4, '已知'), tk(100, 10, 690, 7.0, 'a'), tk(100, 10, 683, 7.0, 'b'),
  ];
  const hLines = [{ x: 100, y: 686, w: 20, h: 1 }];   // dy = -14，超出下界
  assert.ok(!joinInline(items, { hLines }).includes('\\frac'));
});

/* ---------- 分式 + 上标同行 ---------- */

await test('一行里既有分式又有上标：上标不再被整行吃掉', () => {
  // 旧逻辑 hasLower 为真就整行不出上标（!hasLower），x^{2} 直接变 x2
  const items = [
    tk(60, 8, 700, 10.4, 'x'), tk(70, 4, 703.6, 7.0, '2'), tk(78, 8, 700, 10.4, '+'),
    tk(90, 20, 700, 10.4, '已知'), tk(112, 4, 706, 7.0, '3'), tk(112, 4, 694, 7.0, '5'),
  ];
  const out = joinInline(items);
  assert.match(out, /x\^\{2\}/);
  assert.match(out, /\\frac\{3\}\{5\}/);
});

/* ---------- 矢量图当选项 ---------- */

await test('矢量图：四图题的四个小图都收，太扁/太小的不收', () => {
  const vectors = [
    { x: 100, y: 500, w: 90, h: 70 },      // 选项图
    { x: 200, y: 500, w: 90, h: 70 },      // 选项图
    { x: 100, y: 400, w: 300, h: 2 },      // 横线
    { x: 100, y: 380, w: 10, h: 60 },      // 竖线
    { x: 150, y: 300, w: 12, h: 10 },      // 小符号
  ];
  const out = pickVectorFigures(vectors, []);
  assert.equal(out.length, 2);
});

await test('矢量图：压在位图上的不收（同一张图重复抓一遍）', () => {
  const vectors = [{ x: 100, y: 500, w: 90, h: 70 }, { x: 300, y: 500, w: 90, h: 70 }];
  const images = [{ x: 100, y: 500, w: 90, h: 70 }];
  const out = pickVectorFigures(vectors, images);
  assert.equal(out.length, 1);
  assert.equal(out[0].x, 300);
});

/* ---------- 根号 ---------- */

// 根号在 PDF 里不是字符，是 13×10 的矢量笔画（实测自 23 级月考卷：
// 「36」和「3」之间 gap 6.9pt，正好夹着它；文字层里一个 √ 都读不到）。
const rad = (x, y = 699, w = 13, h = 10) => ({ x, y, w, h });

await test('根号：36√3 —— 矢量笔画插回两个数字之间', () => {
  const items = [tk(60, 12, 700, 10.5, '36'), tk(79, 5, 700, 10.5, '3')];
  const out = joinInline(items, { radicals: [rad(72)] });
  assert.equal(out, '36\\sqrt{3}');
});

await test('根号：√(a+b) —— 被开方数被拆成 5 块，括号配对全吞', () => {
  const items = [
    tk(60, 7, 700, 10.5, '('), tk(67, 6, 700, 10.5, 'a'), tk(73, 6, 700, 10.5, '+'),
    tk(79, 6, 700, 10.5, 'b'), tk(85, 7, 700, 10.5, ')'),
  ];
  const out = joinInline(items, { radicals: [rad(50)] });
  assert.match(out, /^\\sqrt\{\(a\+b\)\}/);
});

await test('根号：只吞一个数字块 —— √3/3 的分母不被当成被开方数', () => {
  const items = [tk(60, 5, 700, 10.5, '3'), tk(70, 5, 700, 10.5, '/'), tk(78, 5, 700, 10.5, '3')];
  const out = joinInline(items, { radicals: [rad(52)] });
  assert.equal(out, '\\sqrt{3}/3');
});

await test('根号：横线没盖到右边字块就不认（选项小圆点、装饰线挡在外面）', () => {
  const items = [tk(60, 12, 700, 10.5, '36'), tk(120, 5, 700, 10.5, '3')];
  const out = joinInline(items, { radicals: [rad(72)] });   // 根号右端 85，离 120 太远
  assert.equal(out, '363', '不确定就别插 \\sqrt，宁可留原样');
});

await test('根号：尺寸不对的不认（分数线、图形、页眉装饰）', () => {
  const items = [tk(60, 12, 700, 10.5, '36'), tk(79, 5, 700, 10.5, '3')];
  assert.equal(joinInline(items, { radicals: [{ x: 72, y: 699, w: 60, h: 10 }] }), '363', '太宽=横线');
  assert.equal(joinInline(items, { radicals: [{ x: 72, y: 699, w: 13, h: 60 }] }), '363', '太高=竖线');
});

await test('根号：垂直位置不对的不认（表格线、下划线在别的基线上）', () => {
  const items = [tk(60, 12, 700, 10.5, '36'), tk(79, 5, 700, 10.5, '3')];
  assert.equal(joinInline(items, { radicals: [rad(72, 600)] }), '363');
});

await test('根号：分子里的根号照样认（\\frac{\\sqrt{3}}{2}）', () => {
  // 分子段整体抬高 6pt，根号也跟着抬——段内基线要自己算。
  // 行里要有一个主字号字块（`=`），否则整行都是 7pt 小字，基线会落到分子上。
  const items = [
    tk(80, 7, 700, 10.5, '='),
    tk(100, 5, 707, 7.0, '3'), tk(110, 5, 694, 7.0, '2'),
  ];
  const hLines = [{ x: 98, y: 700, w: 20, h: 1 }];
  const out = joinInline(items, { hLines, radicals: [rad(90, 705, 13, 8)] });
  assert.match(out, /\\frac\{\\sqrt\{3\}\}\{2\}/);
});

/* ---------- 接线 ---------- */

const pdfSrc = readFileSync('src/modules/parser/pdf.js', 'utf8');

await test('接线：根号候选用 PDF 用户空间（和文字层同一个坐标系）', () => {
  assert.match(pdfSrc, /if \(pb\.w >= 2 && pb\.w <= 30 && pb\.h >= 0\.5 && pb\.h <= 24\) segs\.push\(pb\)/);
  assert.match(pdfSrc, /const radicals = groupRadicals\(segs\)/);
  assert.match(pdfSrc, /const pageRadicals = found\.radicals \?\? \[\]/);
});
await test('接线：pdf.js 把字块和分式横线交给 pdf-math.拼行', () => {
  assert.match(pdfSrc, /import \{ dominantHeight, dominantBaseline, joinInline \} from '\.\/pdf-math\.js'/);
  assert.match(pdfSrc, /joinInline\(items, \{ hLines: mathLines, radicals: pageRadicals, formMode \}\)/);
});

await test('接线：横线用 PDF 用户空间（和文字层同一个坐标系），不是 viewport 坐标', () => {
  assert.match(pdfSrc, /mathLines\.push\(\{ x: pb\.x, y: pb\.y \+ pb\.h \/ 2, w: pb\.w, h: pb\.h \}\)/);
});

await test('接线：版面元素在拼行前取好（拼行要用分式横线）', () => {
  const iBox = pdfSrc.indexOf('const mathLines = found.mathLines');
  const iRows = pdfSrc.indexOf('emitRows(rowsOf(0), 0)');
  assert.ok(iBox > 0 && iRows > 0 && iBox < iRows, 'pageBoxes 应该在 emitRows 之前调用');
});

await test('接线：矢量图不再只在「整页没位图」时才用', () => {
  assert.match(pdfSrc, /pickVectorFigures\(found\.vectors, \[\.\.\.found\.images, \.\.\.found\.tables\]\)/);
  assert.ok(!pdfSrc.includes('if (!boxes.length && !found.tables.length && vectors)'), '别退回旧写法');
});

await test('接线：旧的 !hasLower 一刀切已经删掉', () => {
  assert.ok(!/const hasLower/.test(pdfSrc), 'hasLower 会让「分式 + 上标」同行的上标整行丢失');
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
