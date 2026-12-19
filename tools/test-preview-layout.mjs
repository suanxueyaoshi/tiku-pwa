// 预览版式：界面里"上面选什么，下面预览就变什么"靠的就是这个函数
import assert from 'node:assert/strict';
import * as compose from '../src/modules/compose/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n预览版式测试\n');

await test('默认：A4 竖版 单栏 10.5pt', () => {
  const l = compose.previewLayout({});
  assert.equal(l.paper, 'A4');
  assert.equal(l.orientation, 'portrait');
  assert.equal(l.columns, 1);
  assert.deepEqual([l.page.w, l.page.h], [210, 297]);
});
await test('选 A3 横版：预览纸张跟着变 420×297', () => {
  const l = compose.previewLayout({ paper: 'A3', orientation: 'landscape' });
  assert.deepEqual([l.page.w, l.page.h], [420, 297]);
  assert.equal(l.page.landscape, true);
});
await test('选双栏：columns=2（预览会变成两列）', () => {
  assert.equal(compose.previewLayout({ columns: 2 }).columns, 2);
});
await test('改字号/行距/留白/水印都会传出来', () => {
  const l = compose.previewLayout({ fontSize: 12, lineHeight: 2, answerSpace: 4, watermark: '课堂用' });
  assert.equal(l.fontSize, 12);
  assert.equal(l.lineHeight, 2);
  assert.equal(l.answerSpace, 4);
  assert.equal(l.watermark, '课堂用');
});
await test('离谱的值会被夹住（预览不会崩）', () => {
  const l = compose.previewLayout({ paper: 'B5', orientation: '???', fontSize: 99, answerSpace: -3 });
  assert.equal(l.paper, 'A4');
  assert.equal(l.orientation, 'portrait');
  assert.equal(l.fontSize, 16);
  assert.equal(l.answerSpace, 0);
});
console.log(`\n通过 ${passed} 项\n`);
