// 今日计划回归：作业优先、到期复习、最弱知识点、按时间预算裁剪。
// 铁律：每条都要有「为什么」；作业不因预算被裁掉；样本不足不硬推。
import assert from 'node:assert/strict';
import { test, summary } from './lib/harness.mjs';
import { buildPlan } from '../src/modules/study-plan/index.js';

const names = new Map([['c1', '函数单调性'], ['c2', '椭圆'], ['c3', '导数']]);

const mastery = new Map([
  ['c1', { samples: 8, weightedRate: 0.3, lowSample: false }],
  ['c2', { samples: 6, weightedRate: 0.55, lowSample: false }],
  ['c3', { samples: 2, weightedRate: 0.1, lowSample: true }],
]);

const due = Array.from({ length: 8 }, (_, i) => ({ questionId: `r${i}` }));

await test('作业排第一，复习跟上，最弱知识点补一补', () => {
  const plan = buildPlan({
    due,
    assignments: [{ id: 'a1', title: '周末卷', dueAt: Date.now() + 2 * 86400000, items: [{}, {}, {}, {}, {}] }],
    mastery,
    names,
    timeBudgetMin: 45,
    minutesPerQuestion: 3,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.items[0].kind, 'assignment', '作业必须排第一');
  assert.equal(plan.items[0].assignmentId, 'a1');
  assert.match(plan.items[0].reason, /截止/);
  assert.equal(plan.items[1].kind, 'review');
  assert.ok(plan.items[1].questionIds.length > 0);
  assert.match(plan.items[1].reason, /遗忘曲线/);
  const weak = plan.items.find((x) => x.kind === 'weak');
  assert.ok(weak, '样本够的薄弱点要出现');
  assert.equal(weak.conceptId, 'c1', '最弱的排前面');
  assert.match(weak.reason, /答对 30%/);
  assert.ok(plan.totalMinutes <= plan.budgetMin + 40, '除作业外不应大幅超预算');
});

await test('时间预算小：复习被裁到刚好做得完，弱项让路', () => {
  const plan = buildPlan({
    due,
    assignments: [],
    mastery,
    names,
    timeBudgetMin: 9,
    minutesPerQuestion: 3,
  });
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].kind, 'review');
  assert.equal(plan.items[0].count, 3, '9 分钟只能排 3 题');
  assert.equal(plan.totalMinutes, 9);
  assert.match(plan.items[0].reason, /先挑 3 题/);
});

await test('样本不足的薄弱点不硬推', () => {
  const onlyLow = new Map([['c3', { samples: 2, weightedRate: 0.1, lowSample: true }]]);
  const plan = buildPlan({ due: [], assignments: [], mastery: onlyLow, names, timeBudgetMin: 20 });
  assert.equal(plan.items.length, 0);
  assert.match(plan.hint, /没有够样本的薄弱点/);
});

await test('作业不因预算被裁掉：做不完也要先看到', () => {
  const big = Array.from({ length: 20 }, () => ({}));
  const plan = buildPlan({
    due,
    assignments: [{ id: 'a2', title: '大卷', items: big }],
    mastery,
    names,
    timeBudgetMin: 10,
    minutesPerQuestion: 3,
  });
  assert.equal(plan.items[0].kind, 'assignment');
  assert.equal(plan.items[0].count, 20);
  assert.ok(plan.totalMinutes >= 40, '作业按整卷估时，不被预算砍');
});

await test('完全没有记录：先说摸底，不硬凑计划', () => {
  const plan = buildPlan({ due: [], assignments: [], mastery: new Map(), names: new Map(), timeBudgetMin: 20 });
  assert.equal(plan.items.length, 0);
  assert.match(plan.hint, /摸底/);
});

await test('每条推荐都必须带理由，不能只说「练这个」', () => {
  const plan = buildPlan({
    due: due.slice(0, 2),
    assignments: [{ id: 'a3', title: '小卷', items: [{}, {}] }],
    mastery,
    names,
    timeBudgetMin: 20,
  });
  for (const it of plan.items) {
    assert.ok(it.reason && it.reason.length >= 6, `${it.kind} 缺理由`);
  }
});

await test('知识点没有名字时退回 id，不显示 undefined', () => {
  const plan = buildPlan({
    due: [],
    assignments: [],
    mastery: new Map([['unknown', { samples: 9, weightedRate: 0.2, lowSample: false }]]),
    names: new Map(),
    timeBudgetMin: 20,
  });
  assert.equal(plan.items[0].title, '补弱：unknown');
  assert.ok(!JSON.stringify(plan.items).includes('undefined'));
});

summary();
