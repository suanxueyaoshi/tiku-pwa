// LaTeX → Word 纯文本（导出 Word 时用）
import assert from 'node:assert/strict';
import { latexToPlain, plainify } from '../src/modules/compose/latex-plain.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\nLaTeX → Word 文本测试\n');

await test('分数 → 1/2', () => assert.equal(latexToPlain('\\frac{1}{2}'), '1/2'));
await test('复杂分数加括号：(a+b)/(c-d)', () => {
  const out = latexToPlain('\\frac{a+b}{c-d}');
  assert.ok(out.includes('(a+b)/(c-d)'), out);
});
await test('根号 → √(5)', () => assert.equal(latexToPlain('\\sqrt{5}'), '√(5)'));
await test('上标 → x²', () => assert.equal(latexToPlain('x^{2}'), 'x²'));
await test('下标 → aₙ', () => assert.equal(latexToPlain('a_{n}'), 'aₙ'));
await test('希腊字母 → α', () => assert.equal(latexToPlain('\\alpha'), 'α'));
await test('集合括号不带反斜杠', () => assert.equal(latexToPlain('\\left\\{-1,1\\right\\}'), '{-1,1}'));
await test('关系符 → ∈ ∩', () => {
  assert.equal(latexToPlain('\\alpha\\in R'), 'α∈ R'.replace('  ', ' '));
});
await test('绝对值 → |x|', () => assert.equal(latexToPlain('\\left|x\\right|'), '|x|'));
await test('段落里只有公式段被转换', () => {
  const out = plainify('已知集合$A=\\left\\{-1\\right\\}$，则$B$');
  assert.equal(out, '已知集合A={-1}，则B');
});
await test('不残留 $ 和 \\frac', () => {
  const out = plainify('求$\\frac{x}{y}$的值');
  assert.ok(!out.includes('$'));
  assert.ok(!out.includes('\\frac'));
  assert.equal(out, '求x/y的值');
});
console.log(`\n通过 ${passed} 项\n`);
