// 作答信号回归：用时 / 自评把握 / 错因。
// 铁律：可选、可补记、脏数据丢掉；绝不能借补记改答案或对错。
import assert from 'node:assert/strict';
import { test, openFresh, summary } from './lib/harness.mjs';
import * as practice from '../src/modules/practice/index.js';

await openFresh({ seed: true, login: { account: '13800000001', password: 'zhang12345' } });

const baseQ = {
  id: 'q-signal-1',
  type: 'choice',
  options: ['A. 1', 'B. 2'],
  parts: [{ answer: 'A', score: 5 }],
  conceptIds: ['c1'],
  difficulty: 'hard',
};

await test('作答记用时/把握/错因，旧调用仍然可用', async () => {
  const { id } = await practice.startAttempt({ source: 'drill', title: '信号测试' });
  await practice.answerQuestion(id, baseQ, 'B', 5, { durationMs: 4200.7, confidence: 'unsure', errorCause: 'calc' });
  const a = await practice.getAttempt(id);
  const ans = a.answers.find((x) => x.questionId === baseQ.id);
  assert.equal(ans.durationMs, 4201, '用时四舍五入到毫秒');
  assert.equal(ans.confidence, 'unsure');
  assert.equal(ans.errorCause, 'calc');
  assert.equal(ans.correct, false);
  assert.ok(ans.at > 0, '作答要留时间戳，掌握度衰减靠它');
  assert.ok(a.startedAt > 0, '整轮开始时间要留');

  // 旧写法：第 5 个参数不传也能答
  await practice.answerQuestion(id, { ...baseQ, id: 'q-signal-2' }, 'A', 5);
  const b = await practice.getAttempt(id);
  const ans2 = b.answers.find((x) => x.questionId === 'q-signal-2');
  assert.equal(ans2.correct, true);
  assert.equal(ans2.confidence, undefined);
  assert.equal(ans2.errorCause, undefined);
});

await test('脏信号被丢掉，不写进记录', async () => {
  const { id } = await practice.startAttempt({ source: 'drill' });
  await practice.answerQuestion(id, { ...baseQ, id: 'q-signal-3' }, 'A', 5, {
    durationMs: -5, confidence: 'boss', errorCause: 'mood',
  });
  const a = await practice.getAttempt(id);
  const ans = a.answers[0];
  assert.equal(ans.durationMs, undefined, '负数用时不要');
  assert.equal(ans.confidence, undefined, '不认识的把握不要');
  assert.equal(ans.errorCause, undefined, '不认识的错因不要');
});

await test('超长用时封顶，不把挂机当学习', async () => {
  assert.equal(practice.sanitizeSignals({ durationMs: 99 * 60 * 60 * 1000 }).durationMs, 6 * 60 * 60 * 1000);
});

await test('答完可补记把握/错因，且改不了答案与对错', async () => {
  const { id } = await practice.startAttempt({ source: 'drill' });
  await practice.answerQuestion(id, { ...baseQ, id: 'q-signal-4' }, 'B', 5);
  await practice.tagAnswer(id, 'q-signal-4', {
    confidence: 'sure', errorCause: 'read', answer: 'A', correct: true,
  });
  const a = await practice.getAttempt(id);
  const ans = a.answers[0];
  assert.equal(ans.confidence, 'sure');
  assert.equal(ans.errorCause, 'read');
  assert.equal(ans.answer, 'B', '补记不许改答案');
  assert.equal(ans.correct, false, '补记不许改对错');
});

await test('补记不存在的题要报错，不静默吞掉', async () => {
  const { id } = await practice.startAttempt({ source: 'drill' });
  await assert.rejects(() => practice.tagAnswer(id, 'not-in-attempt', { confidence: 'sure' }), /没有这道题/);
});

summary();
