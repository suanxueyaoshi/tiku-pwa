// 最后一轮修复：内存适配器上的故障注入与中断恢复回归
// 覆盖：试卷档案（attachMany/adoptLegacy/removeArchive）、整批撤回、数据移交、索引待补。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as registry from '../src/modules/standard-paper/registry.js';
import * as search from '../src/modules/search/index.js';
import * as recovery from '../src/modules/recovery/index.js';

const adapter = createMemoryAdapter();
const origPut = adapter.put.bind(adapter);
let fault = null;
adapter.put = async (table, row) => {
  if (fault && fault(table, row)) throw new Error('模拟写入故障');
  return origPut(table, row);
};
await data.open({ adapter });

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { failed += 1; console.error('  ✗ ' + name + '\n    ' + (e?.stack || e)); process.exitCode = 1; }
  finally { fault = null; }
}
function loginAs(id, role) {
  data.setAdminOverride(false);
  data.setActor({ id, role, name: id });
}
async function newQuestion(stem, extra = {}) {
  const r = await data.put('question', {
    stem, type: 'fill', subject: 'math', parts: [{ answer: 'A', solution: '' }], ...extra,
  });
  await search.indexQuestion(await data.get('question', r.id));
  return r.id;
}

await test('R1 attachMany 第二道题回写失败：不吞错、回滚首题与档案、留下可恢复记录', async () => {
  loginAs('rec-teacher', 'teacher');
  const q1 = await newQuestion('档案批量测试甲');
  const q2 = await newQuestion('档案批量测试乙');
  let armed = false;
  fault = (table, row) => {
    if (armed && table === 'question' && row.id === q2 && row.paperKey === 'archive-batch-fail') return true;
    return false;
  };
  armed = true;
  await assert.rejects(
    () => registry.attachMany({ key: 'archive-batch-fail', title: '批量归档故障卷', questionIds: [q1, q2] }),
    (error) => error?.message?.includes('模拟写入故障') && Boolean(error?.operationId),
    '第二题回写失败必须抛出原始错误并带操作记录编号',
  );
  fault = null;
  assert.equal((await data.get('question', q1)).paperId ?? null, null, '首题归属必须回滚');
  assert.equal((await data.get('question', q2)).paperId ?? null, null, '第二题归属保持原状');
  assert.equal((await registry.listArchives()).some((a) => a.key === 'archive-batch-fail'), false, '新建档案必须回滚，不留孤儿');
  const ops = await data.listOperations({ type: 'archive-attach-many' });
  const op = ops.find((x) => x.key === 'archive-batch-fail');
  assert.ok(op, '必须留下持久化操作记录');
  assert.equal(op.status, 'failed', '已完整回滚的操作标记为 failed');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0, '恢复入口能识别并确认已回滚的操作');
});

await test('R2 adoptLegacy 中途失败：不吞错、回滚题与档案', async () => {
  loginAs('rec-teacher', 'teacher');
  const l1 = await newQuestion('老卷接管甲');
  const l2 = await newQuestion('老卷接管乙');
  fault = (table, row) => table === 'question' && row.id === l2 && row.paperKey === 'legacy-fail.pdf';
  await assert.rejects(
    () => registry.adoptLegacy({ key: 'legacy-fail.pdf', title: '老卷故障', questionIds: [l1, l2] }),
    /模拟写入故障/,
  );
  fault = null;
  assert.equal((await data.get('question', l1)).paperId ?? null, null, '首题回写必须回滚');
  assert.equal((await registry.listArchives()).some((a) => a.key === 'legacy-fail.pdf'), false, '老卷档案不能残留');
});

await test('R3 removeArchive 中途失败：明确报未完成，刷新后恢复清理；副本移除不影响原卷归属', async () => {
  loginAs('rec-teacher', 'teacher');
  const q1 = await newQuestion('移出归档甲');
  const q2 = await newQuestion('移出归档乙');
  const origId = await registry.attachMany({ key: 'orig-paper', title: '原卷', questionIds: [q1, q2] });
  const copy = await registry.duplicateArchive(origId.archiveId);
  for (const qid of [q1, q2]) await data.put('question', { id: qid, paperId: origId.archiveId });

  // 先正常移除副本：原卷归属不能被抹掉
  await registry.removeArchive(copy.id);
  assert.equal((await data.get('question', q1)).paperId, origId.archiveId, '副本移除不影响原卷归属');
  assert.equal((await data.get('question', q2)).paperId, origId.archiveId);

  // 再给原卷归属，并注入第二题清理失败
  fault = (table, row) => table === 'question' && row.id === q2 && row.paperId === null;
  await assert.rejects(
    () => registry.removeArchive(origId.archiveId),
    (error) => error?.code === 'E_ARCHIVE_REMOVE_INCOMPLETE' && Boolean(error?.operationId),
    '归档清理失败必须报 E_ARCHIVE_REMOVE_INCOMPLETE 而不是吞掉',
  );
  fault = null;
  assert.equal((await data.get('question', q1)).paperId ?? null, null, '首题归属已清');
  assert.equal((await data.get('question', q2)).paperId, origId.archiveId, '第二题归属未清，等待恢复');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0, '刷新后恢复入口必须清完剩余归属');
  assert.equal((await data.get('question', q2)).paperId ?? null, null, '恢复后第二题归属已清');
  assert.equal((await data.get('question', q1)).deleted, false, '移出档案不删题');
});

