// PDF 分栏判定（通栏 / 左右双栏）的回归测试。
// 背景：山东春考这类卷子是通栏排版（选项 A、B 在左半、C、D 在右半），
// 若按 midX 硬切左右栏，整页会变成「左半页读到底再读右半页」，
// 解析文字被塞进选项里，选项凑不齐 4 个。这里锁住判据，别退回硬切。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { columnStats, judge, decideLayout } from '../src/modules/parser/pdf-layout.js';
import { dominantHeight, dominantBaseline } from '../src/modules/parser/pdf.js';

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

const W = 595;                       // A4 宽（pt）
const mid = W / 2;
/** 造一个字块：x 起点、宽、y 基线、文字 */
const it = (x, w, y, str) => ({ x, w, y, str });

/* ---------- 单页判定 ---------- */

await test('通栏页：正文横跨中缝 → single', () => {
  const items = [
    it(60, 480, 700, '一、选择题：本大题共 20 个小题，每小题 3 分，共 60 分。在每小题列出的四个选项中，只有一项符合题目要求'),
    it(60, 470, 674, '1. 下列关系式正确的是（  ）'),
    it(60, 60, 648, 'A.N⊆Z'),
    it(160, 60, 648, 'B.√2∈Q'),
    it(300, 70, 648, 'C.{0}=∅'),
    it(400, 70, 648, 'D.0∉N'),
    it(60, 480, 622, '【答案】A'),
    it(60, 470, 596, '【详解】对 A：N 为自然数集，Z 为整数集，所以 N⊆Z，故 A 正确；'),
  ];
  const s = columnStats(items, W);
  assert.equal(s.layout, 'single');
  assert.ok(s.crossRatio > 0.5, `crossRatio=${s.crossRatio}`);
});

await test('通栏页：公式行字少、压缝字数不高，但压缝基线多 → 仍然 single', () => {
  // 2024 山东卷第 10 页就是这样：公式散成很多小块，按字数算只有 15% 压缝，
  // 但大半基线都有字压在中缝上，靠 crossRatio 会漏判，必须靠 lineRatio。
  const items = [];
  for (let i = 0; i < 10; i++) {
    const y = 700 - i * 24;
    items.push(it(60, 200, y, '所以 cos∠SCO 相等，于是'));
    items.push(it(258, 40, y, 'CO/SC'));
    items.push(it(mid - 4, 20, y, '='));       // 压在中缝上的等号
    items.push(it(320, 120, y, '√3/3，故③错误；'));
  }
  const s = columnStats(items, W);
  assert.ok(s.crossRatio < 0.3, `crossRatio=${s.crossRatio}`);
  assert.ok(s.lineRatio >= 0.5, `lineRatio=${s.lineRatio}`);
  assert.equal(s.layout, 'single');
});

await test('双栏页：左右各一栏、中缝干净 → two', () => {
  const items = [];
  for (let i = 0; i < 12; i++) {
    const y = 760 - i * 26;
    items.push(it(60, 210, y, `LEFT${i} 左栏第 ${i} 行正文`));
    items.push(it(325, 210, y, `RIGHT${i} 右栏第 ${i} 行正文`));
  }
  const s = columnStats(items, W);
  assert.equal(s.layout, 'two');
  assert.equal(s.crossRatio, 0);
  assert.ok(s.balance > 0.9, `balance=${s.balance}`);
});

await test('双栏页：左右共用同一基线也不算通栏（不能先合并成一行再判）', () => {
  // 这是这类判定的经典坑：合并同基线后整行「看起来横跨整页」。
  const items = [];
  for (let i = 0; i < 8; i++) {
    const y = 700 - i * 24;
    items.push(it(60, 200, y, 'left column line same baseline'));
    items.push(it(330, 200, y, 'right column line same baseline'));
  }
  assert.equal(columnStats(items, W).layout, 'two');
});

await test('空白、纯空格不算字数（别把空格当证据）', () => {
  const s = columnStats([it(60, 300, 700, '   '), it(mid - 2, 4, 650, '')], W);
  assert.equal(s.total, 0);
  assert.equal(s.layout, 'unknown');
});

await test('字数太少的页判 unknown（交给整卷多数）', () => {
  const s = columnStats([it(60, 40, 700, 'A.2'), it(330, 40, 700, 'B.1')], W);
  assert.equal(s.layout, 'unknown');
});

await test('judge：左右极度不平衡（几乎全在左边）→ single', () => {
  assert.equal(judge({ total: 500, crossRatio: 0, lineRatio: 0.1, balance: 0.05 }), 'single');
});

await test('judge：证据都指向双栏才判 two', () => {
  assert.equal(judge({ total: 500, crossRatio: 0.02, lineRatio: 0.05, balance: 0.95 }), 'two');
});

/* ---------- 整卷判定 ---------- */

