// 本轮四项改动的回归：纯图卷答案/分值、知识体系进讲义、盘点进设置、账号板块移除。
// 用法：node tools/test-lecture-settings-notes.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, summary } from './lib/harness.mjs';
import * as compose from '../src/modules/compose/index.js';
import * as paper from '../src/modules/paper/index.js';
import * as lecture from '../src/modules/lecture/index.js';
import { normalizeScore } from '../src/ui/crop-review.js';
import { navVisible } from '../src/modules/shell/index.js';
import {
  conceptChoices, knowledgeCardFromConcept, pickConceptQuestions, conceptRefsInLecture,
} from '../src/modules/lecture/knowledge-bridge.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const settingsSrc = read('src/screens/settings.js');
const bankInvSrc = read('src/screens/bank-inventory.js');
const shellSrc = read('src/modules/shell/index.js');
const lectureSrc = read('src/screens/lecture.js');
const paperSrc = read('src/screens/paper.js')
  + read('src/screens/paper/advice-card.js')
  + read('src/screens/paper/pair-dialog.js');
const reviewSrc = read('src/ui/crop-review.js');
const lectureModSrc = read('src/modules/lecture/index.js');

await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

console.log('\n答案/分值 · 知识体系进讲义 · 设置页收口 测试\n');

/* ---------- 1+2：分值不再写死、答案可留在题上 ---------- */

await test('normalizeScore：合法值、0.5 分、越界与非法值都稳', () => {
  assert.equal(normalizeScore(5), 5);
  assert.equal(normalizeScore('2.5'), 2.5);
  assert.equal(normalizeScore(0), 0);
  assert.equal(normalizeScore(999), 100);
  assert.equal(normalizeScore(-3, 5), 5);
  assert.equal(normalizeScore('', 5), 5);
  assert.equal(normalizeScore('abc', 6), 6);
});

await test('切图预览有分值输入与整卷应用，补框/重框都带分值', () => {
  assert.match(reviewSrc, /data-default-score/);
  assert.match(reviewSrc, /data-apply-score/);
  assert.match(reviewSrc, /data-score="\$\{i\}"/);
  assert.match(paperSrc, /score: Number\(crop\.score\) \|\| 5/);
  assert.ok(!paperSrc.includes('score: 5,\n        group'), '建卷还在写死 5 分');
});

const IMG = 'data:image/png;base64,AAAA';
let pid = '';
let qid1 = '';
let qid2 = '';

await test('按图切题建卷：逐题分值能写进卷子，答案字段有初始值', async () => {
  qid1 = 'review_img_test_1';
  qid2 = 'review_img_test_2';
  const { id } = await compose.create({
    title: '分值测试 · 讲评卷',
    origin: 'review-images',
    items: [
      { questionId: qid1, image: IMG, score: 3, answer: '', hint: '', answerImage: '' },
      { questionId: qid2, image: IMG, score: 6, answer: '', hint: '', answerImage: '' },
    ],
  });
  pid = id;
  const opened = await paper.open(pid);
  assert.deepEqual(opened.items.map((x) => x.score), [3, 6], '分值不再全是 5');
  assert.equal(opened.items[0].question.parts[0].answer, '');
  assert.equal(opened.items[0].question.kind, 'image');
});

await test('setItemNotes：答案 / 提示 / 分值 / 答案图写回这一题，open 能读出来', async () => {
  await paper.setItemNotes(pid, qid1, {
    answer: 'x = 2', hint: '先移项再合并', score: '4.5', answerImage: 'data:image/jpeg;base64,BBBB',
  });
  const opened = await paper.open(pid);
  const it = opened.items[0];
  assert.equal(it.question.parts[0].answer, 'x = 2');
  assert.equal(it.question.parts[0].solution, '先移项再合并', '提示作为解析展示');
  assert.equal(it.score, 4.5);
  assert.equal(it.answerImage, 'data:image/jpeg;base64,BBBB');
  assert.equal(it.answer, 'x = 2');
  assert.equal(it.hint, '先移项再合并');
});

await test('setItemNotes 只动指定那一题，不碰别的题', async () => {
  const opened = await paper.open(pid);
  assert.equal(opened.items[1].score, 6, '第 2 题分值被误改');
  assert.equal(opened.items[1].answer, '', '第 2 题答案被误写');
  assert.equal(opened.items[1].question.parts[0].answer, '');
});

await test('普通卷的答案仍走题库，setItemNotes 拒绝越权改', async () => {
  const { id } = await compose.create({
    title: '普通卷', origin: 'compose', items: [{ questionId: 'q_ordinary', score: 5 }],
  });
  await assert.rejects(
    () => paper.setItemNotes(id, 'q_ordinary', { answer: '不该写' }),
    (e) => e.code === 'E_VALIDATION',
  );
});

await test('讲评页有答案/提示折叠区、答案图与保存入口', () => {
  assert.match(paperSrc, /补答案 \/ 提示/);
  assert.match(paperSrc, /data-answer-input/);
  assert.match(paperSrc, /data-hint-input/);
  assert.match(paperSrc, /data-answer-file/);
  assert.match(paperSrc, /data-save-notes/);
  assert.match(paperSrc, /paper\.setItemNotes/);
  assert.match(paperSrc, /isImagePaper/);
});

/* ---------- 知识体系融合进讲义 ---------- */

