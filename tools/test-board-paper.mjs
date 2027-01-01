import { seedDemo } from './fixtures-demo.mjs';
﻿// board / paper 测试：笔迹归一化、撤销、命中、SVG、讲课进度
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as board from '../src/modules/board/index.js';
import * as paper from '../src/modules/paper/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\nboard / paper 测试\n');

await test('黑板：能创建、能存笔迹、能撤销', async () => {
  const { id } = await board.create({ title: '测试黑板' });
  await board.addStroke(id, { tool: 'pen', color: '#000', width: 3, points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] });
  await board.addStroke(id, { tool: 'pen', color: '#000', width: 3, points: [{ x: 5, y: 6 }] });
  assert.equal((await board.get(id)).strokes.length, 2);
  await board.undo(id);
  assert.equal((await board.get(id)).strokes.length, 1);
});

await test('黑板：空的笔迹不会存', async () => {
  const { id } = await board.create();
  const r = await board.addStroke(id, { points: [] });
  assert.equal(r.ok, false);
  assert.equal((await board.get(id)).strokes.length, 0);
});

await test('黑板：坐标归一化 + 参数夹紧', () => {
  const s = board.normalizeStroke({ tool: 'unknown', color: '#fff', width: 999, points: [{ x: 1.23456, y: 5 }, { x: 'bad', y: 3 }] });
  assert.equal(s.tool, 'pen');
  assert.equal(s.width, 40);
  assert.equal(s.points.length, 1);
  assert.equal(s.points[0].x, 1.23, '坐标保留两位小数');
  assert.equal(s.points[0].y, 5);
});

await test('黑板：橡皮能删掉附近的笔迹', async () => {
  const { id } = await board.create();
  await board.addStroke(id, { points: [{ x: 10, y: 10 }, { x: 12, y: 12 }] });
  await board.addStroke(id, { points: [{ x: 200, y: 200 }] });
  const r = await board.eraseAt(id, { x: 11, y: 11 }, 5);
  assert.equal(r.removed, 1);
  assert.equal((await board.get(id)).strokes.length, 1);
});

await test('黑板：屏幕/画布坐标互转（含缩放平移）', () => {
  const view = { x: 50, y: 20, scale: 2 };
  const c = board.toCanvas({ x: 150, y: 120 }, view);
  assert.deepEqual(c, { x: 50, y: 50 });
  const s = board.toScreen(c, view);
  assert.deepEqual(s, { x: 150, y: 120 });
});

await test('黑板：导出 SVG 含所有笔迹', () => {
  const svg = board.toSvg([{ tool: 'pen', color: '#111', width: 3, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] }]);
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('<path'));
  assert.ok(svg.includes('#111'));
});

await test('试卷：建进度、翻页不越界', () => {
  const items = [{}, {}, {}];
  let s = paper.createSession(items);
  assert.equal(s.index, 0);
  s = paper.prev(s);
  assert.equal(s.index, 0);
  s = paper.next(paper.next(paper.next(s)));
  assert.equal(s.index, 2, '最后一题后不再加');
});

await test('试卷：答案遮住 → 显示 → 统计正确', () => {
  const items = [{}, {}, {}];
  let s = paper.createSession(items);
  assert.equal(paper.current(s, items).revealed, false);
  s = paper.reveal(s);
  assert.equal(paper.current(s, items).revealed, true);
  s = paper.hideAll(s);
  assert.equal(paper.current(s, items).revealed, false);
});

await test('试卷：标记与统计', () => {
  let s = paper.createSession([{}, {}, {}]);
  s = paper.mark(s, 'right', 0);
  s = paper.mark(s, 'wrong', 1);
  s = paper.mark(s, 'key', 1);
  const st = paper.stats(s);
  assert.equal(st.done, 2);
  assert.equal(st.right, 1);
  assert.equal(st.key, 1);
  assert.equal(st.wrong, 0, '同一题覆盖标记后不该还算错');
});


await test('黑板：底图能存、能取、能清', async () => {
  const { id } = await board.create({ title: '底图测试' });
  await board.setBackground(id, { dataUrl: 'data:image/png;base64,AAAA', width: 800, height: 600, name: 'a.png' });
  const b = await board.get(id);
  assert.equal(b.background.width, 800);
  assert.equal(b.background.name, 'a.png');
  await board.clearBackground(id);
  assert.equal((await board.get(id)).background, null);
});

await test('黑板：底图太大要拒绝', async () => {
  const { id } = await board.create();
  const huge = 'data:image/png;base64,' + 'A'.repeat(9 * 1024 * 1024);
  await assert.rejects(() => board.setBackground(id, { dataUrl: huge, width: 10, height: 10 }), (e) => e.code === 'E_TOO_LARGE');
});

await test('黑板：适应窗口的缩放算对（居中）', () => {
  const v = board.fitView({ width: 800, height: 600, dataUrl: 'x' }, { width: 400, height: 300 }, 0);
  assert.equal(v.scale, 0.5);
  assert.equal(v.x, 0);
  assert.equal(v.y, 0);
});

await test('黑板：导出 SVG 能带底图', () => {
  const svg = board.toSvg([], { bgImage: { dataUrl: 'data:image/png;base64,AAA', width: 100, height: 100 } });
  assert.ok(svg.includes('<image'));
});
await test('黑板：HTML 底图能存、能清、脚本被清掉', async () => {
  const { id } = await board.create({ title: '题目底图' });
  await board.setBackgroundHtml(id, { html: '<div>题目<script>alert(1)</script></div>', width: 900, height: 1200 });
  const b = await board.get(id);
  assert.ok(b.backgroundHtml.html.includes('题目'));
  assert.ok(!b.backgroundHtml.html.includes('<script'));
  assert.equal(b.backgroundHtml.width, 900);
  await board.clearBackgroundHtml(id);
  assert.equal((await board.get(id)).backgroundHtml, null);
});

await test('黑板：橡皮命中判定有半径', () => {
  const s = { points: [{ x: 100, y: 100 }] };
  assert.equal(board.hitStroke(s, { x: 100, y: 100 }, 5), true);
  assert.equal(board.hitStroke(s, { x: 120, y: 100 }, 5), false);
  assert.equal(board.hitStroke(s, { x: 120, y: 100 }, 25), true);
});console.log(`\n通过 ${passed} 项\n`);
