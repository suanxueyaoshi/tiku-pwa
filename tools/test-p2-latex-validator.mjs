// P2 回归：公式配平检查不能把 \rightarrow 这类合法命令当成 \right 定界符。
//
// 背景（2026-11-14）：11-9 的云端评测报告把「公式平均 75%」当成模型不稳的证据，
// 复核后发现 p01 所谓「公式 0%」是 3 个 \rightarrow 全被旧正则 /\\right/g 误命中，
// 报「\left 与 \right 数量不一致（0/1）」。其余三页实际都是 100%。
import assert from 'node:assert/strict';
import { validateLatex, assessLatex } from '../src/modules/render/normalize.js';
import { test } from './lib/harness.mjs';

await test('\\rightarrow / \\leftarrow / \\rightsquigarrow 都是合法命令，不算定界符', () => {
  for (const cmd of ['\\rightarrow', '\\leftarrow', '\\leftrightarrow', '\\Rightarrow', '\\Leftarrow', '\\rightsquigarrow', '\\longleftrightarrow']) {
    const v = validateLatex(cmd);
    assert.equal(v.ok, true, `${cmd} 被误判：${JSON.stringify(v.errors)}`);
    assert.equal(assessLatex(cmd).level, 'ok', `${cmd} 的可用性等级不该是 low`);
  }
});

await test('混在真实公式里的箭头也不破坏配平判断', () => {
  const samples = [
    '$A \\rightarrow B \\leftarrow C$',
    '$\\left( x+1 \\right) \\rightarrow y$',
    '$x \\Rightarrow \\left\\{ \\begin{matrix} 1 \\\\ 2 \\end{matrix} \\right.$',
    '$\\frac{a}{b} \\leftrightarrow \\sqrt{c}$',
  ];
  for (const s of samples) {
    const v = validateLatex(s);
    assert.equal(v.ok, true, `${s} 被误判：${JSON.stringify(v.errors)}`);
  }
});

await test('真正的 \\left / \\right 不配平仍然要报（不削弱原断言）', () => {
  const v = validateLatex('\\left( x + 1');
  assert.equal(v.ok, false);
  assert.match(v.errors.join('；'), /\\left 与 \\right 数量不一致（1\/0）/);
  const v2 = validateLatex('x + 1 \\right)');
  assert.equal(v2.ok, false);
  assert.match(v2.errors.join('；'), /\\left 与 \\right 数量不一致（0\/1）/);
});

await test('配对完整、花括号、\\begin/\\end 等既有规则不受影响', () => {
  assert.equal(validateLatex('\\frac{x+1}{2}').ok, true);
  assert.equal(validateLatex('\\left( x \\right)').ok, true);
  assert.equal(validateLatex('\\begin{cases}x & x>0\\end{cases}').ok, true);
  assert.equal(validateLatex('\\frac{x+1}{2').ok, false, '花括号不配平仍要报');
  assert.equal(validateLatex('\\begin{cases}x\\end{vmatrix}').ok, false, '环境不配平仍要报');
  assert.equal(assessLatex('\\frac{1}{2}').level, 'ok');
  assert.equal(assessLatex('').level, 'low');
});

await test('云端真实输出片段：3 个 \\rightarrow 全部通过质量闸', () => {
  // 取自 tools/_tmp_ocr/pages-out/2025年春考英语真题（纯试卷）_p01.png.txt
  const fromCloud = ['\\rightarrow', '\\rightarrow', '\\rightarrow'];
  const okCount = fromCloud.filter((x) => assessLatex(x).ok).length;
  assert.equal(okCount, 3, `应 3/3 通过，实际 ${okCount}/3`);
});
