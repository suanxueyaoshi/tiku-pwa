import { seedDemo } from './fixtures-demo.mjs';
﻿import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as practice from '../src/modules/practice/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\npractice 判分测试\n');

const mk = (type, answer) => ({ id: 'q_' + type + '_' + Math.random().toString(36).slice(2, 6), type, parts: [{ answer }] });

await test('单选：字母对、大小写都对', () => {
  const q = mk('choice', 'C');
  assert.equal(practice.gradeQuestion(q, 'C').correct, true);
  assert.equal(practice.gradeQuestion(q, 'c').correct, true);
  assert.equal(practice.gradeQuestion(q, 'B').correct, false);
});

await test('多选：全对满分、少选一半、错选 0 分', () => {
  const q = mk('multi', 'ABC');
  assert.equal(practice.gradeQuestion(q, ['A', 'B', 'C']).ratio, 1);
  const half = practice.gradeQuestion(q, ['A', 'B']);
  assert.equal(half.ratio, 0.5);
  assert.equal(half.correct, false);
  assert.equal(practice.gradeQuestion(q, ['A', 'D']).ratio, 0);
});

await test('判断：√ 等于"对"', () => {
  const q = mk('judge', '对');
  assert.equal(practice.gradeQuestion(q, '√').correct, true);
  assert.equal(practice.gradeQuestion(q, '错').correct, false);
});

await test('填空：全角、空格、分数写法都能容错', () => {
  const q = mk('fill', '1/2');
  assert.equal(practice.gradeQuestion(q, '１／２').correct, true);
  assert.equal(practice.gradeQuestion(q, ' 1 / 2 ').correct, true);
  assert.equal(practice.gradeQuestion(q, '\\frac{1}{2}').correct, true);
  assert.equal(practice.gradeQuestion(q, '1/3').correct, false);
});

await test('填空：多个可接受答案（1或-1）', () => {
  const q = mk('fill', '1或-1');
  assert.equal(practice.gradeQuestion(q, '-1').correct, true);
  assert.equal(practice.gradeQuestion(q, '1').correct, true);
  assert.equal(practice.gradeQuestion(q, '2').correct, false);
});

await test('没有标准答案 / 解答题 → 标"待人工"，不给假分', () => {
  assert.equal(practice.gradeQuestion(mk('fill', ''), 'x').auto, false);
  assert.equal(practice.gradeQuestion(mk('solve', '略'), '随便写').auto, false);
});

await test('一次作答：答一题记一题，交卷算出总分', async () => {
  const { id } = await practice.startAttempt({ title: '测试作答', studentName: '张小明' });
  const q1 = mk('choice', 'A');
  const q2 = mk('fill', '4');
  await practice.answerQuestion(id, q1, 'A', 5);
  await practice.answerQuestion(id, q2, '5', 5);
  const r = await practice.submitAttempt(id, { maxTotal: 10 });
  assert.equal(r.gotScore, 5, '对一题得 5 分');
  assert.equal(r.totalScore, 10);
  assert.equal(r.right, 1);
  assert.equal(r.wrong, 1);
});

await test('交卷后不能再改答案', async () => {
  const { id } = await practice.startAttempt({});
  await practice.submitAttempt(id);
  await assert.rejects(() => practice.answerQuestion(id, mk('fill', '1'), '1', 5), (e) => e.code === 'E_CONFLICT');
});

await test('真实题目：从题库取题来判分', async () => {
  const { id: qid } = await bank.save({
    type: 'choice', stem: '下列正确的是', options: ['A．甲', 'B．乙'], parts: [{ answer: 'B' }],
  });
  const q = await bank.get(qid);
  assert.equal(practice.gradeQuestion(q, 'B').correct, true);
});
console.log(`\n通过 ${passed} 项\n`);
