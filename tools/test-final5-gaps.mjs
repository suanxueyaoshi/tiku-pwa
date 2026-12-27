// A 批最后中断空隙修复：每个关键中断点的故障注入与幂等恢复回归（内存适配器）
// 覆盖五项：档案操作记录先于数据修改、removeArchive 实际状态、removeBatch 真正中断时间差、
// transferOwner 搜索索引同步结果、以及重复/二次中断恢复。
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
let crashSnapshot = null;
adapter.put = async (table, row) => {
  if (fault && fault(table, row)) {
    // 浏览器突然关闭：冻结此刻的真实落盘状态，立刻关闭故障开关，不执行后续 catch 里的回滚
    fault = null;
    crashSnapshot = await snapshotAll();
    const e = new Error('模拟浏览器突然关闭');
    e.code = 'E_SIMULATED_BROWSER_CLOSE';
    throw e;
  }
  return origPut(table, row);
};
await data.open({ adapter });

let passed = 0;
let failed = 0;
async function test(name, fn) {
  const before = await snapshotAll();
  try { await fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { failed += 1; console.error('  ✗ ' + name + '\n    ' + (e?.stack || e)); process.exitCode = 1; }
  finally { fault = null; crashSnapshot = null; await restoreSnapshot(before); }
}

async function snapshotAll() {
  const snap = {};
  for (const s of data.STORES) snap[s] = (await adapter.all(s)).map((r) => JSON.parse(JSON.stringify(r)));
  return snap;
}
async function restoreSnapshot(snap) {
  for (const s of data.STORES) {
    for (const r of await adapter.all(s)) await adapter.hardDelete(s, r.id);
  }
  for (const [s, rows] of Object.entries(snap)) for (const r of rows) await origPut(s, r);
}
/** 模拟在指定写入点浏览器突然关闭：恢复该时刻的落盘快照，随后可按「重开页面」调用恢复入口 */
async function crashAt(predicate, fn) {
  fault = predicate;
  crashSnapshot = null;
  let caught = null;
  try { await fn(); } catch (e) { caught = e; }
  fault = null;
  assert.ok(crashSnapshot, '预期在指定中断点触发浏览器关闭，但未触发');
  await restoreSnapshot(crashSnapshot);
  return caught;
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
const rawQuestion = (id) => adapter.get('question', id);
const rawDoc = (id) => adapter.get('searchDoc', id);
const rawArchive = (id) => adapter.get('paperArchive', id);

console.log('A 批最后中断空隙修复回归（关键中断点逐一模拟）\n');

/* ---------------- 第 1 项：试卷档案操作记录先于数据修改 ---------------- */

await test('F1-1 attachMany 档案创建后、操作记录更新前关闭：预分配档案 ID 使重开清理孤儿档案', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F1-1 甲');
  const q2 = await newQuestion('F1-1 乙');
  const key = 'gap-f1-1.pdf';
  let created = false;
  await crashAt((table, row) => {
    if (table === 'paperArchive' && row.key === key) { created = true; return false; }
    return created && table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-attach-many' && row.key === key;
  }, () => registry.attachMany({ key, title: 'F1-1 卷', questionIds: [q1, q2] }));
  const ops = await data.listOperations({ type: 'archive-attach-many' });
  const op = ops.find((x) => x.key === key);
  assert.ok(op?.createdArchiveId, '操作记录必须预先写明新档案 ID');
  assert.ok(await rawArchive(op.createdArchiveId), '中断现场：档案确已创建');
  const rec = await recovery.recoverPendingOperations();
  const r = rec.results.find((x) => x.operationId === op.opId);
  assert.equal(r?.ok, true, '恢复成功');
  assert.equal(await rawArchive(op.createdArchiveId), null, '孤儿档案被清理');
  assert.equal((await rawQuestion(q1)).paperId ?? null, null, '首题归属未变');
  assert.equal((await rawQuestion(q2)).paperId ?? null, null, '第二题归属未变');
  assert.equal((await rawQuestion(q1)).deleted, false, '题目不丢');
  assert.equal((await rawQuestion(q2)).deleted, false, '题目不丢');
});

await test('F1-2 attachMany 已有档案更新后、操作记录更新前关闭：按 beforeArchive 恢复原档案与题目', async () => {
  loginAs('gap-teacher', 'teacher');
  const q0 = await newQuestion('F1-2 原卷题');
  const q1 = await newQuestion('F1-2 甲');
  const q2 = await newQuestion('F1-2 乙');
  const key = 'gap-f1-2.pdf';
  const orig = await registry.attachMany({ key, title: 'F1-2 原卷', questionIds: [q0] });
  await registry.renameArchive(orig.archiveId, 'F1-2 已改名');
  const before = await rawArchive(orig.archiveId);
  let updated = false;
  await crashAt((table, row) => {
    if (table === 'paperArchive' && row.id === orig.archiveId && row.questionIds?.includes(q1)) {
      updated = true; return false;
    }
    return updated && table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-attach-many' && row.key === key;
  }, () => registry.attachMany({ key, title: 'F1-2 覆盖名', questionIds: [q1, q2] }));
  const op = (await data.listOperations({ type: 'archive-attach-many' })).find((x) => x.key === key && x.status === 'running');
  assert.ok(op?.beforeArchive, '操作记录必须预先保存原档案状态');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op?.opId)?.ok, true);
  const after = await rawArchive(orig.archiveId);
  assert.equal(after.title, before.title, '卷名恢复原状');
  assert.deepEqual(after.questionIds, before.questionIds, '档案题号清单恢复原状');
  assert.equal(after.count, before.count);
  assert.equal((await rawQuestion(q0)).paperId, orig.archiveId, '原卷题归属不变');
  assert.equal((await rawQuestion(q1)).paperId ?? null, null);
  assert.equal((await rawQuestion(q2)).paperId ?? null, null);
});

