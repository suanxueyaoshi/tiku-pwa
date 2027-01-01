// F 批集中修复回归：查重完整性、索引失败待补、索引查询不静默丢结果。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as search from '../src/modules/search/index.js';
import * as proof from '../src/modules/proof/index.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; process.exitCode = 1; console.error(`  ✗ ${name}\n    ${error?.stack || error?.message || error}`); }
}

const adapter = createMemoryAdapter();
const faults = { put: null, byIndex: null, all: null };
const originalPut = adapter.put.bind(adapter);
const originalByIndex = adapter.byIndex.bind(adapter);
const originalAll = adapter.all.bind(adapter);
adapter.put = async (table, row) => {
  if (faults.put && faults.put(table, row)) {
    const error = new Error('模拟索引写入故障');
    error.code = 'E_SIMULATED_INDEX_WRITE';
    throw error;
  }
  return originalPut(table, row);
};
adapter.byIndex = async (table, name, value, limit) => {
  if (faults.byIndex && faults.byIndex(table, name, value)) {
    const error = new Error('模拟索引读取故障');
    error.code = 'E_SIMULATED_INDEX_READ';
    throw error;
  }
  return originalByIndex(table, name, value, limit);
};
adapter.all = async (table) => {
  if (faults.all && faults.all(table)) {
    const error = new Error('模拟题库读取故障');
    error.code = 'E_SIMULATED_READ';
    throw error;
  }
  return originalAll(table);
};
await data.open({ adapter });
await data.put('user', { id: 'dedupe-teacher', role: 'teacher', name: '查重测试老师', status: 'active' });
await data.put('settings', { id: 'session', userId: 'dedupe-teacher', role: 'teacher', expiresAt: Date.now() + 3600000 });
await auth.session();

async function approveWithConfirm(id, patch = {}, opts = {}) {
  try {
    return await proof.approve(id, patch, { force: true, ...opts });
  } catch (error) {
    if (error.code !== 'E_APPROVAL_CONFIRM') throw error;
    return proof.approve(id, patch, {
      force: true, ...opts,
      approval: { ...(error.approval ?? {}), confirmed: true, forced: false, reason: '' },
    });
  }
}

console.log('\nA 批集中修复回归（F）\n');

await test('F3 入库索引失败：不静默吞掉，落待补；补写成功且幂等', async () => {
  faults.put = (table) => table === 'searchDoc';
  const saved = await bank.save({
    stem: '索引写入失败测试题。', type: 'fill', subject: 'math', options: [],
    parts: [{ no: '', stem: '', answer: 'A', solution: '', score: 5 }],
  }, { force: true });
  faults.put = null;
  assert.equal(saved.indexPending, true, '入库结果必须明确返回 indexPending');
  assert.match(saved.indexError, /模拟索引写入故障/);
  const question = await data.get('question', saved.id);
  assert.ok(question, '正式题本身已经保存');
  assert.equal(await adapter.get('searchDoc', saved.id), null, '索引尚未写入');
  const pending = await search.pendingIndexItems();
  assert.ok(pending.some((item) => String(item.questionId) === String(saved.id) && item.action === 'upsert'), '必须落待补索引记录');

  const flushed = await search.flushPendingIndex();
  assert.equal(flushed.repaired, 1);
  assert.equal(flushed.remaining, 0);
  const doc = await adapter.get('searchDoc', saved.id);
  assert.ok(doc && !doc.deleted, '补写后索引应存在且不是墓碑');
  const again = await search.flushPendingIndex();
  assert.equal(again.repaired, 0);
  assert.equal(again.remaining, 0);
  assert.equal((await search.pendingIndexItems()).length, 0, '补写成功必须清空待补队列');

  // 已有题更新索引失败：待补补写后内容跟着更新
  faults.put = (table) => table === 'searchDoc';
  const updated = await bank.save({ ...question, stem: '索引更新失败后补写新题干。' }, { force: true });
  faults.put = null;
  assert.equal(updated.indexPending, true);
  await search.flushPendingIndex();
  const updatedDoc = await adapter.get('searchDoc', saved.id);
  assert.ok(JSON.stringify(updatedDoc).includes('索引更新失败后补写新题干'), '补写必须更新到最新题干内容');

  // 删除索引失败：待补动作是 remove，补写后墓碑落下
  faults.put = (table) => table === 'searchDoc';
  const removed = await bank.remove(saved.id);
  faults.put = null;
  assert.equal(removed.indexPending, true);
  assert.ok((await search.pendingIndexItems()).some((item) => String(item.questionId) === String(saved.id) && item.action === 'remove'));
  await search.flushPendingIndex();
  const removedDoc = await adapter.get('searchDoc', saved.id);
  assert.equal(removedDoc.deleted, true, '删除补写后索引必须标为墓碑');
  assert.equal((await search.pendingIndexItems()).length, 0);
});

