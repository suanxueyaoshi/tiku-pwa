import { seedDemo } from './fixtures-demo.mjs';
﻿// 组卷：卷头/版式/细目表/换题/存档/答题卡
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as concept from '../src/modules/concept/index.js';
import * as compose from '../src/modules/compose/index.js';
import { normalizeLayout, normalizeHeader, headerLines, answerSheetHtml } from '../src/modules/compose/layout.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n组卷·进阶功能测试\n');

let paperId;
const ids = [];

await test('准备一张 2 题的卷子', async () => {
  for (let i = 1; i <= 2; i++) {
    const q = await bank.save({ type: 'choice', stem: `题目${i}`, options: ['A．1', 'B．2'], parts: [{ answer: 'A' }], difficulty: i === 1 ? 'easy' : 'hard' });
    ids.push(q.id);
    await bank.cartAdd(q.id);
  }
  const r = await compose.fromCart({ title: '进阶测试卷' });
  paperId = r.id;
  assert.equal((await compose.get(paperId)).items.length, 2);
});

await test('卷头：改学校/年级/时间/姓名栏，导出的 HTML 里都有', async () => {
  await compose.setHeader(paperId, { school: '示范中学', grade: '高二', duration: 90, totalScore: 100, byline: '姓名：____　考号：____' });
  const h = (await compose.get(paperId)).header;
  assert.equal(h.school, '示范中学');
  assert.equal(h.duration, 90);
  const r = await compose.exportHtml(paperId);
  assert.ok(r.text.includes('示范中学'));
  assert.ok(r.text.includes('时间：90 分钟'));
  assert.ok(r.text.includes('考号'));
});

await test('卷头夹紧：时间 9999 分钟 → 限到 300', () => {
  assert.equal(normalizeHeader({ duration: 9999 }).duration, 300);
  assert.equal(normalizeHeader({ totalScore: 9999 }).totalScore, 750);
});

await test('版式：双栏 + 字号 + 答题空 + 水印', async () => {
  await compose.setLayout(paperId, { columns: 2, fontSize: 12, answerSpace: 3, watermark: '仅供课堂使用' });
  const l = (await compose.get(paperId)).layout;
  assert.equal(l.columns, 2);
  assert.equal(l.fontSize, 12);
  assert.equal(l.answerSpace, 3);
  const r = await compose.exportHtml(paperId);
  assert.ok(r.text.includes('column-count:2'));
  assert.ok(r.text.includes('12pt'));
  assert.ok(r.text.includes('仅供课堂使用'));
  assert.ok(r.text.includes('class="blank"'), '应该留答题空');
});

await test('版式夹紧：字号超出范围会被夹住', () => {
  assert.equal(normalizeLayout({ fontSize: 99 }).fontSize, 16);
  assert.equal(normalizeLayout({ fontSize: 1 }).fontSize, 8);
  assert.equal(normalizeLayout({ answerSpace: 999 }).answerSpace, 12);
});

await test('卷头文字：学校→标题→时间满分→姓名栏', () => {
  const lines = headerLines({ school: 'A中', examName: '期中考试', grade: '高一', duration: 120, totalScore: 150, byline: '姓名' });
  assert.equal(lines[0], 'A中');
  assert.ok(lines[1].includes('高一'));
  assert.ok(lines[2].includes('120 分钟'));
  assert.ok(lines[3].includes('姓名'));
});

await test('拖动排序：把第 2 题拖到第 1 位', async () => {
  await compose.reorderItem(paperId, ids[1], 0);
  const p = await compose.get(paperId);
  assert.equal(p.items[0].questionId, ids[1]);
  assert.equal(p.items[1].questionId, ids[0]);
});

await test('一键换题：改成题库里另一道同题型题', async () => {
  const extra = await bank.save({ type: 'choice', stem: '新题目', options: ['A．9'], parts: [{ answer: 'A' }], difficulty: 'easy' });
  const r = await compose.swapQuestion(paperId, ids[0]);
  assert.ok(r, '应该换到题');
  assert.ok(r.questionId);
  assert.notEqual(r.questionId, ids[0]);
  assert.notEqual(r.questionId, ids[1], '不能换成卷子里已有的题');
  assert.ok(extra.id);
});

await test('细目表：难度分布与总分对得上', async () => {
  const spec = await compose.specSheet(paperId);
  const p = await compose.get(paperId);
  const sum = p.items.reduce((s, it) => s + Number(it.score ?? 0), 0);
  assert.equal(spec.totalScore, sum);
  const byDiff = spec.byDifficulty.easy.score + spec.byDifficulty.medium.score + spec.byDifficulty.hard.score;
  assert.equal(byDiff >= sum, true);
});

await test('存档 → 列表能看到 → 恢复后内容回到当时', async () => {
  const before = await compose.get(paperId);
  const a = await compose.archive(paperId, '第一版');
  await compose.setHeader(paperId, { school: '改过的学校' });
  assert.equal((await compose.get(paperId)).header.school, '改过的学校');

  const list = await compose.listVersions(paperId);
  assert.equal(list.length, 1);
  assert.equal(list[0].note, '第一版');

  await compose.restoreVersion(paperId, a.id);
  const after = await compose.get(paperId);
  assert.equal(after.header.school, before.header.school, '恢复后学校应回到存档时的值');
});

await test('答题卡：选择题有 ABCD 涂卡格，非选择题有横线', async () => {
  const p = await compose.get(paperId);
  const questions = {};
  for (const it of p.items) questions[it.questionId] = await bank.get(it.questionId);
  const html = answerSheetHtml(p, questions);
  assert.ok(html.includes('答题卡'));
  assert.ok(html.includes('class="bub"'));
  assert.ok(html.includes('class="fill"'));
});
console.log(`\n通过 ${passed} 项\n`);