await test('R4 removeBatch 第二题处理后浏览器中断：重新打开识别 running 记录并恢复，索引不丢', async () => {
  loginAs('rec-teacher', 'teacher');
  const q1 = await newQuestion('批次中断甲', { batchId: 'batch-interrupt' });
  const q2 = await newQuestion('批次中断乙', { batchId: 'batch-interrupt' });
  assert.equal((await data.get('searchDoc', q1)).deleted, false);

  // 模拟「第一题已软删、操作记录仍 running，随后浏览器中断」
  const op = await data.startOperation({
    type: 'batch-remove', batchId: 'batch-interrupt', actorId: 'rec-teacher', ids: [q1.id, q2.id], steps: [],
  });
  await data.remove('question', q1);
  await data.saveOperation({ ...op, steps: [q1] });
  await search.removeIndex(q1);
  assert.equal((await adapter.get('question', q1)).deleted, true, '中断现场：第一题已删');
  assert.equal((await adapter.get('question', q2)).deleted, false, '中断现场：第二题未处理');

  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0, '重开后没有未恢复项');
  assert.ok(rec.results.some((r) => r.type === 'batch-remove' && r.status === 'done' && r.recovered), '恢复入口识别并恢复了批次撤回');
  assert.equal((await adapter.get('question', q1)).deleted, false, '中断后的半删题已恢复');
  assert.equal((await adapter.get('question', q2)).deleted, false);
  assert.equal((await data.get('searchDoc', q1)).deleted, false, '搜索索引已恢复');
  assert.equal((await search.pendingIndexItems()).length, 0, '没有残留待补索引');
});

await test('R5 removeBatch 索引写入失败必须留下待补记录，且可幂等补写', async () => {
  loginAs('rec-teacher', 'teacher');
  const q1 = await newQuestion('索引故障撤回题', { batchId: 'batch-index-fail' });
  fault = (table, row) => table === 'searchDoc' && row.id === q1 && row.deleted === true;
  const res = await bank.removeBatch('batch-index-fail');
  fault = null;
  assert.equal(res.removed, 1);
  assert.equal(res.indexPending.length, 1, '必须回报索引失败题目');
  const pending = await search.pendingIndexItems();
  assert.ok(pending.some((x) => x.questionId === q1 && x.action === 'remove'), '必须有持久化待补索引记录');
  const flush = await search.flushPendingIndex();
  assert.equal(flush.remaining, 0, '待补索引可幂等补写完成');
  assert.equal((await data.get('searchDoc', q1)), null, '补写后检索索引已标删');
  await bank.restore(q1);
});

await test('R6 transferOwner 中途写入失败：整批回滚并留下操作记录，管理员最高权限不降级', async () => {
  loginAs('rec-from', 'teacher');
  const t1 = await newQuestion('移交回滚甲');
  const t2 = await newQuestion('移交回滚乙');
  loginAs('rec-admin', 'admin');
  fault = (table, row) => table === 'question' && row.id === t2 && row.ownerId === 'rec-to';
  await assert.rejects(
    () => data.transferOwner('question', 'rec-from', 'rec-to'),
    /模拟写入故障/,
  );
  fault = null;
  assert.equal((await adapter.get('question', t1)).ownerId, 'rec-from', '首题归属已退回');
  assert.equal((await adapter.get('question', t2)).ownerId, 'rec-from', '第二题归属未改');
  const ops = await data.listOperations({ type: 'transfer-owner' });
  assert.ok(ops.some((o) => o.fromId === 'rec-from' && o.toId === 'rec-to' && o.status === 'failed'));
  const moved = await data.transferOwner('question', 'rec-from', 'rec-to');
  assert.ok(moved.moved >= 2, '管理员仍可正常执行整批移交（最高权限未降级）');
  assert.equal((await adapter.get('question', t1)).ownerId, 'rec-to');
  assert.equal((await adapter.get('question', t2)).ownerId, 'rec-to');
});

await test('R7 transferOwner 刷新中断：重开识别 running 记录并退回已改归属，不静默半移', async () => {
  loginAs('rec-from2', 'teacher');
  const t1 = await newQuestion('移交中断甲');
  const t2 = await newQuestion('移交中断乙');
  const q1 = await adapter.get('question', t1);
  const q2 = await adapter.get('question', t2);
  loginAs('rec-admin', 'admin');
  const op = await data.startOperation({
    type: 'transfer-owner', table: 'question', fromId: 'rec-from2', toId: 'rec-to2',
    ids: [t1, t2],
    originals: [{ id: t1, ownerId: q1.ownerId, rev: q1.rev }, { id: t2, ownerId: q2.ownerId, rev: q2.rev }],
    steps: [],
  });
  await adapter.put('question', { ...q1, ownerId: 'rec-to2', rev: (q1.rev ?? 0) + 1 });
  await data.saveOperation({ ...op, steps: [t1] });
  assert.equal((await adapter.get('question', t1)).ownerId, 'rec-to2', '中断现场：首题已换归属');
  assert.equal((await adapter.get('question', t2)).ownerId, 'rec-from2', '中断现场：第二题仍属原教师');

  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0, '重开后无未恢复项');
  assert.ok(rec.results.some((r) => r.type === 'transfer-owner' && r.recovered && r.ok), '移交中断被识别并恢复');
  assert.equal((await adapter.get('question', t1)).ownerId, 'rec-from2', '已换归属的题退回原教师');
  assert.equal((await adapter.get('question', t2)).ownerId, 'rec-from2', '未换归属的题保持原状');
  loginAs('rec-teacher-ordinary', 'teacher');
  await assert.rejects(() => data.transferOwner('question', 'rec-from2', 'rec-teacher-ordinary'), { code: 'E_FORBIDDEN' }, '普通教师仍不能移交');
});

console.log(`\n共 ${passed + failed} 项：通过 ${passed}，失败 ${failed}`);
