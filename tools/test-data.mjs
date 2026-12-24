// data 模块的行为测试（用内存适配器，不需要浏览器）
// 用法：node tools/test-data.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

await data.open({ adapter: createMemoryAdapter() });

data.setActor({ id: 't_0001', role: 'teacher', name: '张老师' });
const zhang = { id: 't_0001', role: 'teacher', name: '张老师' };
const li = { id: 't_0002', role: 'teacher', name: '李老师' };
const admin = { id: 't_9000', role: 'admin', name: '管理员' };

console.log('\ndata 模块测试\n');

let qid;

await test('新建题目：归属被写死为当前身份（伪造 ownerId 无效）', async () => {
  data.setActor(zhang);
  const { id } = await data.put('question', {
    stem: '测试题 1', ownerId: 't_0002', type: 'fill',
    parts: [{ answer: 'B', score: 5 }], difficulty: 'medium', subject: 'math',
  });
  qid = id;
  const row = await data.get('question', id);
  assert.equal(row.ownerId, 't_0001', 'ownerId 应被强制为当前身份');
  assert.equal(row.visibility, 'private');
  assert.equal(row.rev, 1);
});

await test('私有题：另一个老师看不到（E_NOT_FOUND，不是"拒绝"）', async () => {
  data.setActor(li);
  const { rows, total } = await data.list('question', {});
  assert.equal(total, 0, '李老师不该看到张老师的私有题');
  await assert.rejects(() => data.get('question', qid), (e) => e.code === 'E_NOT_FOUND');
});

await test('管理员也看不到私有题（D52）', async () => {
  data.setActor(admin);
  const { total } = await data.list('question', {});
  assert.equal(total, 0);
});

await test('标为校本后：别人可见、但改不了归属', async () => {
  data.setActor(zhang);
  const before = await data.get('question', qid);
  await data.put('question', { id: qid, visibility: 'school' });
  data.setActor(li);
  const seen = await data.get('question', qid);
  assert.equal(seen.visibility, 'school');
  assert.equal(seen.ownerId, 't_0001', '别人改了也不算数');
  await assert.rejects(
    () => data.put('question', { id: qid, stem: '被篡改的题干', parts: [{ answer: 'A' }] }),
    (e) => e.code === 'E_FORBIDDEN',
    '共享题库的可见权限不能变成编辑权限',
  );
  data.setActor(zhang);
  const unchanged = await data.get('question', qid);
  assert.equal(unchanged.stem, '测试题 1', '其他老师不能改动题目正文');
  assert.equal(unchanged.parts[0].answer, 'B', '其他老师不能改动答案');
});

await test('软删：列表消失、回收站可见、可恢复', async () => {
  data.setActor(zhang);
  const res = await data.remove('question', qid);
  assert.equal(res.ok, true);
  assert.equal((await data.list('question', {})).rows.find((r) => r.id === qid), undefined);
  const trash = await data.trash('question');
  assert.equal(trash.length, 1);
  await data.restore('question', qid);
  assert.ok((await data.get('question', qid)).id === qid);
});

await test('索引读取和游标扫描统一过滤不可见及软删除数据', async () => {
  data.setActor(zhang);
  const { id: privateId } = await data.put('question', { stem: '张老师私有题', visibility: 'private', type: 'fill', parts: [] });
  const { id: deletedId } = await data.put('question', { stem: '待删除题', visibility: 'school', type: 'fill', parts: [] });
  await data.remove('question', deletedId);
  data.setActor(li);
  const indexed = await data.byIndex('question', 'visibility', 'school', 100);
  assert.ok(indexed.some((r) => r.id === qid), '共享题应可通过索引读取');
  assert.ok(!indexed.some((r) => r.id === privateId), '私有题不能通过索引读取');
  assert.ok(!indexed.some((r) => r.id === deletedId), '软删除题不能通过索引读取');
  const scanned = await data.scan('question', { index: 'updatedAt', desc: false, offset: 0, limit: 100 });
  assert.ok(scanned.some((r) => r.id === qid), '共享题应可通过扫描读取');
  assert.ok(!scanned.some((r) => r.id === privateId), '私有题不能通过扫描读取');
  assert.ok(!scanned.some((r) => r.id === deletedId), '软删除题不能通过扫描读取');
});

