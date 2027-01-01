import { seedDemo } from './fixtures-demo.mjs';
// student 模块端到端：老师出卷 学生判分
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as klass from '../src/modules/class/index.js';
import * as student from '../src/modules/student/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ${name}`); }
  catch (e) { console.error(`  ${name}\n    ${e.message}`); process.exitCode = 1; }
}
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\nstudent 模块测试\n');

let paperId;
let studentId;
let joinCode;
await test('准备：老师组一张卷 选择 + 1 填空', async () => {
  const a = await bank.save({ type: 'choice', stem: '1+1=?', options: ['A', 'B'], parts: [{ answer: 'B' }] });
  const b = await bank.save({ type: 'fill', stem: '2+2=?', parts: [{ answer: '4' }] });
  // 学生端只能使用教师明确共享的题目与试卷；测试必须通过真实学生登录链路。
  await data.put('question', { id: a.id, visibility: 'school' });
  await data.put('question', { id: b.id, visibility: 'school' });
  await bank.cartAdd(a.id); await bank.cartAdd(b.id);
  const r = await compose.fromCart({ title: '小测' });
  paperId = r.id;
  await data.put('paper', { id: paperId, visibility: 'school' });
  const created = await klass.create({ name: '学生测试班', grade: '测试' });
  await klass.addMembersText(created.id, '测试学生');
  const cls = await klass.get(created.id);
  studentId = cls.members[0].studentId;
  joinCode = cls.joinCode;
  assert.ok(paperId && studentId && joinCode);
});

await auth.logout();
await auth.loginStudent({ joinCode, studentId });

let attemptId;
await test('学生开卷：拿到题目，但**看不到答*', async () => {
  const d = await student.begin(paperId);
  attemptId = d.attemptId;
  assert.equal(d.items.length, 2);
  for (const it of d.items) {
    assert.equal(it.question.parts[0].answer, undefined, '题目里不该带答案');
  }
});

await test('学生答题：一题一题交，自动判', async () => {
  const d = await student.begin(paperId);
  const r1 = await student.answer(d.attemptId, d.items[0], 'B');
  assert.equal(r1.correct, true);
  const r2 = await student.answer(d.attemptId, d.items[1], '5');
  assert.equal(r2.correct, false);
});

await test('交卷：总分、对错数都对', async () => {
  const d = await student.begin(paperId);
  await student.answer(d.attemptId, d.items[0], 'B');
  await student.answer(d.attemptId, d.items[1], '4');
  const r = await student.finish(d.attemptId);
  assert.equal(r.right, 2);
  assert.equal(r.wrong, 0);
  assert.equal(r.gotScore, 10);
  assert.equal(r.attempt.finishedAt > 0, true);
});

await test('历史：能查到自己的作答记', async () => {
  const list = await student.myHistory();
  assert.ok(list.length >= 3);
});

await test('未登录不能做', async () => {
  await auth.logout();
  await assert.rejects(() => student.begin(paperId), (e) => e.code === 'E_AUTH');
});
console.log(`\n通过 ${passed} 项\n`);