await test('F1-3 attachMany 第一题归属修改成功后、steps 保存前关闭：按完整清单恢复', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F1-3 甲');
  const q2 = await newQuestion('F1-3 乙');
  const key = 'gap-f1-3.pdf';
  let written = false;
  await crashAt((table, row) => {
    if (table === 'question' && row.id === q1 && row.paperKey === key) { written = true; return false; }
    return written && table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-attach-many' && row.key === key;
  }, () => registry.attachMany({ key, title: 'F1-3 卷', questionIds: [q1, q2] }));
  const op = (await data.listOperations({ type: 'archive-attach-many' })).find((x) => x.key === key && x.status === 'running');
  assert.ok(op?.originals?.[q1] && op?.originals?.[q2], '每题原始归属必须先于修改落盘');
  assert.equal((await rawQuestion(q1)).paperKey, key, '中断现场：第一题已修改');
  assert.equal((await rawQuestion(q2)).paperKey ?? null, null, '中断现场：第二题未改');
  assert.equal(op.steps.length, 0, '中断现场：steps 尚未保存第一题');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op.opId)?.ok, true);
  assert.equal((await rawQuestion(q1)).paperId ?? null, null, '恢复按完整清单检查第一题实际状态');
  assert.equal((await rawArchive(op.createdArchiveId)), null, '新建孤儿档案被清理');
  assert.equal((await rawQuestion(q1)).deleted, false);
  assert.equal((await rawQuestion(q2)).deleted, false);
});

