// 掌握度加权回归：时间衰减 + 样本置信度。
// 铁律：rate 仍保留原始值（旧页面/旧测试不坏）；加权值另存 weightedRate。
import assert from 'node:assert/strict';
import { test, summary } from './lib/harness.mjs';
import { buildGraph } from '../src/modules/concept/graph.js';
import {
  masteryFromAttempts, masteryRate, masteryText, masteryMapToRates,
} from '../src/modules/concept/mastery.js';

const DAY = 24 * 60 * 60 * 1000;
const graph = buildGraph(
  [{ id: 'a', name: '函数' }, { id: 'b', name: '单调性' }],
  [{ from: 'a', to: 'b', type: 'prereq' }],
);

await test('旧的错 + 新的对：加权掌握度高于原始答对率', () => {
  const now = 1_000 * DAY;
  const attempts = [
    { id: 't-old', createdAt: now - 60 * DAY, answers: [{ questionId: 'q1', conceptIds: ['b'], correct: false }] },
    { id: 't-new', createdAt: now, answers: [{ questionId: 'q2', conceptIds: ['b'], correct: true }] },
  ];
  const m = masteryFromAttempts(attempts, graph, { now, halfLifeDays: 30 });
  const rec = m.get('b');
  assert.equal(rec.rate, 0.5, '原始答对率仍是 1/2');
  assert.ok(rec.weightedRate > 0.7, `新记录权重大，加权值应明显高于 0.5，实际 ${rec.weightedRate}`);
  assert.equal(rec.samples, 2);
  assert.equal(rec.lowSample, true, '只答 2 题，样本不足');
  assert.ok(rec.lastAt > 0);
});

await test('没有时间戳的老数据：加权值与原始值一致，不误伤', () => {
  const attempts = [
    { id: 't1', answers: [{ questionId: 'q1', conceptIds: ['b'], correct: true }] },
    { id: 't2', answers: [{ questionId: 'q2', conceptIds: ['b'], correct: false }] },
  ];
  const m = masteryFromAttempts(attempts, graph);
  const rec = m.get('b');
  assert.equal(rec.rate, 0.5);
  assert.equal(rec.weightedRate, 0.5);
});

await test('样本够了就不再标「样本不足」', () => {
  const answers = Array.from({ length: 5 }, (_, i) => ({
    questionId: `q${i}`, conceptIds: ['b'], correct: true,
  }));
  const m = masteryFromAttempts([{ id: 't', answers }], graph);
  assert.equal(m.get('b').samples, 5);
  assert.equal(m.get('b').lowSample, false);
});

await test('难度参与权重：难题做对更有说服力，易题做错更该警惕', () => {
  const hard = masteryFromAttempts([
    { id: 'hard', answers: [
      { questionId: 'qh', conceptIds: ['b'], correct: true },
      { questionId: 'qh2', conceptIds: ['b'], correct: false },
    ] },
  ], graph, { questionMap: { qh: { difficulty: 'hard' }, qh2: { difficulty: 'hard' } } });
  assert.ok(hard.get('b').weightedRate > 0.5, '难题对 + 难题错，应略偏向「会了」');

  const easy = masteryFromAttempts([
    { id: 'easy', answers: [
      { questionId: 'qe', conceptIds: ['b'], correct: true },
      { questionId: 'qe2', conceptIds: ['b'], correct: false },
    ] },
  ], graph, { questionMap: { qe: { difficulty: 'easy' }, qe2: { difficulty: 'easy' } } });
  assert.ok(easy.get('b').weightedRate < 0.5, '易题对 + 易题错，应略偏向「还不会」');
});

await test('文案在样本不足时说清楚，不拿 2 题下结论', () => {
  assert.match(masteryText({ rate: 0.5, weightedRate: 0.8, answered: 2, samples: 2, lowSample: true }), /样本不足/);
  assert.match(masteryText({ rate: 0.667, answered: 3, manual: 1 }), /67%/);
});

await test('给 recommend 的映射用加权值', () => {
  const now = 1_000 * DAY;
  const m = masteryFromAttempts([
    { id: 'old', createdAt: now - 90 * DAY, answers: [{ questionId: 'q1', conceptIds: ['b'], correct: false }] },
    { id: 'new', createdAt: now, answers: [{ questionId: 'q2', conceptIds: ['b'], correct: true }] },
  ], graph, { now, halfLifeDays: 30 });
  assert.equal(masteryRate(m.get('b')), m.get('b').weightedRate);
  const rates = masteryMapToRates(m);
  assert.equal(rates.b, m.get('b').weightedRate);
});

await test('待判题不计入分母，也不拉低加权值', () => {
  const m = masteryFromAttempts([{
    id: 't',
    answers: [
      { questionId: 'q1', conceptIds: ['b'], correct: true },
      { questionId: 'q2', conceptIds: ['b'], correct: null },
    ],
  }], graph);
  const rec = m.get('b');
  assert.equal(rec.answered, 2);
  assert.equal(rec.manual, 1);
  assert.equal(rec.samples, 1);
  assert.equal(rec.weightedRate, 1);
});

summary();
