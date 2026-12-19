// 组卷第二批 + 第三批回归（2026-11-21 用户「第二批，第三批继续做」）。
//
// 第二批：①教师卷（解析在每题后）②分值一键套用/补齐差额 ③删题可恢复
//         ④按条件抽题改成一张表 ⑤题型整组排序
// 第三批：⑥存进试卷归档 ⑦答题卡样式三选
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as registry from '../src/modules/standard-paper/registry.js';
import { answerSheetHtml, ANSWER_SHEET_STYLES } from '../src/modules/compose/layout.js';
import { seedDemo } from './fixtures-demo.mjs';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
const read = (p) => readFileSync(p, 'utf8');
const txt = (bytes) => new TextDecoder().decode(bytes);

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n组卷第二批 + 第三批（教师卷 / 套分 / 回收 / 抽题表 / 整组排序 / 归档 / 答题卡三样式）\n');

let paperId;
let qIds;

await test('准备：2 道选择题（5 分）+ 1 道解答题（10 分），卷头 150 分', async () => {
  const q1 = await bank.save({ type: 'choice', stem: '选择题一', options: ['A．1', 'B．2'], parts: [{ answer: 'A', solution: '因为 A 对' }] });
  const q2 = await bank.save({ type: 'choice', stem: '选择题二', options: ['A．1', 'B．2'], parts: [{ answer: 'B', solution: '因为 B 对' }] });
  const q3 = await bank.save({ type: 'solve', stem: '解答题一', parts: [{ answer: '42', solution: '代入得 42' }] });
  qIds = [q1.id, q2.id, q3.id];
  const r = await compose.create({
    title: '第二批测试卷',
    header: { totalScore: 150 },
    items: [
      { questionId: q1.id, score: 5, group: '一、选择题' },
      { questionId: q2.id, score: 5, group: '一、选择题' },
      { questionId: q3.id, score: 10, group: '二、解答题' },
    ],
  });
  paperId = r.id;
  assert.ok(paperId);
});

/* ---------- 第二批 ①：教师卷（解析在每题后） ---------- */

await test('教师卷：effectivePaper 打开 inlineAnswers，且不动原卷', async () => {
  const before = await compose.get(paperId);
  const copy = compose.effectivePaper(before, { content: 'teacher' });
  assert.equal(copy.withAnswers, true);
  assert.equal(copy.inlineAnswers, true, '教师卷要打开 inlineAnswers');
  assert.equal(copy.answersOnly, false);
  assert.equal(Boolean(before.inlineAnswers), false, '原卷没被改');
});

await test('教师卷 HTML：解析跟在每题后，卷末不再重复答案页', async () => {
  const r = await compose.exportHtml(paperId, { content: 'teacher' });
  assert.ok(r.text.includes('inline-ans'), '每题后要有解析块');
  assert.ok(r.text.includes('因为 A 对'), '解析要印出来');
  assert.ok(!r.text.includes('<div class="answer-page'), '教师卷不该再有卷末答案页');
  // 解析必须在最后一道题的题干后面（不是全堆到卷末）
  const lastStem = r.text.lastIndexOf('解答题一');
  const inlineAt = r.text.lastIndexOf('inline-ans');
  assert.ok(inlineAt > lastStem, '最后一题的解析也要在它后面');
});

await test('教师卷 Word：每题后印【答】【解】，不再另起答案页', async () => {
  const r = await compose.exportDocx(paperId, { content: 'teacher' });
  const s = txt(r.bytes);
  assert.ok(s.includes('【答】A'), '选择题后要有【答】');
  assert.ok(s.includes('【解】因为 A 对'), '解析也要印');
  assert.ok(!s.includes('参考答案与解析'), '教师卷不该再有卷末答案页');
  assert.ok(!s.includes('w:type="page"'), '也不该有分页符');
});

await test('教师卷纯文本：答案就地跟在题目下面', async () => {
  const r = await compose.exportText(paperId, { content: 'teacher' });
  assert.ok(/1\. 选择题一[\s\S]{0,80}答：A/.test(r.text), '第 1 题下面就该有答案');
});

await test('学生卷仍然把答案放卷末（别被教师卷带歪）', async () => {
  const r = await compose.exportText(paperId, { content: 'student' });
  const stemAt = r.text.indexOf('1. 选择题一');
  const tailAt = r.text.indexOf('参考答案与解析');
  assert.ok(tailAt > stemAt, '答案要在卷末');
});

/* ---------- 第二批 ②：分值一键套用 / 补齐差额 ---------- */