await test('F1-4 attachMany 第二题归属修改成功后、steps 保存前关闭：两题均回滚', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F1-4 甲');
  const q2 = await newQuestion('F1-4 乙');
  const key = 'gap-f1-4.pdf';
  let written = false;
  await crashAt((table, row) => {
    if (table === 'question' && row.id === q2 && row.paperKey === key) { written = true; return false; }
    return written && table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-attach-many' && row.key === key;
  }, () => registry.attachMany({ key, title: 'F1-4 卷', questionIds: [q1, q2] }));
  const op = (await data.listOperations({ type: 'archive-attach-many' })).find((x) => x.key === key && x.status === 'running');
  assert.equal(op.steps.length, 1, '中断现场：steps 只保存了第一题');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op.opId)?.ok, true);
  assert.equal((await rawQuestion(q1)).paperId ?? null, null);
  assert.equal((await rawQuestion(q2)).paperId ?? null, null);
  assert.equal(await rawArchive(op.createdArchiveId), null);
});

await test('F1-5 attachMany 恢复过程中再次关闭：二次恢复幂等完成', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F1-5 甲');
  const q2 = await newQuestion('F1-5 乙');
  const key = 'gap-f1-5.pdf';
  await crashAt(
    (table, row) => table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-attach-many' && row.key === key && row.steps?.includes(q2),
    () => registry.attachMany({ key, title: 'F1-5 卷', questionIds: [q1, q2] }),
  );
  // 恢复过程中再次关闭：恢复写第二题原始归属时中断
  await crashAt(
    (table, row) => table === 'question' && row.id === q2 && row.paperKey === null
      && row.paperId === null,
    () => recovery.recoverPendingOperations(),
  );
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0, '二次恢复后无未完成项');
  assert.equal((await rawQuestion(q1)).paperId ?? null, null);
  assert.equal((await rawQuestion(q2)).paperId ?? null, null);
  assert.equal((await rawQuestion(q1)).deleted, false);
  assert.equal((await rawQuestion(q2)).deleted, false);
  const op = (await data.listOperations({ type: 'archive-attach-many' })).find((x) => x.key === key);
  assert.equal(await rawArchive(op.createdArchiveId), null, '孤儿档案不残留');
});

await test('F1-6 adoptLegacy 档案创建后与第二题写后中断：重开按完整清单恢复', async () => {
  loginAs('gap-teacher', 'teacher');
  const l1 = await newQuestion('F1-6 甲');
  const l2 = await newQuestion('F1-6 乙');
  const key = 'gap-f1-6.pdf';
  let created = false;
  await crashAt((table, row) => {
    if (table === 'paperArchive' && row.key === key) { created = true; return false; }
    return created && table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-adopt-legacy' && row.key === key;
  }, () => registry.adoptLegacy({ key, title: 'F1-6 老卷', questionIds: [l1, l2] }));
  let op = (await data.listOperations({ type: 'archive-adopt-legacy' })).find((x) => x.key === key && x.status === 'running');
  assert.ok(op?.createdArchiveId && await rawArchive(op.createdArchiveId));
  let rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op.opId)?.ok, true);
  assert.equal(await rawArchive(op.createdArchiveId), null);
  assert.equal((await rawQuestion(l1)).paperId ?? null, null);
  assert.equal((await rawQuestion(l2)).paperId ?? null, null);

  const key2 = 'gap-f1-6b.pdf';
  let written = false;
  await crashAt((table, row) => {
    if (table === 'question' && row.id === l2 && row.paperKey === key2) { written = true; return false; }
    return written && table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-adopt-legacy' && row.key === key2;
  }, () => registry.adoptLegacy({ key: key2, title: 'F1-6B 老卷', questionIds: [l1, l2] }));
  op = (await data.listOperations({ type: 'archive-adopt-legacy' })).find((x) => x.key === key2 && x.status === 'running');
  assert.equal(op.steps.length, 1);
  rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op.opId)?.ok, true);
  assert.equal((await rawQuestion(l1)).paperId ?? null, null);
  assert.equal((await rawQuestion(l2)).paperId ?? null, null);
  assert.equal(await rawArchive(op.createdArchiveId), null);
});

/* ---------------- 第 2 项：removeArchive 必须判断档案实际状态 ---------------- */

