// ⑧ 公式全量渲染校验 的单测：构造文本，断言分类正确
// 用法：node tools/test-check-latex.mjs
import assert from 'node:assert/strict';
import { checkText, classifySegment, extractSegments, runCheckLatex } from './check-latex.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
const hasErr = (r, kw) => r.errors.some((e) => e.reason.includes(kw));
const hasWarn = (r, kw) => r.warnings.some((w) => w.reason.includes(kw));

console.log('\n公式全量渲染校验 · 单测\n');

test('合法公式：判为 ok，无错误无警告', () => {
  const r = checkText('已知 $x^2 + y^2 = 1$，求 $z$。', '合法.txt');
  assert.equal(r.checked, 2);
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 0);
  assert.equal(classifySegment('x^2 + y^2 = 1').kind, 'ok');
  assert.equal(classifySegment('\\frac{1}{2}').kind, 'ok');
});

test('奇数 / 落单的 $：记为错误（定界符没配对）', () => {
  const r = checkText('计算 $x^2 + 1 的值', '奇数.txt');
  assert.equal(r.errors.length, 1);
  assert.ok(hasErr(r, '没配对'), '应报「定界符没配对」');
  assert.equal(r.warnings.length, 0);
});

test('\\begin{cases} 缺 \\end：记为错误', () => {
  const r = checkText('$\\begin{cases} x^2 & x \\ge 0 \\\\ -x & x < 0 $', 'cases.txt');
  assert.ok(r.errors.length >= 1);
  assert.ok(hasErr(r, '\\begin'), '应报缺 \\end 的错误');
  assert.equal(r.warnings.length, 0);
});

test('花括号不配平：记为错误', () => {
  assert.equal(classifySegment('\\frac{1}{2').kind, 'error');   // 缺 }
  assert.equal(classifySegment('x^{2))').kind, 'error');         // 右括号多了
});

test('英文填空伪公式 $Excuse me. ______$：记为警告而非错误', () => {
  const r = checkText('题目：$Excuse me. ______$ 请作答', '伪公式.txt');
  assert.equal(r.errors.length, 0, '伪公式不能被判成错误');
  assert.ok(r.warnings.length >= 1);
  assert.ok(hasWarn(r, '填空') || hasWarn(r, '英文'));
});

test('被误包成公式的自然语言英文句子：记为警告', () => {
  const r = checkText('$Please choose the correct answer below$', '英文句.txt');
  assert.equal(r.errors.length, 0);
  assert.ok(r.warnings.length >= 1);
  assert.ok(hasWarn(r, '英文句子'));
});

test('干净的英文正文：无公式片段，无错误无警告', () => {
  const r = checkText('Read the passage and choose the best answer. Write your answer clearly.', '正文.txt');
  assert.equal(r.checked, 0);
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 0);
});

test('货币 $28. 是字面美元符，不误报「定界符没配对」', () => {
  const r = checkText('选项：\nA. $28.\nB. $40.\n', '货币.txt');
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 0);
});

test('extractSegments 能区分 $$...$$ 与 $...$ 并给出行号', () => {
  const { segments } = extractSegments('行内 $a+b$\n行间 $$c^2$$');
  assert.equal(segments.length, 2);
  assert.equal(segments[0].display, false);
  assert.equal(segments[0].line, 1);
  assert.equal(segments[1].display, true);
  assert.equal(segments[1].line, 2);
  assert.equal(segments[1].value, 'c^2');
});

test('runCheckLatex 扫真实 fixtures：返回契约字段且干净数据不报 error', () => {
  const r = runCheckLatex({ useKatex: false });
  assert.equal(typeof r.checked, 'number');
  assert.ok(Array.isArray(r.errors));
  assert.ok(Array.isArray(r.warnings));
  assert.ok(r.checked > 0, '应扫到公式片段');
  assert.equal(r.errors.length, 0, '当前干净 fixtures 不应误报 error');
});

console.log(`\n通过 ${passed} 项\n`);
