// 作业班级归属守卫：学生手改 ID 也不能做别班的作业，也不能拿别人的作答串号。
import assert from 'node:assert/strict';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as klass from '../src/modules/class/index.js';
import * as assignment from '../src/modules/assignment/index.js';
import * as practice from '../src/modules/practice/index.js';
import * as analytics from '../src/modules/analytics/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log('\n作业班级归属守卫测试\n');

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);

async function asTeacher() {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
}
async function asStudent(clsId, name) {
  await asTeacher(); // klass.get 要老师身份；先切回老师取班级码和名单
  const cls = await klass.get(clsId);
  const member = (cls.members ?? []).find((m) => m.name === name);
  await auth.logout();
  await auth.loginStudent({ joinCode: cls.joinCode, studentId: member.studentId });
  return member.studentId;
}

let aClass, bClass, aidA, aidAll, studentA, studentB, myAttempt;

await test('准备：两个班各一名学生 + 一张卷', async () => {
  await asTeacher();
  const q = await bank.save({ type: 'choice', stem: '1+1=?', options: ['A．1', 'B．2'], parts: [{ answer: 'B' }] });
  await bank.cartAdd(q.id);
  const paper = await compose.fromCart({ title: '小测' });

  aClass = await klass.create({ name: 'A班', grade: '高一' });
  await klass.addMembersText(aClass.id, '小明');
  bClass = await klass.create({ name: 'B班', grade: '高一' });
  await klass.addMembersText(bClass.id, '小红');

  aidA = (await assignment.create({ title: 'A班专属', paperId: paper.id, classIds: [aClass.id] })).id;
  aidAll = (await assignment.create({ title: '全校作业', paperId: paper.id, classIds: [] })).id;
  studentA = await asStudent(aClass.id, '小明');
  studentB = await asStudent(bClass.id, '小红');
  assert.ok(aidA && aidAll && studentA && studentB && studentA !== studentB);
});

await test('B班学生列表里看不到 A班专属作业，但看得到全校作业', async () => {
  const list = await assignment.listForStudent();
  const ids = list.map((x) => x.id);
  assert.equal(ids.includes(aidA), false, '别班作业不该出现在列表');
  assert.equal(ids.includes(aidAll), true, '全校作业应该出现');
});

await test('B班学生手拿 A班作业 ID：开始做被挡', async () => {
  await assert.rejects(() => assignment.beginForStudent(aidA), (e) => e.code === 'E_FORBIDDEN');
});

await test('B班学生手拿 A班作业 ID：答题被挡', async () => {
  await assert.rejects(() => assignment.answerForStudent(aidA, 'fake', 0, 'B'), (e) => e.code === 'E_FORBIDDEN');
});

await test('B班学生手拿 A班作业 ID：交卷被挡', async () => {
  await assert.rejects(() => assignment.submitForStudent(aidA, 'fake'), (e) => e.code === 'E_FORBIDDEN');
});

await test('学生不能读取任何作业的提交名单、成绩统计，也不能关闭或删除作业', async () => {
  await assert.rejects(() => assignment.submissions(aidAll), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => assignment.stats(aidAll), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => assignment.close(aidAll), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => assignment.remove(aidAll), (e) => e.code === 'E_FORBIDDEN');
  assert.ok(await assignment.get(aidAll), '学生仍能读取布置给自己的作业内容');
});

await test('A班学生正常做自己的作业：全流程不受影响', async () => {
  await asStudent(aClass.id, '小明');
  const d = await assignment.beginForStudent(aidA);
  myAttempt = d.attemptId;
  await assignment.answerForStudent(aidA, myAttempt, 0, 'B');
  const r = await assignment.submitForStudent(aidA, myAttempt);
  assert.equal(r.right, 1);
});

await test('B班学生拿 A班同学的 attemptId 做全校作业：串号被挡', async () => {
  await asStudent(bClass.id, '小红');
  // 数据层可见性会先挡住（连存在都不暴露），模块层 assertMyAttempt 是第二道闸；
  // 无论哪道拦，都不能让串号成功。
  await assert.rejects(() => assignment.answerForStudent(aidAll, myAttempt, 0, 'B'));
  await assert.rejects(() => assignment.submitForStudent(aidAll, myAttempt));
  const { rows: hiddenRows } = await data.list('assignmentSubmission', { limit: 100 });
  assert.equal(hiddenRows.some((x) => x.attemptId === myAttempt), false, '小红不能读取小明的提交行');

  // 再以所有者本人和教师身份核实：记录仍在、归属未变、合法查看不受影响。
  await asStudent(aClass.id, '小明');
  const { rows: ownerRows } = await data.list('assignmentSubmission', { limit: 100 });
  const original = ownerRows.find((x) => x.attemptId === myAttempt);
  assert.ok(original, '小明仍能看到自己的原作答');
  assert.equal(original.ownerId, studentA);
  assert.equal(original.deleted, false);

  await asTeacher();
  const { rows: teacherRows } = await data.list('assignmentSubmission', { limit: 100 });
  assert.ok(teacherRows.some((x) => x.attemptId === myAttempt), '教师仍能查看本班学生的作答');
});

await test('学生学情与作答历史不能列出同班其他学生的记录', async () => {
  await asStudent(bClass.id, '小红');
  assert.equal((await practice.listAttempts()).some((x) => x.id === myAttempt), false);
  assert.equal((await analytics.loadAll()).some((x) => x.id === myAttempt), false);
});

await test('B班学生做全校作业：正常出分', async () => {
  const d = await assignment.beginForStudent(aidAll);
  await assignment.answerForStudent(aidAll, d.attemptId, 0, 'B');
  const r = await assignment.submitForStudent(aidAll, d.attemptId);
  assert.equal(r.right, 1);
});

await test('写作业提交记录：带班级与 ownerId（云同步按这两个字段判可见）', async () => {
  const { rows } = await data.list('assignmentSubmission', { limit: 100 });
  const mine = rows.find((x) => x.studentId === studentB);
  assert.ok(mine, '小明/小红至少有一条提交');
  assert.equal(mine.ownerId, studentB);
  assert.equal(mine.visibility, 'school');
});

console.log(`\n通过 ${passed} 项\n`);