await test('F2-1 removeArchive 操作记录写入后、档案真正移除前关闭：档案仍有效不清除关联', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F2-1 甲');
  const q2 = await newQuestion('F2-1 乙');
  const orig = await registry.attachMany({ key: 'gap-f2-1.pdf', title: 'F2-1 原卷', questionIds: [q1, q2] });
  await crashAt(
    (table, row) => table === 'paperArchive' && row.id === orig.archiveId && row.deleted === true,
    () => registry.removeArchive(orig.archiveId),
  );
  const op = (await data.listOperations({ type: 'archive-remove' })).find((x) => x.archiveId === orig.archiveId && x.status === 'running');
  assert.ok(op?.originals?.[q1]?.paperId === orig.archiveId, '操作前完整归属已落盘');
  const rec = await recovery.recoverPendingOperations();
  const r = rec.results.find((x) => x.operationId === op.opId);
  assert.equal(r?.archiveStillValid, true, '恢复读取到档案仍有效');
  assert.equal(r?.ok, true);
  assert.ok(await rawArchive(orig.archiveId), '档案仍有效，不能被清理掉');
  assert.equal((await rawQuestion(q1)).paperId, orig.archiveId, '不擅自清除题目与档案的关联');
  assert.equal((await rawQuestion(q2)).paperId, orig.archiveId);
});

await test('F2-2 removeArchive 档案移除后、第一道题清理前关闭：恢复继续清理剩余关联', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F2-2 甲');
  const q2 = await newQuestion('F2-2 乙');
  const orig = await registry.attachMany({ key: 'gap-f2-2.pdf', title: 'F2-2 卷', questionIds: [q1, q2] });
  let removed = false;
  await crashAt((table, row) => {
    if (table === 'paperArchive' && row.id === orig.archiveId && row.deleted === true) { removed = true; return false; }
    return removed && table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-remove' && row.archiveId === orig.archiveId && row.currentStep?.action === 'clear-link';
  }, () => registry.removeArchive(orig.archiveId));
  assert.equal((await rawArchive(orig.archiveId)).deleted, true, '中断现场：档案已移除');
  assert.equal((await rawQuestion(q1)).paperId, orig.archiveId, '中断现场：首题未清理');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0);
  assert.equal((await rawQuestion(q1)).paperId ?? null, null);
  assert.equal((await rawQuestion(q2)).paperId ?? null, null);
  assert.equal((await rawQuestion(q1)).deleted, false, '移出档案不删题');
});

await test('F2-3 removeArchive 第一道题清理后、操作记录更新前关闭：恢复补齐剩余关联', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F2-3 甲');
  const q2 = await newQuestion('F2-3 乙');
  const orig = await registry.attachMany({ key: 'gap-f2-3.pdf', title: 'F2-3 卷', questionIds: [q1, q2] });
  await crashAt(
    (table, row) => table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-remove' && row.archiveId === orig.archiveId && row.cleared?.includes(q1),
    () => registry.removeArchive(orig.archiveId),
  );
  assert.equal((await rawQuestion(q1)).paperId ?? null, null, '中断现场：首题已清理');
  assert.equal((await rawQuestion(q2)).paperId, orig.archiveId, '中断现场：第二题未清理');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0);
  assert.equal((await rawQuestion(q2)).paperId ?? null, null, '恢复按实际状态补齐剩余关联');
});

await test('F2-4 removeArchive 清理第二道题失败后重开恢复', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F2-4 甲');
  const q2 = await newQuestion('F2-4 乙');
  const orig = await registry.attachMany({ key: 'gap-f2-4.pdf', title: 'F2-4 卷', questionIds: [q1, q2] });
  fault = (table, row) => table === 'question' && row.id === q2 && row.paperId === null;
  await assert.rejects(() => registry.removeArchive(orig.archiveId), { code: 'E_ARCHIVE_REMOVE_INCOMPLETE' });
  fault = null;
  assert.equal((await rawQuestion(q2)).paperId, orig.archiveId);
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0);
  assert.equal((await rawQuestion(q2)).paperId ?? null, null);
});

