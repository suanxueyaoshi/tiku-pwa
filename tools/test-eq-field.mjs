// Word EQ 域 → LaTeX（src/modules/parser/eq-field.js）的回归测试。
// 用法：node tools/test-eq-field.mjs
//
// 背景：2023 山东春考数学解析版 docx 的公式是**老式 EQ 域**，不是 OLE、不是 OMML、
// 不是图形。它的内容在 `<w:instrText>` 里（`eq \f(\r(x),x-3)`），而上标下标不在代码里，
// 在 run 的 `<w:vertAlign>` 上。以前只读 `<w:t>`，结果整份卷公式全空——
// 老师看到的是「函数f (x)＝ 的定义域是」。这里把解析规则锁住。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  eqToLatex, isEqField, fieldCodeFromXml, replaceEqFields, SUP, SUP_END, SUB, SUB_END,
} from '../src/modules/parser/eq-field.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const sup = (s) => `${SUP}${s}${SUP_END}`;

/* ---------- 基本命令 ---------- */

await test('分式：\\f(分子,分母)', () => {
  assert.equal(eqToLatex('\\f(a,b)'), '\\frac{a}{b}');
  assert.equal(eqToLatex('\\f(x+1,x-1)'), '\\frac{x+1}{x-1}');
});

await test('根号：\\r(x) 平方根、\\r(n,x) n 次根', () => {
  assert.equal(eqToLatex('\\r(x)'), '\\sqrt{x}');
  assert.equal(eqToLatex('\\r(3,x)'), '\\sqrt[3]{x}');
});

await test('嵌套：分式里套根号（2023 卷第 2 题原样）', () => {
  assert.equal(eqToLatex('\\f(\\r(x),x-3)'), '\\frac{\\sqrt{x}}{x-3}');
});

await test('上下标：代码里的标记（来自 run 的 vertAlign）', () => {
  assert.equal(eqToLatex(`\\f(x${sup('2')},3)`), '\\frac{x^{2}}{3}');
  assert.equal(eqToLatex(`\\f(y${sup('2')},4)`), '\\frac{y^{2}}{4}');
});

await test('上下标：\\s\\up8(x) / \\s\\do8(x) 这种老写法也认', () => {
  assert.equal(eqToLatex('\\s\\up 8(2)'), '^{2}');
  assert.equal(eqToLatex('\\s\\do 8(n)'), '_{n}');
});

/* ---------- 括号与数组 ---------- */

await test('括号：只给左边时右边按左边推断（\\b\\lc\\{ → \\left\\{ … \\right\\}）', () => {
  assert.equal(eqToLatex('\\b\\lc\\{(x+1)'), '\\left\\{x+1\\right\\}');
  assert.equal(eqToLatex('\\b\\lc[(x+1)'), '\\left[x+1\\right]');
});

await test('括号：左右都指定', () => {
  assert.equal(eqToLatex('\\b\\lc\\(\\rc\\)(a)'), '\\left(a\\right)');
});

await test('方程组：\\a\\vs4\\al\\co1(x=1,y²=4x) → cases', () => {
  const code = `\\b\\lc\\{(\\a\\vs4\\al\\co1(x=1,y${sup('2')}=4x))`;
  assert.equal(eqToLatex(code), '\\left\\{\\begin{cases}x=1 \\\\ y^{2}=4x\\end{cases}\\right\\}');
});

await test('方程组：项尾的逗号要去掉（原卷写成 x≥1，）', () => {
  const code = '\\b\\lc\\{(\\a\\al\\col(2x＋y－4≥0，,x≥1，,y≥1，))';
  assert.equal(eqToLatex(code), '\\left\\{\\begin{cases}2x+y-4\\ge 0 \\\\ x\\ge 1 \\\\ y\\ge 1\\end{cases}\\right\\}');
});

await test('空数组：\\a(2,2) 是表格尺寸，不是内容（吐空，不吐空 cases）', () => {
  assert.equal(eqToLatex('\\a(2,2)').trim(), '');
  assert.equal(eqToLatex('\\a(3,6)').trim(), '');
});

/* ---------- 字符映射 ---------- */

await test('字符：全角运算符折成 LaTeX / ASCII', () => {
  assert.equal(eqToLatex('x－3'), 'x-3');
  assert.equal(eqToLatex('a≥0'), 'a\\ge 0');
  assert.equal(eqToLatex('a×b'), 'a\\times b');
  assert.equal(eqToLatex('θ'), '\\theta ');
});

await test('字符：LaTeX 特殊字符要转义（否则渲染会炸）', () => {
  assert.equal(eqToLatex('a_b'), 'a\\_b');
  assert.equal(eqToLatex('50%'), '50\\%');
});

await test('中文：公式里的中文照原样（频率/组距 这种）', () => {
  assert.equal(eqToLatex('\\f(频率,组距)'), '\\frac{频率}{组距}');
});

/* ---------- 认不出的命令不造错 ---------- */

