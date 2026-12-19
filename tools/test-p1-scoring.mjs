// P1-⑥ 回归：评分规则显式建模（多空按空计分 / 多选漏选给部分分）
import assert from 'node:assert/strict';
import { test, openFresh } from './lib/harness.mjs';
import * as auth from '../src/modules/auth/index.js';
import * as practice from '../src/modules/practice/index.js';
import * as compose from '../src/modules/compose/index.js';
import {
  scoringRuleFor, gradeByRule, describeRule, countBlanks, withScoring, MODES,
} from '../src/modules/practice/scoring-rules.js';

console.log('\nP1 评分规则显式建模回归\n');

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

/* ---------------- 规则对象 ---------------- */

await test('⑥ 四种模式按题型判定，规则是独立数据不塞题干', () => {
  assert.equal(scoringRuleFor({ type: 'choice' }).mode, MODES.ALL);
  assert.equal(scoringRuleFor({ type: 'multi' }).mode, MODES.PARTIAL_MULTI);
  assert.equal(scoringRuleFor({ type: 'solve' }).mode, MODES.SUBJECTIVE);
  assert.equal(scoringRuleFor({ type: 'writing' }).auto, false);
  const blank = scoringRuleFor({ type: 'grammar', stem: 'He ___ (go) there and ___ (be) happy.', answer: 'went\nwas' }, { score: 6 });
  assert.equal(blank.mode, MODES.PER_BLANK);
  assert.equal(blank.blankCount, 2);
  assert.equal(blank.creditPerBlank, 3);
  assert.equal(countBlanks({ stem: '___ ___ ___' }), 3);
  assert.equal(countBlanks({ blanks: 5 }), 5);
});

await test('⑥ describeRule 说人话，多空不靠题干里手写说明', () => {
  const r = scoringRuleFor({ type: 'grammar', stem: '___ ___', answer: 'a\nb' }, { score: 4 });
  const s = describeRule(r);
  assert.ok(s.includes('按空计分') && s.includes('每空 2 分'));
  assert.ok(describeRule(scoringRuleFor({ type: 'multi' })).includes('漏选'));
  assert.ok(describeRule(scoringRuleFor({ type: 'solve' })).includes('人工判'));
});

await test('⑥ 多空按空给分：答对一半就给一半，逐空明细可讲评', () => {
  const q = { type: 'grammar', stem: 'He ___ (go) there and ___ (be) happy.', answer: 'went\nwas' };
  const rule = scoringRuleFor(q, { score: 4 });
  const full = gradeByRule(rule, 'went\nwas', 'went\nwas');
  assert.equal(full.score, 4);
  assert.equal(full.ratio, 1);
  const half = gradeByRule(rule, 'went\nwas', 'went\nis');
  assert.equal(half.score, 2);
  assert.equal(half.ratio, 0.5);
  assert.equal(half.detail[0].ok, true);
  assert.equal(half.detail[1].ok, false);
  assert.equal(gradeByRule(rule, 'a|b\nc', 'a\nc').score, 4, '一空多答案写法用 | 也算对');
});

await test('⑥ 多选：错选 0、漏选给一半、全对满分（沿用用户已定口径）', () => {
  const rule = scoringRuleFor({ type: 'multi' }, { score: 5 });
  assert.equal(gradeByRule(rule, 'ABC', 'ABC').score, 5);
  assert.equal(gradeByRule(rule, 'ABC', 'AB').score, 2.5, '少选给一半');
  assert.equal(gradeByRule(rule, 'ABC', 'ABD').score, 0, '错选不给分');
  assert.equal(gradeByRule(rule, 'ABC', '').score, 0);
  assert.equal(practice.gradeMulti({ parts: [{ answer: 'ABC' }] }, ['A', 'B']).ratio, 0.5);
});

await test('⑥ 主观题不自动给分；单空老口径不变', () => {
  const s = gradeByRule(scoringRuleFor({ type: 'solve' }, { score: 10 }), '略', '随便写');
  assert.equal(s.auto, false);
  assert.equal(s.score, 0);
  assert.equal(practice.gradeQuestion({ type: 'fill', parts: [{ answer: '1/2' }] }, '１／２').correct, true);
  assert.equal(practice.gradeQuestion({ type: 'fill', parts: [{ answer: '' }] }, 'x').auto, false);
});

await test('⑥ practice.gradeQuestion 只在确实多空时按空计分', () => {
  const q = { type: 'fill', stem: '___ ___', parts: [{ answer: 'a\nb' }] };
  const r = practice.gradeQuestion(q, 'a\nc');
  assert.equal(r.ratio, 0.5);
  assert.equal(r.scoring.mode, MODES.PER_BLANK);
  assert.ok(r.detail.length === 2);
  const one = practice.gradeQuestion({ type: 'fill', stem: '求 x', parts: [{ answer: '1' }] }, '1');
  assert.equal(one.ratio, 1);
  assert.equal(one.scoring, undefined, '单空不必挂多空规则，行为与以前一致');
});

await test('⑥ 组卷能读到规则并挂到条目上，改总分时同步每空分值', async () => {
  const item = { score: 6, type: 'grammar' };
  const q = { type: 'grammar', stem: '___ ___', answer: 'a\nb' };
  assert.equal(compose.itemScoring(item, q).mode, MODES.PER_BLANK);
  assert.ok(compose.scoringNote(item, q).includes('按空计分'));
  const attached = withScoring(item, q);
  assert.equal(attached.scoring.creditPerBlank, 3);

  const { id } = await compose.create({ title: '评分规则测试卷', items: [{ ...attached, questionId: 'q1', order: 1 }] });
  await compose.setScore(id, 'q1', 8);
  const p = await compose.get(id);
  assert.equal(p.items[0].score, 8);
  assert.equal(p.items[0].scoring.points, 8);
  assert.equal(p.items[0].scoring.creditPerBlank, 4, '每空分值跟着总分走，别留过期规则');
});

/* ---------------- 真实作答存档 ---------------- */

await test('⑥ 一次作答把用到的评分规则存档，讲评能解释为什么给这几分', async () => {
  const { id } = await practice.startAttempt({ title: '评分规则测试' });
  const q = { id: 'q-blank', type: 'fill', stem: '___ ___', parts: [{ answer: 'a\nb' }] };
  const r = await practice.answerQuestion(id, q, 'a\nc', 6);
  assert.equal(r.ratio, 0.5);
  assert.equal(r.score, 3);
  const a = await practice.getAttempt(id);
  assert.equal(a.answers[0].scoring.mode, MODES.PER_BLANK);
  assert.equal(a.answers[0].scoring.blankCount, 2);
  assert.equal(a.answers[0].score, 3);
});