await test('F2-5 removeArchive 副本移除不影响原卷归属（含中断恢复）', async () => {
  loginAs('gap-teacher', 'teacher');
  const q1 = await newQuestion('F2-5 甲');
  const q2 = await newQuestion('F2-5 乙');
  const orig = await registry.attachMany({ key: 'gap-f2-5.pdf', title: 'F2-5 原卷', questionIds: [q1, q2] });
  for (const qid of [q1, q2]) await data.put('question', { id: qid, paperId: orig.archiveId });
  const copy = await registry.duplicateArchive(orig.archiveId);
  await registry.removeArchive(copy.id);
  assert.equal((await rawQuestion(q1)).paperId, orig.archiveId);
  assert.equal((await rawQuestion(q2)).paperId, orig.archiveId);
  // 副本移除过程中断在首个题目步骤前，恢复也不能碰原卷归属
  await registry.duplicateArchive(orig.archiveId);
  const copy2 = (await registry.listArchives()).find((a) => a.key?.includes('#copy-'));
  let removed = false;
  await crashAt((table, row) => {
    if (table === 'paperArchive' && row.id === copy2.id && row.deleted === true) { removed = true; return false; }
    return removed && table === 'settings' && row.kind === 'operation'
      && row.type === 'archive-remove' && row.archiveId === copy2.id && row.currentStep?.action === 'clear-link';
  }, () => registry.removeArchive(copy2.id));
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0);
  assert.equal((await rawQuestion(q1)).paperId, orig.archiveId, '副本移除/恢复都不影响原卷归属');
  assert.equal((await rawQuestion(q2)).paperId, orig.archiveId);
});

/* ---------------- 第 3 项：removeBatch 必须覆盖真正的中断时间差 ---------------- */

await test('F3-1 removeBatch 第一题 data.remove 成功后、saveOperation 前关闭：按完整 ids 恢复', async () => {
  loginAs('gap-teacher', 'teacher');
  const bid = 'gap-batch-f3-1';
  const q1 = await newQuestion('F3-1 甲', { batchId: bid });
  const q2 = await newQuestion('F3-1 乙', { batchId: bid });
  await crashAt(
    (table, row) => table === 'settings' && row.kind === 'operation'
      && row.type === 'batch-remove' && row.batchId === bid && row.steps?.includes(q1),
    () => bank.removeBatch(bid),
  );
  const op = (await data.listOperations({ type: 'batch-remove' })).find((x) => x.batchId === bid && x.status === 'running');
  assert.deepEqual(op.ids, [q1, q2], '操作开始前持久化完整题目清单');
  assert.equal(op.originals.length, 2, '操作开始前持久化原始状态');
  assert.equal(op.steps.length, 0, '中断现场：steps 尚未写入');
  assert.equal((await rawQuestion(q1)).deleted, true, '中断现场：首题已删');
  assert.equal((await rawQuestion(q2)).deleted, false);
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op.opId)?.ok, true);
  assert.equal((await rawQuestion(q1)).deleted, false, '按完整 ids 恢复首题');
  assert.equal((await rawQuestion(q2)).deleted, false);
  assert.equal((await rawDoc(q1)).deleted, false, '搜索索引同步恢复');
});

await test('F3-2 removeBatch 第二题 data.remove 成功后、saveOperation 前关闭：两题均恢复', async () => {
  loginAs('gap-teacher', 'teacher');
  const bid = 'gap-batch-f3-2';
  const q1 = await newQuestion('F3-2 甲', { batchId: bid });
  const q2 = await newQuestion('F3-2 乙', { batchId: bid });
  await crashAt(
    (table, row) => table === 'settings' && row.kind === 'operation'
      && row.type === 'batch-remove' && row.batchId === bid && row.steps?.includes(q2),
    () => bank.removeBatch(bid),
  );
  const op = (await data.listOperations({ type: 'batch-remove' })).find((x) => x.batchId === bid && x.status === 'running');
  assert.deepEqual(op.steps, [q1], '中断现场：steps 只有第一题');
  assert.equal((await rawQuestion(q2)).deleted, true, '中断现场：第二题已删但 steps 未记');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op.opId)?.ok, true);
  assert.equal((await rawQuestion(q1)).deleted, false);
  assert.equal((await rawQuestion(q2)).deleted, false);
  assert.equal((await rawDoc(q1)).deleted, false);
  assert.equal((await rawDoc(q2)).deleted, false);
  assert.equal((await search.pendingIndexItems()).length, 0);
});