await test('F3 审批入库索引失败：结果向上传递 indexPending，补写后恢复搜索', async () => {
  const added = await proof.addDrafts([{
    no: 'IDX-APPROVE-1', stem: '审批入库索引失败测试题。', type: 'fill', subject: 'math', answer: '7',
  }]);
  faults.put = (table) => table === 'searchDoc';
  const approved = await approveWithConfirm(added.ids[0]);
  faults.put = null;
  assert.equal(approved.ok, true);
  assert.equal(approved.indexPending, true, '审批结果必须向上传递索引待补状态');
  const question = await bank.get(approved.questionId);
  assert.ok(question, '题目已经入库，不因索引失败丢题');
  assert.ok((await search.pendingIndexItems()).some((item) => String(item.questionId) === String(approved.questionId)));
  const flushed = await search.flushPendingIndex();
  assert.equal(flushed.remaining, 0);
  assert.equal((await adapter.get('searchDoc', approved.questionId)).deleted, false);
});

await test('F1/F2 查重超过 5000 道仍检查完整题库；索引查询故障退回完整分页读取', async () => {
  // 清掉前面测试留下的真实索引文档，避免桶查询偶然命中无关记录干扰完整扫描断言
  for (const doc of await adapter.all('searchDoc')) await adapter.hardDelete('searchDoc', doc.id);
  // 构造 5100+ 道题，并把查重目标放在第 5000 道之后
  const marker = '甲乙丙丁戊己庚辛查重完整扫描标记';
  const bulkIds = [];
  for (let i = 0; i < 5100; i += 1) {
    const id = `bulk-dedupe-${i}`;
    bulkIds.push(id);
    await data.put('question', {
      id, stem: i === 5099 ? marker : `批量查重占位题 ${i}。`, type: 'fill', subject: 'math',
      options: [], parts: [], visibility: 'private',
    });
  }
  // 让索引计数看起来已覆盖（避免触发全量重建）；这些占位索引不含 buckets，会自动走完整题库路径
  for (let i = 0; i < 5200; i += 1) {
    await data.put('searchDoc', { id: `dummy-doc-${i}`, ownerId: 'dedupe-teacher', visibility: 'private', updatedAt: 1 });
  }
  const normal = await bank.similarityCheck({ id: 'check-draft-normal', stem: marker, options: [], subject: 'math' });
  assert.equal(normal.complete, true, '查重必须声明完整');
  assert.ok(normal.scanned > 5000, `扫描数应超过 5000，实际 ${normal.scanned}`);
  assert.ok(normal.matches.some((m) => m.id === 'bulk-dedupe-5099'), '第 5000 道之后的重复题必须能被检出');
  assert.equal(normal.mode, 'full', '桶索引无候选时退回完整题库读取');

  faults.byIndex = (table) => table === 'searchDoc';
  const fallback = await bank.similarityCheck({ id: 'check-draft-fallback', stem: marker, options: [], subject: 'math' });
  faults.byIndex = null;
  assert.equal(fallback.complete, true);
  assert.equal(fallback.mode, 'full-fallback', '索引读取故障必须走完整题库兜底并标明');
  assert.ok(fallback.scanned > 5000);
  assert.ok(fallback.matches.some((m) => m.id === 'bulk-dedupe-5099'));

  // 完整读取也失败时：必须明确报 E_DEDUPE_INCOMPLETE，不能拿前 5000 道当完整结果
  faults.byIndex = (table) => table === 'searchDoc';
  let failAllOnce = true;
  faults.all = (table) => {
    if (table === 'question' && failAllOnce) { failAllOnce = false; return true; }
    return false;
  };
  await assert.rejects(
    () => bank.similarityCheck({ id: 'check-draft-incomplete', stem: marker, options: [], subject: 'math' }),
    (error) => error.code === 'E_DEDUPE_INCOMPLETE',
    '题库读取不完整必须明确报告无法完成查重',
  );
  faults.byIndex = null;
  faults.all = null;
});

await test('F3 搜索索引读取失败不静默变成空结果', async () => {
  // 先确保待补队列为空
  await search.flushPendingIndex();
  faults.byIndex = (table) => table === 'searchDoc';
  await assert.rejects(
    () => search.candidateIds({ keyword: '查重', limit: 20 }),
    /模拟索引读取故障/,
    '索引读取故障必须抛出，交给调用方退回完整题库',
  );
  faults.byIndex = null;
  // 题库列表调用方会退回全量读取，仍能正常返回
  const listed = await bank.list({ keyword: '批量查重占位题 1', limit: 5 });
  assert.ok(Array.isArray(listed.rows));
});

console.log(`\n通过 ${passed} 项，失败 ${failed} 项\n`);
if (failed) process.exitCode = 1;
