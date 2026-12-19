import { seedDemo } from './fixtures-demo.mjs';
// assignment 测试：布置 → 学生做 → 交 → 老师看
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as klass from '../src/modules/class/index.js';
import * as assignment from '../src/modules/assignment/index.js';
import * as student from '../src/modules/student/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\nassignment 测试\n');

let paperId, classId, aid, studentId;

async function asTeacher() {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
}
async function asStudent() {
  const cls = await klass.get(classId);
  await auth.logout();
  await auth.loginStudent({ joinCode: cls.joinCode, studentId });
}

await test('准备：一张卷 + 一个班 + 一名学生', async () => {
  const a = await bank.save({ type: 'choice', stem: '1+1=?', options: ['A．1', 'B．2'], parts: [{ answer: 'B' }] });
  const b = await bank.save({ type: 'fill', stem: '2+2=?', parts: [{ answer: '4' }] });
  await bank.cartAdd(a.id);
  await bank.cartAdd(b.id);
  const r = await compose.fromCart({ title: '小测' });
  paperId = r.id;

  const c = await klass.create({ name: '高一(1)班', grade: '高一' });
  classId = c.id;
  await klass.addMembersText(classId, '测试学生');
  const cls = await klass.get(classId);
  studentId = (cls.members ?? []).find((m) => m.name === '测试学生').studentId;
  assert.ok(paperId && classId && studentId);
});

await test('老师布置作业', async () => {
  const r = await assignment.create({ paperId, classIds: [classId], note: '明天讲' });
  aid = r.id;
  const a = await assignment.get(aid);
  assert.equal(a.paperId, paperId);
  assert.equal(a.questionCount, 2);
  assert.equal(a.closed, false);
});

await test('学生能看到布置给本班的作业', async () => {
  await asStudent();
  const list = await assignment.listForStudent();
  assert.equal(list.length, 1, '学生应该看到这份作业');
  assert.equal(list[0].id, aid);
  await asTeacher();
});

await test('学生交卷后挂到作业上，老师能看到分数', async () => {
  await asStudent();
  const d = await assignment.beginForStudent(aid);
  assert.equal(d.items[0].answer, undefined, '学生看不到答案');
  await assignment.answerForStudent(aid, d.attemptId, 0, 'B');
  await assignment.answerForStudent(aid, d.attemptId, 1, '4');
  await assignment.submitForStudent(aid, d.attemptId);
  await asTeacher();

  const subs = await assignment.submissions(aid);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].score, 10);
  assert.equal(subs[0].studentName, '测试学生');
});

await test('没交卷不能算交了', async () => {
  await asStudent();
  const d = await assignment.beginForStudent(aid);
  await assert.rejects(() => assignment.submit(aid, d.attemptId), (e) => e.code === 'E_CONFLICT');
  await asTeacher();
});
await test('收回作业后：学生看不到、也交不了', async () => {
  await assignment.close(aid);
  await asStudent();
  assert.equal((await assignment.listForStudent()).length, 0);
  await assert.rejects(() => assignment.beginForStudent(aid), (e) => e.code === 'E_CONFLICT');
  await asTeacher();
});

await test('概况：应交 1 人、已交 1 人、平均 10 分', async () => {
  const st = await assignment.stats(aid);
  assert.equal(st.expected, 1);
  assert.equal(st.submitted, 1);
  assert.equal(st.avgScore, 10);
  assert.equal(st.avgRate, 100);
});

await test('学生不能布置作业', async () => {
  await asStudent();
  await assert.rejects(() => assignment.create({ paperId, classIds: [classId] }), (e) => e.code === 'E_FORBIDDEN');
  await asTeacher();
});

await test('老师能看到自己布置的作业列表', async () => {
  const list = await assignment.listForTeacher();
  assert.ok(list.some((x) => x.id === aid));
});

console.log(`\n通过 ${passed} 项\n`);