await test('F3-3 removeBatch 搜索索引更新失败：留下可重试待补记录', async () => {
  loginAs('gap-teacher', 'teacher');
  const bid = 'gap-batch-f3-3';
  const q1 = await newQuestion('F3-3 甲', { batchId: bid });
  fault = (table, row) => table === 'searchDoc' && row.id === q1 && row.deleted === true;
  const res = await bank.removeBatch(bid);
  fault = null;
  assert.equal(res.removed, 1);
  assert.equal(res.indexPending.length, 1, '必须回报索引失败题目');
  const pending = await search.pendingIndexItems();
  assert.ok(pending.some((x) => x.questionId === q1 && x.action === 'remove'), '必须有持久化待补索引记录');
  const flush = await search.flushPendingIndex();
  assert.equal(flush.remaining, 0, '待补索引可幂等补写完成');
  assert.equal((await rawDoc(q1)).deleted, true, '补写后检索索引已标删（墓碑）');
});

await test('F3-4 removeBatch 恢复过程中再次中断：二次恢复幂等完成', async () => {
  loginAs('gap-teacher', 'teacher');
  const bid = 'gap-batch-f3-4';
  const q1 = await newQuestion('F3-4 甲', { batchId: bid });
  const q2 = await newQuestion('F3-4 乙', { batchId: bid });
  await crashAt(
    (table, row) => table === 'settings' && row.kind === 'operation'
      && row.type === 'batch-remove' && row.batchId === bid && row.steps?.includes(q2),
    () => bank.removeBatch(bid),
  );
  // 恢复按倒序逐题写回：第二题已恢复、写回第一题时再次关闭
  await crashAt(
    (table, row) => table === 'question' && row.id === q1 && row.deleted === false,
    () => recovery.recoverPendingOperations(),
  );
  assert.equal((await rawQuestion(q2)).deleted, false, '第一次恢复已恢复第二题');
  assert.equal((await rawQuestion(q1)).deleted, true, '恢复过程中再次中断时第一题仍未恢复');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.remaining, 0);
  assert.equal((await rawQuestion(q1)).deleted, false);
  assert.equal((await rawQuestion(q2)).deleted, false);
  assert.equal((await rawDoc(q1)).deleted, false);
  assert.equal((await rawDoc(q2)).deleted, false);
});

await test('F3-5 removeBatch 重复恢复同一操作记录：不误恢复操作前已删除题目', async () => {
  loginAs('gap-teacher', 'teacher');
  const bid = 'gap-batch-f3-5';
  const qPre = await newQuestion('F3-5 操作前已删', { batchId: bid });
  await bank.remove(qPre);
  const q1 = await newQuestion('F3-5 甲', { batchId: bid });
  const q2 = await newQuestion('F3-5 乙', { batchId: bid });
  await crashAt(
    (table, row) => table === 'settings' && row.kind === 'operation'
      && row.type === 'batch-remove' && row.batchId === bid && row.steps?.includes(q1),
    () => bank.removeBatch(bid),
  );
  const op = (await data.listOperations({ type: 'batch-remove' })).find((x) => x.batchId === bid && x.status === 'running');
  const r1 = await bank.recoverBatchRemove(op);
  const r2 = await bank.recoverBatchRemove(await data.getOperation(op.id));
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r2.alreadyDone, true, '重复恢复幂等识别已完成');
  assert.equal((await rawQuestion(q1)).deleted, false);
  assert.equal((await rawQuestion(q2)).deleted, false);
  assert.equal((await rawQuestion(qPre)).deleted, true, '操作前已删除的题目不能被误恢复');
});