await test('conceptChoices 按模块分组排序，可按学科过滤', () => {
  const nodes = [
    { id: 'b', name: '单调性', module: '函数', subject: 'math' },
    { id: 'a', name: '集合', module: '集合与逻辑', subject: 'math' },
    { id: 'c', name: '文言文', module: '古诗文', subject: 'chinese' },
  ];
  const all = conceptChoices(nodes);
  assert.deepEqual(all.map((x) => x.value).sort(), ['a', 'b', 'c'], '三个知识点都在');
  // 中文排序规则随 ICU 版本会变，只断言「按模块有序」，不写死顺序
  const mods = all.map((x) => x.module);
  assert.deepEqual([...mods].sort((x, y) => x.localeCompare(y, 'zh')), mods, '没按模块分组排');
  assert.deepEqual(conceptChoices(nodes, { subject: 'math' }).map((x) => x.value).sort(), ['a', 'b']);
  assert.ok(all.some((x) => x.label === '集合与逻辑 / 集合'), 'label 要带模块前缀');
});

await test('knowledgeCardFromConcept 带先修、后续、题库覆盖，并记住来源节点', () => {
  const card = knowledgeCardFromConcept({
    node: { id: 'dandiao', name: '函数的单调性', module: '函数', note: '取值作差变形定号', formula: 'x₁<x₂ ⇒ f(x₁)<f(x₂)', chapterPath: '必修一 3.2' },
    prereqNames: ['函数的概念', '集合'],
    nextNames: ['导数与单调性'],
    questionCount: 12,
    sampleCount: 2,
  });
  assert.equal(card.type, 'knowledge');
  assert.equal(card.conceptId, 'dandiao');
  assert.match(card.title, /函数/);
  for (const word of ['【先修】函数的概念、集合', '【后续】导数与单调性', '【题库覆盖】已挂 12 道题', '本讲选了 2 道典型题', '【公式】', '【核心结论】', '【教材位置】']) {
    assert.ok(card.text.includes(word), `知识卡缺 ${word}`);
  }
});

await test('pickConceptQuestions 只挑挂了该知识点的在用题，且受 limit 限制', () => {
  const rows = [
    { id: 'q1', conceptIds: ['a'] },
    { id: 'q2', conceptIds: ['b'] },
    { id: 'q3', conceptIds: ['a'], supersededBy: 'q4' },
    { id: 'q4', conceptIds: ['a'] },
  ];
  assert.deepEqual(pickConceptQuestions(rows, 'a', 2), ['q1', 'q4']);
  assert.deepEqual(pickConceptQuestions(rows, 'a', 0), []);
  assert.deepEqual(pickConceptQuestions(rows, '', 2), []);
});

await test('conceptRefsInLecture 去重、只认带 conceptId 的知识卡', () => {
  const blocks = [
    { type: 'heading', text: '一、回顾' },
    { type: 'knowledge', conceptId: 'a', title: 'A' },
    { type: 'knowledge', conceptId: 'a', title: 'A 又一遍' },
    { type: 'knowledge', title: '手写知识卡' },
    { type: 'knowledge', conceptId: 'b', title: 'B' },
  ];
  assert.deepEqual(conceptRefsInLecture(blocks), [
    { conceptId: 'a', title: 'A' }, { conceptId: 'b', title: 'B' },
  ]);
});

await test('讲义块保留 conceptId，旧知识卡行为不变', async () => {
  const { id } = await lecture.create({ title: '知识点融合测试' });
  await lecture.addBlock(id, knowledgeCardFromConcept({ node: { id: 'dandiao', name: '单调性', module: '函数' } }));
  await lecture.addBlock(id, { type: 'knowledge', title: '手写卡', text: '随便写' });
  const l = await lecture.get(id);
  assert.equal(l.blocks[0].conceptId, 'dandiao');
  assert.ok(!('conceptId' in l.blocks[1]), '旧块不该凭空多字段');
});

await test('讲义页有「+ 知识体系」入口与知识覆盖面板', () => {
  assert.match(lectureSrc, /data-add="concept"/);
  assert.match(lectureSrc, /conceptRefsInLecture/);
  assert.match(lectureSrc, /知识覆盖/);
  assert.match(lectureSrc, /knowledgeCardFromConcept/);
  assert.match(lectureSrc, /pickConceptQuestions/);
  assert.match(lectureModSrc, /conceptId/);
});

/* ---------- 设置页：盘点和账号 ---------- */

await test('题库盘点抽出可复用渲染函数，独立页仍保留 render', () => {
  assert.match(bankInvSrc, /export async function renderInventoryInto\(body, \{ compact = false \}/);
  assert.match(bankInvSrc, /export async function render\(el\)/);
  assert.match(bankInvSrc, /compact \? 8 : 15/);
});

await test('设置页内嵌盘点且懒加载，菜单里不再单列盘点', () => {
  assert.match(settingsSrc, /renderInventoryInto/);
  assert.match(settingsSrc, /data-inventory-body/);
  assert.match(settingsSrc, /\{ compact: true \}/);
  assert.match(shellSrc, /'bank-inventory'/);
  assert.equal(navVisible({ id: 'bank-inventory' }, false, 'teacher'), false, '盘点还在占侧栏');
});

await test('设置页账号板块已去掉，AI 用量/管理员入口没丢', () => {
  assert.ok(!settingsSrc.includes("card('账号'"), '账号板块还在');
  assert.ok(!settingsSrc.includes("'账号', lite"), '账号卡片变体还在');
  // AI 用量入口在「备课工具」板块：账号板块去掉后功能仍可达
  assert.ok(settingsSrc.includes("'usage'"), 'AI 用量入口整个丢了');
  assert.ok(settingsSrc.indexOf("'usage'") > settingsSrc.indexOf("card('备课工具'"), 'AI 用量入口没归到工具栏');
  assert.ok(!settingsSrc.includes('admin-accounts'), '设置页不再有管理员后台入口');
});

summary();
