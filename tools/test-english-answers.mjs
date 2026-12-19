// P0-① 英语卷答案/解析回填 + P0-④ 材料元数据 + P0-⑤ 题型字典一致性 回归
// 起因：上层 splitAnswerKey 不认英语的「【答案】」标签，管线内又直接丢弃答案行，
//      于是英语卷的答案彻底丢失；语文管线早有 ansMap/solMap 逐题回填。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { splitPaper } from '../src/modules/importer/index.js';
import { splitEnglishAnswerSection, parseEnglishAnswerLines, backfillEnglishAnswers } from '../src/modules/importer/english-answers.js';
import { typesOf, typeInSchema, normalizeQuestionType, enforceTypeSchema } from '../src/modules/importer/type-schema.js';
import { subjectOptions } from '../src/modules/subject/index.js';

const SYNTH = readFileSync(new URL('./fixtures/英语合成完整卷.txt', import.meta.url), 'utf-8');

console.log('\n英语答案回填 / 题型字典回归\n');

/* ---------------- ① 答案 / 解析 ---------------- */

await test('答案区识别：只认卷末标签，不把题目里夹的「答案：C」当答案区', () => {
  const body = ['1. — Excuse me. ______?', 'A. Yes  B. No', '2. 答案：C 也是题干的一部分'];
  assert.equal(splitEnglishAnswerSection(body).found, false);
  const withKey = [...body, '【答案】', '1. B  2. C'];
  const r = splitEnglishAnswerSection(withKey);
  assert.equal(r.found, true);
  assert.ok(r.bodyLines.includes('2. 答案：C 也是题干的一部分'), '正文不能被腰斩');
  assert.ok(r.keyLines.some((l) => l.includes('1. B  2. C')));
});

await test('紧凑答案：逐题型 / 区间型 / 词答案都能解析', () => {
  const p1 = parseEnglishAnswerLines(['【答案】', '1. B  2. C  3. A  4. D  5. C']);
  assert.equal(p1.ansMap.get('1'), 'B');
  assert.equal(p1.ansMap.get('5'), 'C');

  const p2 = parseEnglishAnswerLines(['【答案】', '1-5 BCDAB']);
  assert.equal(p2.ansMap.get('1'), 'B');
  assert.equal(p2.ansMap.get('5'), 'B');

  const p3 = parseEnglishAnswerLines(['【答案】', '41. Where  42. That  43. At']);
  assert.equal(p3.ansMap.get('41'), 'Where');
  assert.equal(p3.ansMap.get('43'), 'At');
});

await test('解析区：逐题解析 / 【N题详解】/ 范文，且解析行自带答案时顺手补答案', () => {
  const p = parseEnglishAnswerLines([
    '【答案】', '1. B  2. C',
    '【解析】', '1. B。考查情景交际。问路用 Excuse me。', '2. C。考查固定搭配 No wonder。',
    '【3题详解】考查定语从句关系副词 when。',
  ]);
  assert.equal(p.solMap.get('1').includes('考查情景交际'), true);
  assert.equal(p.solMap.get('3'), '考查定语从句关系副词 when。');
  assert.equal(p.ansMap.get('1'), 'B', '解析行开头的字母不该覆盖已有答案');
  assert.equal(p.ansMap.get('3'), undefined, '【N题详解】不带答案时不猜');
});

await test('范文归到书面表达的解析，不塞进答案', () => {
  const p = parseEnglishAnswerLines(['【答案】', 'One possible version:', 'Dear Peter,', 'I like Spring Festival.']);
  const qs = [{ no: '1', type: 'writing', answer: '', solution: '' }];
  const r = backfillEnglishAnswers(qs, p);
  assert.equal(qs[0].answer, '', '写作答案仍可留空');
  assert.ok(qs[0].solution.includes('【范文】') && qs[0].solution.includes('Dear Peter'));
  assert.equal(r.filledSolutions, 1);
});

