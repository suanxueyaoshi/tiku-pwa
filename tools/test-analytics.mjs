import assert from 'node:assert/strict';
import { summarize, byQuestion, byStudent, daily, hardest } from '../src/modules/analytics/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log('\nanalytics 聚合测试\n');

const A = (name, answers, got, total, at = Date.now()) => ({
  studentName: name, answers, gotScore: got, totalScore: total, finishedAt: at, createdAt: at,
});
const ans = (qid, correct, auto = true, score = 5) => ({ questionId: qid, correct, auto, score, maxScore: 5 });

const attempts = [
  A('小明', [ans('q1', true), ans('q2', false)], 5, 10),
  A('小红', [ans('q1', true), ans('q2', false)], 5, 10),
  A('小刚', [ans('q1', false), ans('q2', null, false)], 0, 10),
];

await test('总览：次数/学生数/平均分/得分率', () => {
  const o = summarize(attempts);
  assert.equal(o.attempts, 3);
  assert.equal(o.students, 3);
  assert.equal(o.avgScore, 3.3);
  assert.equal(o.answers, 6);
  assert.equal(o.right, 2);
  assert.equal(o.wrong, 3);
  assert.equal(o.manual, 1);
});

await test('按题目：答对率只看"能自动判的"', () => {
  const qs = byQuestion(attempts, { q1: { stem: '题一' }, q2: { stem: '题二' } });
  const q1 = qs.find((x) => x.questionId === 'q1');
  const q2 = qs.find((x) => x.questionId === 'q2');
  assert.equal(q1.rightRate, 66.7, 'q1 三次两对');
  assert.equal(q2.answered, 3);
  assert.equal(q2.manual, 1);
  assert.equal(q2.rightRate, 0, 'q2 能判的两次全错');
});

await test('按学生：平均分与错题数', () => {
  const st = byStudent(attempts);
  assert.equal(st.length, 3);
  const ming = st.find((x) => x.name === '小明');
  assert.equal(ming.avgScore, 5);
  assert.equal(ming.wrong, 1);
});

await test('按天：返回固定天数，未来补 0', () => {
  const d = daily(attempts, 7);
  assert.equal(d.length, 7);
  assert.equal(d[6].count, 3, '今天的记录应落在最后一格');
  assert.ok(d.slice(0, 6).every((x) => x.count === 0));
});

await test('最难的题：按答对率升序，取前 N', () => {
  const qs = byQuestion(attempts, {});
  const h = hardest(qs, 1);
  assert.equal(h.length, 1);
  assert.equal(h[0].rightRate, 0);
});

await test('没答过的题不会被算成"最难"', () => {
  const qs = byQuestion([], { q1: { stem: 'x' } });
  assert.equal(qs.length, 0);
});
console.log(`\n通过 ${passed} 项\n`);