/* ---------------- 第 4 项：transferOwner 搜索索引同步必须有明确结果 ---------------- */

await test('F4-1 transferOwner 第一题归属修改成功后、操作记录更新前关闭：题与索引均回滚一致', async () => {
  loginAs('gap-from', 'teacher');
  const t1 = await newQuestion('F4-1 甲');
  const t2 = await newQuestion('F4-1 乙');
  loginAs('gap-admin', 'admin');
  await crashAt(
    (table, row) => table === 'settings' && row.kind === 'operation'
      && row.type === 'transfer-owner' && row.fromId === 'gap-from' && row.steps?.includes(t1),
    () => data.transferOwner('question', 'gap-from', 'gap-to'),
  );
  const op = (await data.listOperations({ type: 'transfer-owner' })).find((x) => x.fromId === 'gap-from' && x.status === 'running');
  assert.equal((await rawQuestion(t1)).ownerId, 'gap-to', '中断现场：首题已换归属');
  assert.equal((await rawQuestion(t2)).ownerId, 'gap-from');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op.opId)?.ok, true);
  assert.equal((await rawQuestion(t1)).ownerId, 'gap-from');
  assert.equal((await rawDoc(t1)).ownerId, 'gap-from', '恢复后再次核对题目与搜索索引归属一致');
  assert.equal((await rawDoc(t2)).ownerId, 'gap-from');
});

await test('F4-2 transferOwner 第二题归属修改成功后、操作记录更新前关闭：题与索引均回滚一致', async () => {
  loginAs('gap-from', 'teacher');
  const t1 = await newQuestion('F4-2 甲');
  const t2 = await newQuestion('F4-2 乙');
  loginAs('gap-admin', 'admin');
  await crashAt(
    (table, row) => table === 'settings' && row.kind === 'operation'
      && row.type === 'transfer-owner' && row.fromId === 'gap-from' && row.steps?.includes(t2),
    () => data.transferOwner('question', 'gap-from', 'gap-to'),
  );
  const op = (await data.listOperations({ type: 'transfer-owner' })).find((x) => x.fromId === 'gap-from' && x.status === 'running');
  assert.equal(op.steps.length, 1, '中断现场：steps 只记首题');
  assert.equal((await rawQuestion(t2)).ownerId, 'gap-to', '中断现场：第二题已换归属');
  const rec = await recovery.recoverPendingOperations();
  assert.equal(rec.results.find((x) => x.operationId === op.opId)?.ok, true);
  assert.equal((await rawQuestion(t1)).ownerId, 'gap-from');
  assert.equal((await rawQuestion(t2)).ownerId, 'gap-from');
  assert.equal((await rawDoc(t1)).ownerId, 'gap-from');
  assert.equal((await rawDoc(t2)).ownerId, 'gap-from');
});

await test('F4-3 transferOwner 搜索索引更新到一半失败：不得标记完成，写待恢复记录', async () => {
  loginAs('gap-from', 'teacher');
  const t1 = await newQuestion('F4-3 甲');
  const t2 = await newQuestion('F4-3 乙');
  loginAs('gap-admin', 'admin');
  fault = (table, row) => table === 'searchDoc' && row.id === t2 && row.ownerId === 'gap-to';
  await assert.rejects(() => data.transferOwner('question', 'gap-from', 'gap-to'), (e) => e?.code === 'E_TRANSFER_INDEX' || Boolean(e?.operationId));
  fault = null;
  const op = (await data.listOperations({ type: 'transfer-owner' })).find((x) => x.fromId === 'gap-from');
  assert.notEqual(op.status, 'done', '未确认同步完成不得标记操作完成');
  assert.equal(op.status, 'needs_recovery');
  assert.ok(op.indexPending?.length, '操作记录留下明确待恢复明细');
  assert.ok((await search.pendingIndexItems()).some((x) => x.questionId === t2), '搜索待补队列留下可重试记录');
  assert.equal((await rawQuestion(t1)).ownerId, 'gap-from', '题目归属已回滚');
  assert.equal((await rawQuestion(t2)).ownerId, 'gap-from');
  assert.equal((await rawDoc(t1)).ownerId, 'gap-from', '索引归属与题目一致');
  assert.equal((await rawDoc(t2)).ownerId, 'gap-from');
});