await test('端到端：合成卷追加答案区后，51 题不变且答案/解析真回填', () => {
  const key = [
    '【答案】',
    '1. B  2. C  3. A  4. D  5. C',
    '【解析】',
    '1. B。考查情景交际。问路用 Excuse me。',
    '2. C。考查固定搭配 No wonder。',
    '【3题详解】考查定语从句关系副词 when。',
  ].join('\n');
  const r = splitPaper(`${SYNTH}\n${key}`, { subject: 'english' });
  assert.equal(r.questions.length, 51, '答案区不能把卷子切坏');
  const byNo = Object.fromEntries(r.questions.map((q) => [String(q.no), q]));
  assert.equal(byNo['1'].answer, 'B');
  assert.equal(byNo['2'].answer, 'C');
  assert.equal(byNo['3'].answer, 'A');
  assert.ok(byNo['1'].solution.includes('考查情景交际'));
  assert.ok(byNo['3'].solution.includes('定语从句'));
  assert.ok(r.warnings.some((w) => w.includes('回填')), '应给出回填提示');
  // 答案区不能被当成篇章正文吸进材料组
  assert.ok(!r.materialGroups.some((m) => m.text.includes('【答案】')));
});

/* ---------------- ④ 材料元数据 ---------------- */

await test('英语材料组有出处（卷名）与导语，作者不瞎编', () => {
  const r = splitPaper(SYNTH, { subject: 'english' });
  assert.ok(r.materialGroups.length >= 2);
  for (const m of r.materialGroups) {
    assert.ok(m.source, `材料 ${m.id} 应有出处`);
    assert.ok(m.lead, `材料 ${m.id} 应有导语`);
    assert.equal(m.author, '', '英语篇章不署作者时留空');
    assert.ok(m.lineStart >= 0, '材料应记录原文起始行');
  }
});

/* ---------------- ⑤ 题型—学科一致性 ---------------- */

await test('切题器真实产出的题型都在本学科字典内', () => {
  for (const [file, subject] of [
    ['英语合成完整卷.txt', 'english'],
    ['英语春考2025.txt', 'english'],
  ]) {
    const r = splitPaper(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'), { subject });
    for (const q of r.questions) {
      assert.ok(typeInSchema(q.type, q.subject), `第 ${q.no} 题题型「${q.type}」不在 ${subject} 字典内`);
    }
  }
});

await test('短文改错能产出 correction（此前字典声明了但无分支）', () => {
  const r = splitPaper([
    '一、短文改错：本题共10小题，每小题1分。',
    '1. The story is about a boy who 1. ___ (go) to school by bus.',
    '2. He usually 2. ___ (get) up early.',
  ].join('\n'), { subject: 'english' });
  assert.ok(r.questions.length > 0);
  assert.ok(r.questions.every((q) => typeInSchema(q.type, 'english')));
});

await test('越界题型：落到「其它」并把原值保真到 typeRaw，绝不静默改写', () => {
  assert.equal(typeInSchema('short', 'chinese'), true, '语文 short 已补进字典');
  assert.equal(typeInSchema('fill', 'english'), true, '英语 fill 已补进字典');
  assert.equal(typeInSchema('dialogue', 'english'), true, '英语 dialogue 已补进字典');
  const n = normalizeQuestionType('someWeirdType', 'english');
  assert.equal(n.ok, false);
  assert.equal(n.type, 'other');
  assert.equal(n.typeRaw, 'someWeirdType');
  const qs = [{ no: '1', subject: 'english', type: 'weird' }, { no: '2', subject: 'english', type: 'choice' }];
  const rep = enforceTypeSchema(qs, 'english');
  assert.equal(rep.checked, 2);
  assert.equal(rep.offSchema, 1);
  assert.equal(qs[0].typeRaw, 'weird');
  assert.equal(qs[1].type, 'choice', '合法题型绝不能被动');
});

await test('三科字典都含 other 兜底，且下拉不会选不中当前题型', () => {
  for (const { id } of subjectOptions({ includeUnclassified: true })) {
    assert.ok(typesOf(id).other, `${id} 应有 other 兜底`);
  }
});