await test('按题型统计：选择题 2 题共 10 分、解答题 1 题 10 分', async () => {
  const t = await compose.scoreTable(paperId);
  const choice = t.rows.find((r) => r.type === 'choice');
  const solve = t.rows.find((r) => r.type === 'solve');
  assert.equal(choice.count, 2);
  assert.equal(choice.score, 5);
  assert.equal(choice.sum, 10);
  assert.equal(solve.sum, 10);
  assert.equal(t.total, 20);
  assert.equal(t.declared, 150);
  assert.equal(t.gap, 130);
});

await test('套用：选择题全改成 3 分，小计跟着变', async () => {
  const r = await compose.applyScoreByType(paperId, 'choice', 3);
  assert.equal(r.touched, 2);
  const t = await compose.scoreTable(paperId);
  assert.equal(t.rows.find((x) => x.type === 'choice').sum, 6);
  assert.equal(t.total, 16);
});

await test('补齐差额：加到最后一题解答题上，总分立刻闭合', async () => {
  const before = await compose.scoreTable(paperId);
  const r = await compose.fillScoreGap(paperId);
  assert.equal(r.applied, before.gap);
  const after = await compose.scoreTable(paperId);
  assert.equal(after.total, 150);
  assert.equal(after.gap, 0);
  const p = await compose.get(paperId);
  assert.equal(p.items.at(-1).score, 10 + before.gap, '差的分加在最后一题上');
});

await test('补齐差额：已经对上了就什么都不动', async () => {
  const r = await compose.fillScoreGap(paperId);
  assert.equal(r.applied, 0);
  assert.equal(r.gap, 0);
});

await test('补齐差额：超分了不硬凑，直接说超了多少', async () => {
  const p = await compose.get(paperId);
  await compose.updateItems(paperId, [...p.items, { questionId: qIds[2], score: 99 }]);
  await assert.rejects(() => compose.fillScoreGap(paperId), /超了/);
  // 复原：把刚多加的那道去掉
  const p2 = await compose.get(paperId);
  await compose.updateItems(paperId, p2.items.slice(0, -1));
});

/* ---------- 第二批 ③：删题可恢复 ---------- */

await test('insertItem：移出的题能插回原来的位置', async () => {
  const p0 = await compose.get(paperId);
  const keep = p0.items[1];
  const removed = p0.items[0];
  await compose.removeItem(paperId, removed.questionId);
  const mid = await compose.get(paperId);
  assert.equal(mid.items.length, p0.items.length - 1);
  const r = await compose.insertItem(paperId, removed, 0);
  assert.equal(r.index, 0);
  const back = await compose.get(paperId);
  assert.equal(back.items.length, p0.items.length, '题回来了');
  assert.equal(back.items[0].questionId, removed.questionId, '回到原位');
  assert.equal(back.items[1].questionId, keep.questionId);
});

/* ---------- 第二批 ⑤：题型整组排序 ---------- */

await test('moveGroup：解答题整组挪到选择题前面', async () => {
  const p0 = await compose.get(paperId);
  assert.deepEqual(p0.items.map((x) => x.group), ['一、选择题', '一、选择题', '二、解答题']);
  const r = await compose.moveGroup(paperId, '二、解答题', -1);
  assert.ok(r.ok);
  assert.deepEqual(r.groups, ['二、解答题', '一、选择题']);
  const p1 = await compose.get(paperId);
  assert.deepEqual(p1.items.map((x) => x.group), ['二、解答题', '一、选择题', '一、选择题']);
  // 再往上就到底了，不该抛错
  assert.equal((await compose.moveGroup(paperId, '二、解答题', -1)).ok, false);
  await compose.moveGroup(paperId, '二、解答题', 1);   // 复原
});

/* ---------- 第三批 ⑦：答题卡三样式 ---------- */

await test('答题卡默认样式还是老样子（涂卡圈 + 答题横线）', async () => {
  const p = await compose.get(paperId);
  const qs = {};
  for (const it of p.items) qs[it.questionId] = await bank.get(it.questionId);
  const html = answerSheetHtml(p, qs);
  assert.ok(html.includes('class="bub"'));
  assert.ok(html.includes('class="fill"'));
  assert.ok(html.includes('答题卡'));
});

await test('标准题卡：选择题一行一题，非选择题有作答框', async () => {
  const r = await compose.exportAnswerSheet(paperId, { style: 'standard' });
  assert.ok(r.text.includes('card-tbl'), '选择题要用表格一行一题');
  assert.ok(r.text.includes('class="box"'), '非选择题要有作答框');
  assert.ok(r.fileName.includes('标准题卡'), '文件名标样式');
});