await test('F4-4 / F4-5 transferOwner 恢复时索引再次失败，重开后恢复成功且题与索引一致', async () => {
  loginAs('gap-from', 'teacher');
  const t1 = await newQuestion('F4-4 甲');
  const t2 = await newQuestion('F4-4 乙');
  const q1 = await rawQuestion(t1);
  const q2 = await rawQuestion(t2);
  loginAs('gap-admin', 'admin');
  const op = await data.startOperation({
    type: 'transfer-owner', table: 'question', fromId: 'gap-from', toId: 'gap-to',
    ids: [t1, t2],
    originals: [{ id: t1, ownerId: q1.ownerId, rev: q1.rev }, { id: t2, ownerId: q2.ownerId, rev: q2.rev }],
    steps: [],
  });
  await adapter.put('question', { ...q1, ownerId: 'gap-to', rev: (q1.rev ?? 0) + 1 });
  await adapter.put('question', { ...q2, ownerId: 'gap-to', rev: (q2.rev ?? 0) + 1 });
  await adapter.put('searchDoc', { ...(await rawDoc(t1)), ownerId: 'gap-to' });
  await adapter.put('searchDoc', { ...(await rawDoc(t2)), ownerId: 'gap-to' });
  await data.saveOperation({ ...op, steps: [t1, t2] });

  // 恢复时索引再次失败
  fault = (table, row) => table === 'searchDoc' && row.id === t2;
  const first = await recovery.recoverPendingOperations();
  fault = null;
  const r1 = first.results.find((x) => x.operationId === op.opId);
  assert.equal(r1?.ok, false);
  assert.equal(r1?.status, 'needs_recovery', '索引再次失败不得标记完成');
  assert.ok(r1?.indexPending?.length, '留下待恢复记录');

  // 重开后恢复成功
  const second = await recovery.recoverPendingOperations();
  assert.equal(second.remaining, 0);
  assert.equal((await rawQuestion(t1)).ownerId, 'gap-from');
  assert.equal((await rawQuestion(t2)).ownerId, 'gap-from');
  assert.equal((await rawDoc(t1)).ownerId, 'gap-from', '恢复后再次核对题目与索引归属一致');
  assert.equal((await rawDoc(t2)).ownerId, 'gap-from');
});

await test('F4-6 主管理员仍能管理教师私有题并执行移交，普通教师被拒', async () => {
  loginAs('gap-private-teacher', 'teacher');
  const p1 = await newQuestion('F4-6 教师私有题');
  await assert.rejects(() => data.transferOwner('question', 'gap-private-teacher', 'gap-to'), { code: 'E_FORBIDDEN' }, '普通教师不能移交');
  loginAs('gap-admin', 'admin');
  assert.ok(await data.get('question', p1), '主管理员仍能管理教师私有题');
  const res = await data.transferOwner('question', 'gap-private-teacher', 'gap-to');
  assert.equal(res.moved, 1);
  const op = await data.getOperation(res.operationId);
  assert.equal(op.status, 'done');
  assert.equal((await rawQuestion(p1)).ownerId, 'gap-to');
  assert.equal((await rawDoc(p1)).ownerId, 'gap-to');
  assert.equal((await search.pendingIndexItems()).length, 0);
});

console.log(`\n共 ${passed + failed} 项：通过 ${passed}，失败 ${failed}`);