await test('整卷多数通栏 → 全卷通栏（图选项页不许单独按双栏读）', () => {
  // 通栏卷里「A、B 一行，C、D 一行」的图选项页，单看它就像双栏。
  const out = decideLayout(['single', 'single', 'two', 'single', 'unknown']);
  assert.deepEqual(out, ['single', 'single', 'single', 'single', 'single']);
});

await test('整卷多数双栏 → 保持各页自己的判断，unknown 按双栏', () => {
  const out = decideLayout(['two', 'two', 'single', 'unknown']);
  assert.deepEqual(out, ['two', 'two', 'single', 'two']);
});

await test('整卷没有证据页 → 按双栏（保持改造前的行为，不擅自改读法）', () => {
  assert.deepEqual(decideLayout(['unknown', 'unknown']), ['two', 'two']);
  assert.deepEqual(decideLayout([]), []);
});

/* ---------- 行内主字号：别把括号当正文，否则正常数字被写成上标 ---------- */

await test('主字号按字数取众数，不被更大的括号带偏', () => {
  // 实测自 2024 山东卷：选项行是 14pt 括号 + 10.8pt 数字，
  // 旧代码拿最高的字块（括号）当基准，(2,−3) 会被写成 (2,−^{3})。
  const items = [
    it(297.6, 9.6, 159.8, 'C.'),          // h 在下面给
    it(314.0, 3.5, 160.2, '('),
    it(318.3, 7.7, 161.0, '2,'),
    it(327.1, 5.9, 161.0, '−'),
    it(332.7, 5.4, 161.0, '3'),
    it(338.1, 3.5, 160.2, ')'),
  ];
  const h = [10.5, 14.0, 10.8, 10.8, 10.8, 14.0];
  items.forEach((x, i) => { x.h = h[i]; });
  assert.equal(dominantHeight(items), 10.8);
  const baseY = dominantBaseline(items, 10.8);
  // 数字只比基线高 0.8pt：远不够算上标（阈值 = max(1.2, 10.8*0.18) ≈ 1.94）
  assert.ok(Math.abs(baseY - 161.0) < 0.01, `baseY=${baseY}`);
  assert.ok(161.0 - baseY < Math.max(1.2, 10.8 * 0.18));
});

await test('真上标（6.9pt、抬起 3pt）仍然认得出', () => {
  const items = [
    it(60, 8, 700.0, 'x'),
    it(68, 6, 700.0, '−'),
    it(74, 8, 700.0, '2'),
    it(82, 4, 703.4, '2'),               // 上标 2：字号小、抬起来了
  ];
  const h = [10.4, 10.4, 10.4, 6.9];
  items.forEach((x, i) => { x.h = h[i]; });
  const baseH = dominantHeight(items);
  const baseY = dominantBaseline(items, baseH);
  assert.equal(baseH, 10.4);
  assert.ok(703.4 > baseY + Math.max(1.2, baseH * 0.18));
  assert.ok(6.9 < baseH * 0.8);
});

/* ---------- 接线：pdf.js 真按判定结果读 ---------- */

const pdfSrc = readFileSync('src/modules/parser/pdf.js', 'utf8');

await test('接线：pdf.js 用 columnStats / decideLayout 判版面', () => {
  assert.match(pdfSrc, /import \{ columnStats, decideLayout \} from '\.\/pdf-layout\.js'/);
  assert.match(pdfSrc, /columnStats\(items, viewport\.width\)\.layout/);
  assert.match(pdfSrc, /layoutOf\.push\(\.\.\.decideLayout\(guesses\)\)/);
});

await test('接线：判成通栏时整页字块归到一栏（col = -1），不再按 midX 切', () => {
  assert.match(pdfSrc, /const singleColumn = !forms && layoutOf\[p - 1\] === 'single'/);
  assert.match(pdfSrc, /if \(singleColumn\) for \(const c of cells\) c\.col = -1;/);
});

await test('接线：第一遍取过的文字层要复用，不许为了判版面把文字层取两遍', () => {
  assert.match(pdfSrc, /cached\[p\] = \{ content, viewport \}/);
  assert.match(pdfSrc, /cachedPage \? cachedPage\.content : await page\.getTextContent\(\)/);
});

await test('接线：页边页码不必「重复 ≥3 页」也能清（页码每页都不一样）', () => {
  assert.match(pdfSrc, /if \(edge && isPageNoise\(ln\.text\)\) continue;/);
  assert.match(pdfSrc, /if \(edge && hit && hit\.size >= 3 && isRunningHead\(ln\.text\)\) continue;/);
});

await test('接线：学科网那类 #{QQ…}# 防伪水印整行丢', () => {
  assert.match(pdfSrc, /const isWatermark = \(text\) =>/);
  assert.match(pdfSrc, /if \(isWatermark\(ln\.text\)\) continue;/);
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
