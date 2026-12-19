// PDF 录入 · Symbol 字体符号还原（src/modules/parser/symbol-font.js）
// 用法：node tools/test-pdf-symbol.mjs
//
// 背景：WPS/MathType 导出的 PDF，∈ ⊆ ∅ ≤ ≥ 是 Symbol 字体的私用区码位（U+F0xx）。
// 以前 parser/pdf.js 的 clean() 一刀把私用区删了，符号消失且看不出来：
//   a<0, b>0 → a0, b0 ；A. N⊆Z → A.NZ ；√2∈Q → 2Q
// 这里测三件事：
//   ① 码位翻得对（对照 2024 山东春考卷真实出现的码位）；
//   ② 认不出的私用区仍然保留给调用方清掉（老行为不回退）；
//   ③ 接线顺序：decode 必须在「删私用区」之前，反了就白做。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decodeSymbolChars, hasSymbolPua, symbolTableSize, foldMathAlnum, isMathAlnum,
} from '../src/modules/parser/symbol-font.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\nPDF Symbol 符号还原\n');

/* ---------- ① 真实码位 ---------- */

await test('真卷里出现的四个关系符：⊆ ∈ ∅ ∉', () => {
  assert.equal(decodeSymbolChars('\uF0CD'), '⊆');
  assert.equal(decodeSymbolChars('\uF0CE'), '∈');
  assert.equal(decodeSymbolChars('\uF0C6'), '∅');
  assert.equal(decodeSymbolChars('\uF0CF'), '∉');
});

await test('不等号与集合包含：< > ≤ ≥ ⊂ ⊃ ⊇ ⊄', () => {
  assert.equal(decodeSymbolChars('\uF03C'), '<');   // Symbol 0x3C
  assert.equal(decodeSymbolChars('\uF03E'), '>');   // Symbol 0x3E
  assert.equal(decodeSymbolChars('\uF0A3'), '≤');
  assert.equal(decodeSymbolChars('\uF0B3'), '≥');
  assert.equal(decodeSymbolChars('\uF0CC'), '⊂');
  assert.equal(decodeSymbolChars('\uF0C9'), '⊃');
  assert.equal(decodeSymbolChars('\uF0CA'), '⊇');
  assert.equal(decodeSymbolChars('\uF0CB'), '⊄');
});

await test('运算与几何符号：√ ± × ÷ ∠ ⊥ ⇒', () => {
  assert.equal(decodeSymbolChars('\uF0D6'), '√');
  assert.equal(decodeSymbolChars('\uF0B1'), '±');
  assert.equal(decodeSymbolChars('\uF0B4'), '×');
  assert.equal(decodeSymbolChars('\uF0B8'), '÷');
  assert.equal(decodeSymbolChars('\uF0D0'), '∠');
  assert.equal(decodeSymbolChars('\uF05E'), '⊥');
  assert.equal(decodeSymbolChars('\uF0DE'), '⇒');
});

await test('希腊字母：α β θ π ω', () => {
  assert.equal(decodeSymbolChars('\uF061'), 'α');
  assert.equal(decodeSymbolChars('\uF062'), 'β');
  assert.equal(decodeSymbolChars('\uF071'), 'θ');
  assert.equal(decodeSymbolChars('\uF070'), 'π');
  assert.equal(decodeSymbolChars('\uF077'), 'ω');
});

/* ---------- ② 混排与兜底 ---------- */

await test('混排：只翻 Symbol 部分，汉字和数字不动', () => {
  assert.equal(decodeSymbolChars('A.N\uF0CDZ'), 'A.N⊆Z');
  assert.equal(decodeSymbolChars('已知a\uF03C0,b\uF03E0'), '已知a<0,b>0');
  assert.equal(decodeSymbolChars('所以\uF0C6没有任何元素'), '所以∅没有任何元素');
});

await test('同一串里既有 Symbol 又有垃圾私用区：垃圾留着给调用方清', () => {
  const out = decodeSymbolChars('\uF0CD\uE123\uF0F9');
  assert.equal(out[0], '⊆');
  assert.equal(out.includes('\uE123'), true, 'E123 不是 Symbol 码位，不该被改写');
  assert.equal(out.includes('\uF0F9'), true, '表里没有的 F0F9 应原样保留');
});

await test('没有私用区时原样返回（不改变任何普通文本）', () => {
  const s = '圆 (x−2)²+(y+3)²=4 的圆心坐标是（ ）';
  assert.equal(decodeSymbolChars(s), s);
  assert.equal(decodeSymbolChars(''), '');
  assert.equal(decodeSymbolChars(null), '');
});

await test('hasSymbolPua：认得出、也认得出没有', () => {
  assert.equal(hasSymbolPua('N\uF0CDZ'), true);
  assert.equal(hasSymbolPua('普通题干'), false);
  assert.equal(hasSymbolPua(''), false);
});

await test('码表没被删残（≥160 个码位；括号拼块 E6–F0 故意不收）', () => {
  assert.ok(symbolTableSize() >= 160, `只有 ${symbolTableSize()} 条`);
});

/* ---------- ③ 接线 ---------- */

const pdfSrc = readFileSync('src/modules/parser/pdf.js', 'utf8');

await test('接线：clean() 里先 decodeSymbolChars 再删私用区（顺序反了等于没修）', () => {
  const m = /const clean = \(s\) => ([\s\S]{0,400}?)\.trim\(\);/.exec(pdfSrc);
  assert.ok(m, '没找到 clean()');
  const body = m[1];
  const decodeAt = body.indexOf('decodeSymbolChars');
  const stripAt = body.indexOf('[\\uE000-\\uF8FF]');
  assert.ok(decodeAt >= 0, 'clean() 没有调 decodeSymbolChars');
  assert.ok(stripAt >= 0, 'clean() 的私用区清理被删了？那会把别家的脏码位带进题干');
  assert.ok(decodeAt < stripAt, 'decode 必须在删私用区之前');
});

await test('接线：pdf.js 真的 import 了 symbol-font（不是只写注释）', () => {
  assert.match(pdfSrc, /import \{ decodeSymbolChars, foldMathAlnum \} from '\.\/symbol-font\.js';/);
});

await test('数学字母 𝐀(U+1D400) 折回 ASCII，而不是被 clean 当噪声删掉', () => {
  assert.equal(foldMathAlnum('\u{1D400}\u{1D401}'), 'AB');
  assert.equal(foldMathAlnum('\u{1D41A}\u{1D41B}'), 'ab');
  assert.equal(foldMathAlnum('\u{1D7CF}\u{1D7D0}'), '12');       // 粗体 1 2
  assert.equal(foldMathAlnum('\u2102\u211D\u2124'), 'CRZ');      // ℂ ℝ ℤ 落在字母表外
  assert.equal(foldMathAlnum('普通中文'), '普通中文', '不改无关文字');
  assert.equal(foldMathAlnum('\u{1D000}'), '\u{1D000}', '拜占庭音乐符号不是字母，原样退回');
  assert.ok(isMathAlnum(0x1d400) && !isMathAlnum(0x1d000));
});

await test('接线：clean 在删补充平面之前先折数学字母（顺序反了字母就没了）', () => {
  const foldAt = pdfSrc.indexOf('foldMathAlnum(decodeSymbolChars(');
  const stripAt = pdfSrc.indexOf('[\\u{10000}-\\u{10FFFF}]');
  assert.ok(foldAt >= 0, 'clean() 没有折数学字母');
  assert.ok(stripAt >= 0, '补充平面兜底删除被删了？');
  assert.ok(foldAt < stripAt, '必须先 fold 再删：反了 𝐀 会被当噪声删掉');
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
