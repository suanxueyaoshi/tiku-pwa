// 集合花括号兜底回归测试。
// 背景：OCR 常把 $M=\{1,2\}$ 写成 $M={1,2}$，KaTeX 把 {} 当分组符吞掉，界面显示 M=1,2。
// GitHub 同类问题：community/discussions/16993、github/markup#1662。
import assert from 'node:assert/strict';
import { escapeSetBraces, normalizeLatex } from '../src/modules/render/normalize.js';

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

await test('等号后的集合花括号补成可见定界符', () => {
  const r = escapeSetBraces('M={1,2}, N={2,3,x}');
  assert.match(r, /M=\\lbrace 1,2 \\rbrace/);
  assert.match(r, /N=\\lbrace 2,3,x \\rbrace/);
});

await test('关系符后的集合也补，含集合字母', () => {
  assert.match(escapeSetBraces('x∈{1,2,3}'), /∈\\lbrace 1,2,3 \\rbrace/);
  assert.match(escapeSetBraces('M⊆{1,2}'), /⊆\\lbrace 1,2 \\rbrace/);
});

await test('描述法 {x | x>0} 补定界符并统一成 \\mid', () => {
  const r = escapeSetBraces('M={x | x>0}');
  assert.match(r, /\\lbrace x \\mid x>0 \\rbrace/);
});

await test('已经转义的花括号不动，不会变成双反斜杠', () => {
  const r = escapeSetBraces('M=\\{1,2\\}');
  assert.equal(r, 'M=\\{1,2\\}');
});

await test('上下标与命令参数的花括号绝不能动', () => {
  assert.equal(escapeSetBraces('x^{2}+\\frac{1}{2}'), 'x^{2}+\\frac{1}{2}');
  assert.equal(escapeSetBraces('\\sqrt{a+1}'), '\\sqrt{a+1}');
});

await test('normalizeLatex 全链路调用后花括号仍在', () => {
  const r = normalizeLatex('$ M={1,2} $ ，若 $ M\\subseteq N $');
  assert.match(r, /\\lbrace 1,2 \\rbrace/);
  assert.match(r, /\\subseteq/);
});

await test('正文里的普通花括号不归这个规则管', () => {
  assert.equal(escapeSetBraces('已知集合M＝{a，b，c}'), '已知集合M＝{a，b，c}');
});

console.log(`\n${passed} 项集合花括号测试通过`);