await test('未知命令：参数摊开、不留反斜杠（宁可少结构，不吐假命令）', () => {
  const out = eqToLatex('\\zzz(a+b)');
  assert.equal(out, 'a+b');
  assert.ok(!out.includes('\\zzz'));
});

/* ---------- 域代码提取 ---------- */

const runXml = (instr, opts = {}) => {
  const vert = opts.vert ? `<w:vertAlign w:val="${opts.vert}"/>` : '';
  return `<w:r><w:rPr>${vert}</w:rPr><w:instrText xml:space="preserve">${instr}</w:instrText></w:r>`;
};

await test('域代码：上标信息在 run 的 vertAlign 上，不在文本里', () => {
  const inner = runXml('EQ \\F(x') + runXml('2', { vert: 'superscript' }) + runXml(',3)');
  const code = fieldCodeFromXml(inner);
  assert.ok(code.includes(SUP), '上标必须被标记出来，否则 x2 会当成两个字符');
  assert.equal(eqToLatex(code.replace(/^\s*eq\b/i, '')), '\\frac{x^{2}}{3}');
});

await test('域代码：下标同理', () => {
  const inner = runXml('a') + runXml('n', { vert: 'subscript' });
  const code = fieldCodeFromXml(inner);
  assert.ok(code.includes(SUB));
  assert.equal(eqToLatex(code), 'a_{n}');
});

await test('域代码：分子是 w:sym 的 π 不能被吞成空（第29题图的 (π)/(6)）', () => {
  const inner = runXml('eq \\f(')
    + '<w:r><w:rPr><w:rFonts w:ascii="Symbol"/></w:rPr><w:sym w:font="Symbol" w:char="F070"/></w:r>'
    + runXml(',6)');
  const code = fieldCodeFromXml(inner);
  assert.equal(eqToLatex(code.replace(/^\s*eq\b/i, '')), '\\frac{\\pi }{6}');
});

await test('域代码：separate 之后是结果缓存，不是代码，不能读进来', () => {
  const inner = runXml('eq \\f(a,b)')
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
    + runXml('乱码不该进来');
  assert.equal(fieldCodeFromXml(inner), 'eq \\f(a,b)');
});

/* ---------- 整段替换 ---------- */

const fld = (inner) => `<w:fldChar w:fldCharType="begin"/>${inner}<w:fldChar w:fldCharType="end"/>`;

await test('替换：eq 域变成 $$…$$', () => {
  const xml = `<w:p>${fld(runXml(' eq \\f(\\r(x),x-3)'))}</w:p>`;
  const out = replaceEqFields(xml);
  assert.match(out, /<w:t>\$\\frac\{\\sqrt\{x\}\}\{x-3\}\$<\/w:t>/);
});

await test('替换：非 eq 域原样留着（PAGE / REF / TOC 不能吞）', () => {
  const xml = `<w:p>${fld(runXml(' PAGE '))}</w:p>`;
  assert.equal(replaceEqFields(xml), xml);
});

await test('替换：解析为空的 eq 域留〔公式〕占位，绝不静默吞掉', () => {
  const xml = `<w:p>${fld(runXml(' eq \\qqq() '))}</w:p>`;
  assert.match(replaceEqFields(xml), /〔公式〕/);
});

await test('替换：\\a(2,2) 这种空表格不占位（原卷本来就没内容）', () => {
  const xml = `<w:p>${fld(runXml(' eq \\a(2,2) '))}</w:p>`;
  assert.doesNotMatch(replaceEqFields(xml), /〔公式〕/);
});

await test('isEqField：只认 eq，别把 PAGE/REF 当公式', () => {
  assert.equal(isEqField(' eq \\f(a,b)'), true);
  assert.equal(isEqField('EQ \\F(a,b)'), true);
  assert.equal(isEqField(' PAGE '), false);
  assert.equal(isEqField(' REF _Ref123 \\h '), false);
});

/* ---------- 接线 ---------- */

const parserSrc = readFileSync('src/modules/parser/index.js', 'utf8');

await test('接线：EQ 域在切段落之前替换（段落后只认 w:t，晚了就整段丢）', () => {
  const iEq = parserSrc.indexOf('replaceEqFields(withTables');
  const iSplit = parserSrc.indexOf('const paragraphs = withTables.split');
  assert.ok(iEq > 0 && iSplit > 0 && iEq < iSplit, 'replaceEqFields 必须在 split 之前');
});

await test('接线：w:sym 用 symbol-font 翻回真字符（x∈R 的 ∈ 就是这么来的）', () => {
  assert.match(parserSrc, /<w:sym\[\^>\]\*\?w:char="\(\[\^"\]\+\)"/);
  assert.match(parserSrc, /decodeSymbolChars\(String\.fromCharCode\(code\)\)/);
});

await test('接线：EQ 域算进公式总数（质量报告才对得上）', () => {
  assert.match(parserSrc, /formulaCount: formulaCount \+ formulaDecoded \+ eqFields/);
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
