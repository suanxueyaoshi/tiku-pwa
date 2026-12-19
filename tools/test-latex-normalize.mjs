// LaTeX 规范化 / 校验：不依赖模型
import assert from 'node:assert/strict';
import { normalizeLatex, validateLatex } from '../src/modules/render/normalize.js';
import { __objsToLatex } from '../src/modules/parser/mtef.js';

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\nLaTeX 规范化\n');

test('分段函数：matrix 外加大括号 → cases，并补 &', () => {
  const out = normalizeLatex('\\left\\{\\begin{matrix}x^{2}x\\le 0 \\\\ 2x-1x>0\\end{matrix}\\right\\}');
  assert.match(out, /\\begin\{cases\}/);
  assert.match(out, /x\^\{2\} & x\\le 0/);
  assert.match(out, /2x-1 & x>0/);
});

test('补集：\\complement_U → \\complement_{U}', () => {
  assert.equal(normalizeLatex('\\complement_U A'), '\\complement_{U} A');
});

test('常见符号：≤ × 全角括号', () => {
  const out = normalizeLatex('x≤1，y×2（a）');
  assert.match(out, /x\\le 1/);
  assert.match(out, /y\\times 2/);
  assert.match(out, /\(a\)/);
});

test('\\text{中文} 里的符号不动', () => {
  const out = normalizeLatex('\\text{甲×乙} × 2');
  assert.match(out, /\\text\{甲×乙\}/);
  assert.match(out, /\\times 2/);
});

test('单字符参数补全', () => {
  assert.equal(normalizeLatex('\\frac12'), '\\frac{1}{2}');
  assert.equal(normalizeLatex('\\sqrt2'), '\\sqrt{2}');
});

test('括号配平：正常公式通过', () => {
  assert.equal(validateLatex('\\frac{x+1}{2}').ok, true);
});

test('括号配平：缺右括号能报出来', () => {
  const v = validateLatex('\\frac{x+1}{2');
  assert.equal(v.ok, false);
  assert.ok(v.errors.length > 0);
});

test('\\left/\\right 数量不一致能报出来', () => {
  const v = validateLatex('\\left( x + 1');
  assert.equal(v.ok, false);
});

test('cases 不误判', () => {
  assert.equal(validateLatex('\\begin{cases}x & x>0\\end{cases}').ok, true);
});

test('MTEF 区间：12,13 两边括号不能丢', () => {
  const tree = [{
    t: 'tmpl', sel: 'INTERVAL',
    objs: [
      { t: 'line', objs: [
        { t: 'char', code: 49 }, { t: 'char', code: 50 }, { t: 'char', code: 44 },
        { t: 'char', code: 49 }, { t: 'char', code: 51 },
      ] },
      { t: 'char', code: 91 },
      { t: 'char', code: 41 },
    ],
  }];
  const out = __objsToLatex(tree);
  assert.match(out, /\\left\[ 12,13 \\right\)/);
});

console.log(`\n通过 ${passed} 项\n`);
