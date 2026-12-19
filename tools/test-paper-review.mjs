import { seedDemo } from './fixtures-demo.mjs';
﻿// 讲评统计：答对率、错误选项分布
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as paper from '../src/modules/paper/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n讲评统计测试\n');

const mk = (name, answers, finishedAt = Date.now()) => data.put('attempt', { paperId: 'p1', studentName: name, answers, finishedAt });

await test('三个人做同一张卷：答对率与错误选项分布', async () => {
  await mk('甲', [
    { questionId: 'q1', answer: 'B', correct: true, auto: true },
    { questionId: 'q2', answer: 'A', correct: false, auto: true },
  ]);
  await mk('乙', [
    { questionId: 'q1', answer: 'C', correct: false, auto: true },
    { questionId: 'q2', answer: '4', correct: true, auto: true },
  ]);
  await mk('丙', [
    { questionId: 'q1', answer: 'C', correct: false, auto: true },
    { questionId: 'q2', answer: '略', correct: null, auto: false },
  ]);

  const st = await paper.attemptStats('p1');
  assert.equal(st.attempts, 3);
  assert.equal(st.students, 3);

  const q1 = st.questions.get('q1');
  assert.equal(q1.answered, 3);
  assert.equal(q1.right, 1);
  assert.equal(q1.wrong, 2);
  assert.equal(q1.rightRate, 33.3);
  assert.equal(q1.options.C, 2, '有 2 个人选了 C');

  const q2 = st.questions.get('q2');
  assert.equal(q2.manual, 1, '待判的那次不算对错');
  assert.equal(q2.rightRate, 50, '分母只算能判的 2 次');
});

await test('最难的题排在最前面', async () => {
  const st = await paper.attemptStats('p1');
  assert.equal(st.ranking[0].questionId, 'q1');
  assert.ok(st.ranking[0].rightRate <= st.ranking[1].rightRate);
});

await test('没交卷的不算', async () => {
  await mk('丁', [{ questionId: 'q1', answer: 'B', correct: true, auto: true }], null);
  const st = await paper.attemptStats('p1');
  assert.equal(st.attempts, 3, '还是 3 次');
});

await test('别的卷子不混进来', async () => {
  await data.put('attempt', { paperId: 'p2', studentName: '戊', answers: [{ questionId: 'q9', answer: 'A', correct: true }], finishedAt: Date.now() });
  const st = await paper.attemptStats('p1');
  assert.equal(st.questions.has('q9'), false);
});

await test('字母解析：多选与乱写都能取', () => {
  assert.deepEqual(paper.lettersOfAnswer('AB'), ['A', 'B']);
  assert.deepEqual(paper.lettersOfAnswer(['a', 'C']), ['A', 'C']);
  assert.deepEqual(paper.lettersOfAnswer('答案是B'), ['B']);
  assert.deepEqual(paper.lettersOfAnswer('4'), []);
});
console.log(`\n通过 ${passed} 项\n`);