await test('非所有者不能删除或恢复共享题目', async () => {
  data.setActor(zhang);
  const { id } = await data.put('question', { stem: '归属保护测试', visibility: 'school', type: 'fill', parts: [] });
  data.setActor(li);
  await assert.rejects(() => data.remove('question', id), (e) => e.code === 'E_FORBIDDEN');
  data.setActor(zhang);
  await data.remove('question', id);
  data.setActor(li);
  await assert.rejects(() => data.restore('question', id), (e) => e.code === 'E_FORBIDDEN');
  data.setActor(zhang);
  assert.equal((await data.restore('question', id)).ok, true);
});

await test('学生不能读取其他学生的校本作业提交成绩', async () => {
  data.setActor({ id: 'student_a', role: 'student', name: '学生甲' });
  await data.put('assignmentSubmission', { id: 'sub_zhang', studentId: 'student_a', assignmentId: 'a1', score: 9, visibility: 'school' });
  data.setActor({ id: 'student_b', role: 'student', name: '学生乙' });
  await assert.rejects(() => data.get('assignmentSubmission', 'sub_zhang'), (e) => e.code === 'E_NOT_FOUND');
  assert.equal((await data.list('assignmentSubmission', { limit: 100 })).rows.some((r) => r.id === 'sub_zhang'), false);
  data.setActor({ id: 'student_a', role: 'student', name: '学生甲' });
  assert.equal((await data.get('assignmentSubmission', 'sub_zhang')).score, 9);
});

await test('班级表不能绕过班级模块的教师归属保护', async () => {
  data.setActor(zhang);
  const { id } = await data.put('class', { name: '张老师的班', teacherIds: ['t_0002'], members: [] });
  assert.deepEqual((await data.get('class', id)).teacherIds, ['t_0001'], '普通教师创建班级时归属必须由数据层写死');
  data.setActor(li);
  await assert.rejects(() => data.put('class', { id, name: '被改写的班级' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.remove('class', id), (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_NOT_FOUND');
  data.setActor(zhang);
  assert.equal((await data.get('class', id)).name, '张老师的班');
});

await test('硬写入和物理删除也必须遵守所有者边界', async () => {
  data.setActor(zhang);
  const { id } = await data.put('question', { stem: '硬操作保护', visibility: 'school', type: 'fill', parts: [] });
  const original = await data.get('question', id);
  data.setActor(li);
  await assert.rejects(() => data.hardPut('question', { ...original, stem: '越权覆盖' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardDelete('question', id), (e) => e.code === 'E_FORBIDDEN');
  data.setActor(zhang);
  assert.equal((await data.get('question', id)).stem, '硬操作保护');
  assert.equal(await data.hardDelete('question', id), true);
  assert.equal(await data.get('question', id), null);

  data.setActor({ id: 'student_a', role: 'student', name: '学生甲' });
  await data.put('assignmentSubmission', { id: 'sub_hard_guard', studentId: 'student_a', visibility: 'school' });
  const submission = await data.get('assignmentSubmission', 'sub_hard_guard');
  await assert.rejects(() => data.hardDelete('assignmentSubmission', 'sub_hard_guard'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardPut('assignmentSubmission', { ...submission, score: 100 }), (e) => e.code === 'E_FORBIDDEN');
});

await test('被引用时删除会返回 references（不拦，只提示）', async () => {
  data.setActor(zhang);
  await data.put('paper', { title: '测试卷', items: [{ questionId: qid, order: 1, score: 5 }] });
  const res = await data.remove('question', qid);
  assert.equal(res.references.length, 1);
  assert.equal(res.references[0].table, 'paper');
  await data.restore('question', qid);
});

await test('查询：按 where 过滤 + 按难度排序', async () => {
  data.setActor(zhang);
  await data.put('question', { stem: '难题', difficulty: 'hard', subject: 'math', type: 'fill', parts: [] });
  const easy = await data.list('question', { where: { difficulty: 'easy' } });
  const hard = await data.list('question', { where: { difficulty: 'hard' } });
  assert.equal(easy.total, 0);
  assert.ok(hard.total >= 1);
});

await test('事务：失败回滚，不留半成品', async () => {
  data.setActor(zhang);
  const before = (await data.list('question', {})).total;
  await assert.rejects(() => data.tx(async (t) => {
    await t.put('question', { stem: '事务里的题', subject: 'math', type: 'fill', parts: [] });
    throw new Error('故意失败');
  }), /故意失败/);
  const after = (await data.list('question', {})).total;
  assert.equal(after, before, '事务失败后不应残留数据');
});

await test('storageInfo 能报出表与条数', async () => {
  const info = await data.storageInfo();
  assert.equal(info.kind, 'memory');
  assert.ok(info.byTable.question >= 1);
  assert.ok(info.usage > 0);
});

console.log(`\n通过 ${passed} 项\n`);
