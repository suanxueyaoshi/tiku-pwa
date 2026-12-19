// 今日计划取数薄壳：真登录学生、真作答、真算掌握度。
// 只证明「接得上」，不依赖题库里有题（抽不到题要如实说，不许编）。
import assert from 'node:assert/strict';
import { test, openFresh, summary } from './lib/harness.mjs';
import * as auth from '../src/modules/auth/index.js';
import * as klass from '../src/modules/class/index.js';
import * as concept from '../src/modules/concept/index.js';
import * as practice from '../src/modules/practice/index.js';
import * as studyPlan from '../src/modules/study-plan/index.js';

await openFresh({ seed: true, login: { account: '13800000001', password: 'zhang12345' } });
await concept.seed('math').catch(() => null);

const { id: cid } = await klass.create({ name: '计划测试班', grade: '高一' });
await klass.addMembersText(cid, '张三,001');
const cls = await klass.get(cid);
const member = (cls.members ?? [])[0];
assert.ok(member?.studentId, '班里要有学生');

await auth.loginStudent({ joinCode: cls.joinCode, studentId: member.studentId });

// 只做同一个知识点的 5 道错题：制造一个「样本够、掌握度低」的弱项
const targets = await concept.list({ subject: 'math' });
const target = targets[0];
for (let i = 0; i < 5; i++) {
  const { id } = await practice.startAttempt({ source: 'drill', title: `计划-${i}` });
  await practice.answerQuestion(id, {
    id: `plan-q-${i}`,
    type: 'choice',
    options: ['A. 1', 'B. 2'],
    parts: [{ answer: 'A' }],
    conceptIds: [target.id],
  }, 'B', 5, { durationMs: 3000, confidence: 'guess' });
}

const plan = await studyPlan.planForStudent({ timeBudgetMin: 30 });

await test('学生能拿到一份计划，带总时长和说明', () => {
  assert.equal(plan.ok, true);
  assert.ok(plan.budgetMin >= 5);
  assert.equal(typeof plan.totalMinutes, 'number');
  assert.ok(plan.hint.length > 0);
  assert.equal(plan.attempts, 5);
});

await test('最弱知识点被排进计划，理由写清答对率', () => {
  const weak = plan.items.find((x) => x.kind === 'weak');
  assert.ok(weak, '做了 5 道错题，应该出现补弱项');
  assert.equal(weak.conceptId, target.id);
  assert.match(weak.reason, /答对 0%/);
  assert.ok(Array.isArray(weak.questionIds), '题号字段必须在');
});

await test('题库里抽不到题时如实说明，不编题号', () => {
  const weak = plan.items.find((x) => x.kind === 'weak');
  if (weak && weak.questionIds.length === 0) {
    assert.match(weak.reason, /题还不够/);
  }
});

await test('计划里的题号都能在题库找到（有题时）', async () => {
  const ids = [...new Set(plan.items.flatMap((x) => x.questionIds ?? []))];
  for (const qid of ids) {
    const q = await (await import('../src/modules/bank/index.js')).get(qid).catch(() => null);
    assert.ok(q, `计划给了不存在的题号：${qid}`);
  }
});

summary();
