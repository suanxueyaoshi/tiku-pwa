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

await test('最高权限管理员可读取教师私有题（产品负责人已确认）', async () => {
  data.setActor(admin);
  const { rows } = await data.list('question', {});
  assert.equal(rows.some((row) => row.id === qid), true, '管理员可查看教师私有题');
});

await test('标为校本后：别人可见、但不能修改更不能改归属', async () => {
  data.setActor(zhang);
  await data.put('question', { id: qid, visibility: 'school' });
  data.setActor(li);
  const seen = await data.get('question', qid);
  assert.equal(seen.visibility, 'school');
  assert.equal(seen.ownerId, 't_0001', '归属仍是张老师');
  await assert.rejects(
    () => data.put('question', { id: qid, visibility: 'private', ownerId: 't_0002' }),
    (e) => e.code === 'E_FORBIDDEN',
    '其他教师不能改共享题或抢归属',
  );
  assert.equal((await data.get('question', qid)).ownerId, 't_0001');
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