await test('选择密集型：选择题压成多列', async () => {
  const r = await compose.exportAnswerSheet(paperId, { style: 'compact' });
  assert.ok(r.text.includes('class="cmp"'));
  assert.ok(r.fileName.includes('选择密集型'));
});

await test('三种样式都在白名单里，未知样式退回普通表格', async () => {
  assert.deepEqual(ANSWER_SHEET_STYLES.map((s) => s.v), ['table', 'standard', 'compact']);
  const p = await compose.get(paperId);
  const qs = {};
  for (const it of p.items) qs[it.questionId] = await bank.get(it.questionId);
  assert.ok(answerSheetHtml(p, qs, { style: '不存在' }).includes('class="bub"'));
});

await test('答题卡导出：默认样式文件名不带后缀（老调用不受影响）', async () => {
  const r = await compose.exportAnswerSheet(paperId);
  assert.ok(r.fileName.endsWith('-答题卡.html'), r.fileName);
  assert.equal(r.style, 'table');
});

/* ---------- 第三批 ⑥：存进试卷归档 ---------- */

let archiveId;
await test('存进归档：新建一份档案，题挂上去', async () => {
  const p = await compose.get(paperId);
  const r = await registry.attachMany({ key: 'compose:test-1', title: p.title, questionIds: p.items.map((it) => it.questionId) });
  archiveId = r.archiveId;
  assert.ok(archiveId, '要有档案 id');
  assert.equal(r.count, 3);
  const list = await registry.listArchives();
  const found = list.find((a) => a.id === archiveId);
  assert.equal(found.title, p.title);
  assert.equal(found.questionIds.length, 3);
  assert.equal(found.size, 'a3', '归档恒 A3');
});

await test('再存一次：合并进同一份档案，不重复建卷', async () => {
  const r = await registry.attachMany({ key: 'compose:test-1', title: '改个名也不该新建', questionIds: [qIds[0]] });
  assert.equal(r.archiveId, archiveId);
  const list = await registry.listArchives();
  assert.equal(list.filter((a) => a.key === 'compose:test-1').length, 1, '只该有一份');
  assert.equal(list.find((a) => a.id === archiveId).title, '第二批测试卷', '卷名不被覆盖');
});

await test('已有归属的题不被抢：仍留在原卷', async () => {
  const q4 = await bank.save({ type: 'fill', stem: '本来在真题卷里', parts: [{ answer: 'x' }] });
  await data.put('question', { id: q4.id, paperId: 'other-archive', paperKey: 'other' });
  const r = await registry.attachMany({ key: 'compose:test-2', title: '组卷存归档', questionIds: [q4.id] });
  assert.equal(r.kept, 1, '要如实报告有一题保留原归属');
  const q = await data.get('question', q4.id);
  assert.equal(q.paperId, 'other-archive', '原归属没被抢');
});

/* ---------- 界面接线 ---------- */

await test('抽题表：原来写死的 3/2/1 已经换成可填的表', () => {
  const page = read('src/screens/compose.js');
  assert.ok(page.includes('data-pick-box'), '要有表的位置');
  assert.ok(page.includes("data-pick=\"${r.t}\""), '按题型 × 难度出输入框');
  assert.ok(page.includes('data-pick-total'), '总题数实时算');
  assert.ok(!page.includes("difficulty: 'easy', count: 3"), '写死的 3 道易题已删');
});

await test('套分面板 / 回收区 / 整组排序 / 存进归档都在界面上接好了', () => {
  const page = read('src/screens/compose.js');
  // 卷面题卡的拖拽、整组按钮搬进了 compose/board.js（2026-11-21 卷面编排）
  const board = read('src/screens/compose/board.js');
  assert.ok(page.includes('data-score-toggle'), '按题型套分入口');
  assert.ok(page.includes('data-sc-fix-gap'), '一键补齐差额');
  assert.ok(page.includes('data-restore'), '回收区能放回');
  assert.ok(board.includes('data-grp-move'), '整组上移/下移');
  assert.ok(page.includes('data-to-archive'), '存进试卷归档');
  assert.ok(page.includes('data-sheet-style'), '答题卡样式选择');
  assert.ok(page.includes("trashOf(paperId).push"), '移出时记下原位置');
});

await test('移出仍然是"不销毁数据"：只从卷子里拿掉，题库不动', async () => {
  const p = await compose.get(paperId);
  const qid = p.items[0].questionId;
  await compose.removeItem(paperId, qid);
  const q = await bank.get(qid);
  assert.ok(q, '题库里还在');
  await compose.insertItem(paperId, p.items[0], 0);
});

console.log(`\n通过 ${passed} 项\n`);
