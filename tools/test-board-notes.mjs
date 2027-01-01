// 按题板书归档：换题不丢、下次讲还能调出来
// 用法：node tools/test-board-notes.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as board from '../src/modules/board/index.js';
import * as notes from '../src/modules/board/notes.js';
import { openOnBoard } from '../src/modules/board/lecture.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const strokeA = { tool: 'pen', color: '#dc2626', width: 3, points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] };
const strokeB = { tool: 'highlighter', color: '#2563eb', width: 6, points: [{ x: 10, y: 20 }] };
const strokeC = { tool: 'pen', color: '#111827', width: 3, points: [{ x: 30, y: 40 }] };
const ctx = { source: 'paper', paperId: 'p1', questionId: 'q1', index: 0, title: '第 1 题' };

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\n按题板书归档\n');

await test('归档 key：来源 / 卷 / 题都参与区分', () => {
  assert.equal(notes.noteKey(ctx), 'paper:p1:q1');
  assert.equal(notes.noteKey({ source: 'bank', questionId: 'q1' }), 'bank:-:q1');
  assert.notEqual(notes.noteKey(ctx), notes.noteKey({ ...ctx, paperId: 'p2' }));
  assert.notEqual(notes.noteKey(ctx), notes.noteKey({ ...ctx, questionId: 'q2' }));
  assert.equal(notes.noteKey({ questionId: '' }), '');
});

await test('存了就能读回，笔迹按黑板规则清洗', async () => {
  await notes.saveNote({ ...ctx, strokes: [{ tool: 'pen', width: 3, points: [{ x: 1.23456, y: 2 }, { x: 'bad', y: 3 }] }] });
  const got = await notes.loadNote(ctx);
  assert.equal(got.length, 1);
  assert.equal(got[0].points.length, 1);
  assert.equal(got[0].points[0].x, 1.23);
});

await test('没有归档的题读出来是干净黑板', async () => {
  assert.deepEqual(await notes.loadNote({ ...ctx, questionId: 'never' }), []);
});

await test('换题不丢：第1题存 → 第2题存 → 回到第1题还是第1题的板书', async () => {
  const c1 = { ...ctx, questionId: 'q1', index: 0 };
  const c2 = { ...ctx, questionId: 'q2', index: 1 };
  await notes.saveNote({ ...c1, strokes: [strokeA] });
  assert.equal((await notes.loadNote(c2)).length, 0, '新题应该是干净的');
  await notes.saveNote({ ...c2, strokes: [strokeB] });
  const back = await notes.loadNote(c1);
  assert.equal(back.length, 1);
  assert.deepEqual(back[0].points, strokeA.points);
  assert.equal((await notes.loadNote(c2))[0].tool, 'highlighter');
});

await test('同一道题出现在不同卷里，板书各归各的', async () => {
  const other = { ...ctx, paperId: 'p2' };
  assert.equal((await notes.loadNote(other)).length, 0);
  await notes.saveNote({ ...other, strokes: [strokeC] });
  assert.equal((await notes.loadNote(other)).length, 1);
  assert.equal((await notes.loadNote(ctx)).length, 1, 'p1 那题不受影响');
});

await test('从题库直接讲（没有卷 id）也能归档', async () => {
  const bankCtx = { source: 'bank', questionId: 'q9', title: '第 9 题' };
  await notes.saveNote({ ...bankCtx, strokes: [strokeA] });
  assert.equal((await notes.loadNote(bankCtx)).length, 1);
  assert.equal((await notes.listForPaper('p1')).has('q9'), false);
});

await test('清空后读不到，重新画又能复活（软删记录可复用）', async () => {
  assert.equal(await notes.clearNote(ctx), true);
  assert.equal((await notes.loadNote(ctx)).length, 0);
  await notes.saveNote({ ...ctx, strokes: [strokeA] });
  assert.equal((await notes.loadNote(ctx)).length, 1, '同 id 再写不能还带着 deleted');
});

await test('把笔迹全部擦掉 = 这题没有板书', async () => {
  const c3 = { ...ctx, questionId: 'q3', index: 2 };
  await notes.saveNote({ ...c3, strokes: [strokeA] });
  await notes.saveNote({ ...c3, strokes: [] });
  assert.equal((await notes.loadNote(c3)).length, 0);
});

