// 公式渲染：没有 KaTeX 也必须"能看懂"，不能露出 \left\{ 这种源码
import assert from 'node:assert/strict';
import * as render from '../src/modules/render/index.js';
import * as board from '../src/modules/board/index.js';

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

await test('表格渲染：拒绝危险图片协议、CSS 颜色和 class 属性注入', () => {
  const html = render.tableHtml([['内容']], {
    className: 'ok onmouseover="alert(1) <script>',
    cellImages: [[['javascript:alert(1)', 'https://example.com/a.png']]],
    cellStyles: [[{ bg: 'red;position:fixed' }]],
  });
  assert.doesNotMatch(html, /javascript:|onmouseover|position:fixed/);
  assert.match(html, /https:\/\/example\.com\/a\.png/);
  assert.match(html, /class="math-table ok"/);
});

await test('黑板 SVG 导出：笔迹颜色、底图类型和背景色不能注入标签', () => {
  const stroke = board.normalizeStroke({
    tool: 'pen', color: 'red" onload="alert(1)', width: 3,
    points: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
  });
  assert.equal(stroke.color, board.COLORS[0]);
  assert.throws(() => board.normalizeBackground({
    dataUrl: 'data:image/svg+xml,<svg onload=alert(1)>',
    width: 100, height: 100,
  }), (e) => e.code === 'E_VALIDATION');
  const svg = board.toSvg([{
    tool: 'pen', color: 'red" onload="alert(1)', width: 3,
    points: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
  }], { background: 'white" onload="alert(1)' });
  assert.doesNotMatch(svg, /onload|alert\(1\)/);
  assert.match(svg, /fill="#ffffff"/);
});

await test('表格尺寸：无效列宽和跨度不能生成异常布局值', () => {
  const html = render.tableHtml([['A', 'B']], {
    colWidths: [Infinity, -50],
    spans: [[{ colspan: 1e9, rowspan: Infinity }, {}]],
  });
  assert.doesNotMatch(html, /Infinity|NaN|1e\+9/);
  assert.match(html, /width:50%/);
  assert.doesNotMatch(html, /colspan=|rowspan=/);
});
