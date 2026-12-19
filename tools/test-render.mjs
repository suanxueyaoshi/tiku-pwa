// 公式渲染：没有 KaTeX 也必须"能看懂"，不能露出 \left\{ 这种源码
import assert from 'node:assert/strict';
import * as render from '../src/modules/render/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n公式渲染兜底测试\n');

await test('没有 KaTeX 时：集合写成 {−1,0,1} 而不是 \\left\\{', () => {
  const html = render.mathStr('已知集合$A=\\left\\{-1,0,1\\right\\}$');
  assert.ok(!html.includes('\\left'), '不能露出 \\left');
  assert.ok(!html.includes('$'), '不能露出 $');
  assert.ok(html.includes('{-1,0,1}'), html);
});
await test('分数变成 1/2', () => {
  const html = render.mathStr('$\\frac{1}{2}$');
  assert.ok(html.includes('1/2'), html);
});
await test('根号变成 √(5)', () => {
  const html = render.mathStr('$\\sqrt{5}$');
  assert.ok(html.includes('√(5)'), html);
});
await test('纯文字原样保留', () => {
  assert.equal(render.mathStr('没有公式'), '没有公式');
});
await test('空输入不崩', () => {
  assert.equal(render.mathStr(''), '');
  assert.equal(render.mathStr(null), '');
});
console.log(`\n通过 ${passed} 项\n`);