await test('讲评页能列出这张卷哪些题存过板书', async () => {
  const m = await notes.listForPaper('p1');
  assert.equal(m.get('q1'), 1);
  assert.equal(m.has('q9'), false, '题库来源的不该混进某张卷');
  assert.equal(m.has('q3'), false, '擦干净的不该还在');
  assert.equal((await notes.listForPaper('p2')).get('q1'), 1);
  assert.equal((await notes.listForPaper('')).size, 0);
});

await test('一键上黑板：换题自动归档旧题，回到旧题默认干净、按需调出板书', async () => {
  const q1 = { id: 'qq1', no: '1', stem: '第一题题干', options: [], images: [], parts: [{ answer: 'A' }] };
  const q2 = { id: 'qq2', no: '2', stem: '第二题题干', options: [], images: [], parts: [{ answer: 'B' }] };
  const c = (id_, i) => ({ source: 'paper', paperId: 'pp1', questionId: id_, index: i, title: `第 ${i + 1} 题` });

  const r1 = await openOnBoard({ question: q1, context: c('qq1', 0), ask: false });
  assert.ok(r1.boardId);
  assert.equal(r1.restored, 0, '第一次讲这题是干净黑板');
  await board.replaceStrokes(r1.boardId, [strokeA]);

  const r2 = await openOnBoard({ question: q2, context: c('qq2', 1), ask: false });
  assert.equal(r2.boardId, r1.boardId);
  assert.equal((await board.get(r2.boardId)).strokes.length, 0, '新题不带着上一题的笔迹');
  assert.equal((await notes.loadNote(c('qq1', 0))).length, 1, '上一题的板书已被归档，没丢');

  const r3 = await openOnBoard({ question: q1, context: c('qq1', 0), ask: false });
  // B 新约定：默认干净，旧笔迹留在归档里，不再自动铺回来
  assert.equal(r3.restored, 0, '再讲这题默认干净，不让旧乱线压在题上');
  assert.equal((await board.get(r3.boardId)).strokes.length, 0, '新进这题画布上没有旧笔迹');
  assert.equal((await notes.loadNote(c('qq1', 0))).length, 1, '旧板书仍在归档里，没丢，点「调出旧板书」能找回');
  assert.match((await board.get(r3.boardId)).backgroundHtml.html, /第一题题干/);
});

const dataSrc = readFileSync(new URL('../src/modules/data/index.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/modules/data/layer.js', import.meta.url), 'utf8');
const notesSrc = readFileSync(new URL('../src/modules/board/notes.js', import.meta.url), 'utf8');
const lectureSrc = readFileSync(new URL('../src/modules/board/lecture.js', import.meta.url), 'utf8');
const boardSrc = readFileSync(new URL('../src/screens/board.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/background.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/lecture-panel.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/switcher.js', import.meta.url), 'utf8');
const paperSrc = readFileSync(new URL('../src/screens/paper.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/paper/advice-card.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/paper/pair-dialog.js', import.meta.url), 'utf8');

await test('数据表已注册 boardNote（且归人）', () => {
  assert.match(dataSrc, /'boardNote'/);
  assert.match(dataSrc, /OWNED[\s\S]*boardNote/);
  assert.match(notesSrc, /const TABLE = 'boardNote'/);
});

await test('黑板换题：先落盘旧题、新题默认干净、旧板书按需调出', () => {
  assert.match(boardSrc, /await flushSave\(\)/);
  // B 新约定：切题先落盘旧题，新题置空；旧板书改成老师主动点才调出
  assert.match(boardSrc, /state\.strokes = \[\]/);
  assert.match(boardSrc, /await board\.replaceStrokes\(state\.boardId, \[\]\)/);
  assert.match(boardSrc, /async function recallNote\(\)/);
  assert.match(boardSrc, /notes\.loadNote\(ctx\)/);
  assert.match(boardSrc, /persistStrokes/);
  assert.match(boardSrc, /notes\.clearNote/);
  assert.match(lectureSrc, /saveNote\(\{ \.\.\.current\.context/);
  assert.match(lectureSrc, /await board\.replaceStrokes\(boardId, \[\]\)/);
});

await test('讲评页：显示已存板书，按钮变成「接着上次的板书讲」', () => {
  assert.match(paperSrc, /listForPaper/);
  assert.match(paperSrc, /已存板书/);
  assert.match(paperSrc, /接着上次的板书讲/);
  assert.match(boardSrc, /paperId: l\.ctx\.paperId, index: l\.index/, '回讲评要能回到刚才那题');
});

console.log(`\n通过 ${passed} 项\n`);
