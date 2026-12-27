// D/E 批集中修复回归：权限、删除引用、材料清理、搜索索引恢复与批量回滚。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as search from '../src/modules/search/index.js';
import * as migrate from '../src/modules/migrate/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as account from '../src/modules/account/index.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; process.exitCode = 1; console.error(`  ✗ ${name}\n    ${error?.stack || error?.message || error}`); }
}

const adapter = createMemoryAdapter();
const faults = { put: null, hardDelete: null };
const originalPut = adapter.put.bind(adapter);
const originalHardDelete = adapter.hardDelete.bind(adapter);
adapter.put = async (table, row) => {
  if (faults.put && faults.put(table, row)) {
    const error = new Error('模拟写入故障');
    error.code = 'E_SIMULATED_WRITE';
    throw error;
  }
  return originalPut(table, row);
};
adapter.hardDelete = async (table, id) => {
  if (faults.hardDelete && faults.hardDelete(table, id)) {
    const error = new Error('模拟物理删除故障');
    error.code = 'E_SIMULATED_DELETE';
    throw error;
  }
  return originalHardDelete(table, id);
};
await data.open({ adapter });

async function loginAs(id, role = 'teacher') {
  await data.put('user', { id, role, name: id, status: 'active' });
  await data.put('settings', { id: 'session', userId: id, role, expiresAt: Date.now() + 3600000 });
  const session = await auth.session();
  assert.equal(session?.user?.id, id);
  return session;
}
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

const newQuestion = async (overrides = {}) => {
  const res = await bank.save({
    stem: `集中修复权限测试题 ${Math.random().toString(36).slice(2)}。`,
    type: 'fill', subject: 'math', options: [], parts: [{ no: '', stem: '', answer: 'A', solution: '', score: 5 }],
    difficulty: 'medium', source: '测试', tags: [], ...overrides,
  }, { force: true });
  return res.id;
};

await loginAs('perm-a', 'teacher');
await loginAs('perm-b', 'teacher');
await loginAs('perm-admin', 'admin');

console.log('\nA 批集中修复回归（D/E）\n');

/* ---------------- E. 权限与写保护 ---------------- */

await test('E4-E7 共享题只读不可改删：教师 B 不能改/删/恢复/永久删教师 A 的共享题', async () => {
  await loginAs('perm-a', 'teacher');
  const qid = await newQuestion({ stem: '共享题写权限测试。', visibility: 'school' });
  const original = await data.get('question', qid);

  await loginAs('perm-b', 'teacher');
  assert.equal((await data.get('question', qid)).id, qid, '共享题允许读取');
  await assert.rejects(
    () => data.put('question', { id: qid, stem: '教师乙尝试篡改共享题。' }),
    { code: 'E_FORBIDDEN' },
    '普通教师不能修改别人的共享题',
  );
  assert.equal((await data.get('question', qid)).stem, '共享题写权限测试。');
  await assert.rejects(() => data.remove('question', qid), { code: 'E_FORBIDDEN' }, '普通教师不能软删别人的共享题');
  await assert.rejects(() => data.hardDelete('question', qid), { code: 'E_FORBIDDEN' }, '普通教师不能永久删别人的共享题');

  await loginAs('perm-a', 'teacher');
  await data.remove('question', qid);
  await loginAs('perm-b', 'teacher');
  assert.equal((await data.trash('question')).some((row) => row.id === qid), false, '回收站不展示别人删除的共享题');
  await assert.rejects(() => data.restore('question', qid), { code: 'E_FORBIDDEN' }, '普通教师不能恢复别人的共享题');
  await assert.rejects(() => data.hardDelete('question', qid), { code: 'E_FORBIDDEN' });

  await loginAs('perm-admin', 'admin');
  const restored = await data.restore('question', qid);
  assert.equal(restored.ok, true, '最高权限管理员可恢复');
  const edited = await data.put('question', { id: qid, stem: '管理员管理的共享题。' });
  assert.ok(edited.rev >= 2);
  assert.equal((await data.get('question', qid)).ownerId, 'perm-a', '管理员修改不改变原归属');
});

await test('E10 最高权限管理员可读取和修改教师私有题，权限不被误降', async () => {
  await loginAs('perm-a', 'teacher');
  const qid = await newQuestion({ stem: '管理员最高权限私有题测试。', visibility: 'private' });
  await loginAs('perm-admin', 'admin');
  assert.equal((await data.get('question', qid)).id, qid, '管理员可读取教师私有题');
  await data.put('question', { id: qid, stem: '管理员修改后的私有题。' });
  assert.equal((await data.get('question', qid)).stem, '管理员修改后的私有题。');
  assert.equal((await data.get('question', qid)).ownerId, 'perm-a');
});

await test('E8 移交只能管理员执行；中途失败整批回滚不半移', async () => {
  await loginAs('transfer-from', 'teacher');
  const q1 = await newQuestion({ stem: '移交测试题甲。' });
  const q2 = await newQuestion({ stem: '移交测试题乙。' });
  await loginAs('transfer-from', 'teacher');
  await assert.rejects(
    () => data.transferOwner('question', 'transfer-from', 'perm-b'),
    { code: 'E_FORBIDDEN' },
    '普通教师不能直接调用数据层移交',
  );

  await loginAs('perm-admin', 'admin');
  faults.put = (table, row) => table === 'question' && row.id === q2 && row.ownerId === 'perm-b';
  await assert.rejects(
    () => data.transferOwner('question', 'transfer-from', 'perm-b'),
    /模拟写入故障/,
  );
  faults.put = null;
  assert.equal((await adapter.get('question', q1)).ownerId, 'transfer-from', '失败时第一题归属必须回滚');
  assert.equal((await adapter.get('question', q2)).ownerId, 'transfer-from', '失败时第二题归属不能被改');

  const moved = await data.transferOwner('question', 'transfer-from', 'perm-b');
  assert.ok(moved.moved >= 2);
  assert.equal((await adapter.get('question', q1)).ownerId, 'perm-b');
  assert.equal((await adapter.get('question', q2)).ownerId, 'perm-b');
});

await test('E7 data.put 更新已有 ID 先校验写权限；自己/管理员可正常更新', async () => {
  await loginAs('perm-a', 'teacher');
  const qid = await newQuestion({ stem: '更新权限校验题。' });
  await loginAs('perm-b', 'teacher');
  await assert.rejects(
    () => data.put('question', { id: qid, stem: '越权覆盖。' }),
    { code: 'E_FORBIDDEN' },
  );
  await loginAs('perm-a', 'teacher');
  await data.put('question', { id: qid, stem: '所有者正常修改。' });
  assert.equal((await data.get('question', qid)).stem, '所有者正常修改。');
});

await test('E9 内存适配器分页忽略已删记录；IndexedDB 适配器与之同序（updatedAt 索引 + 主键次序）', async () => {
  await loginAs('perm-a', 'teacher');
  const docs = [];
  for (let i = 0; i < 4; i += 1) {
    docs.push((await data.put('textbook', { title: `分页测试课本 ${i}`, subject: 'math', size: 10 })).id);
  }
  await data.remove('textbook', docs[1]);
  const page = await data.scan('textbook', { index: 'updatedAt', desc: true, offset: 0, limit: 10 });
  assert.equal(page.some((row) => row.id === docs[1]), false, '已删记录不能出现');
  assert.equal(page.length, 3, '保留 3 条未删记录');
  const next = await data.scan('textbook', { index: 'updatedAt', desc: true, offset: 1, limit: 2 });
  assert.equal(next.length, 2, 'offset 只按未删记录计算，分页不因墓碑少一条');

  const idbSrc = readFileSync(new URL('../src/modules/data/adapters/idb.js', import.meta.url), 'utf8');
  const memSrc = readFileSync(new URL('../src/modules/data/adapters/memory.js', import.meta.url), 'utf8');
  assert.match(idbSrc, /os\.createIndex\('updatedAt', 'updatedAt'/, 'IndexedDB 补齐 updatedAt 索引');
  assert.match(idbSrc, /const key = index \|\| 'updatedAt'/, 'IndexedDB 默认按 updatedAt');
  assert.match(idbSrc, /if \(!cur\.value\?\.deleted\)/, 'IndexedDB 游标先跳过已删记录');
  assert.match(memSrc, /localeCompare\(String\(b\?\.id/, '内存适配器同索引值按主键顺序');
});

/* ---------------- D. 引用保护、材料清理、索引恢复与批量回滚 ---------------- */

await test('D9/D10 永久删除先查引用；仍被讲义/档案/板书引用时拒绝且原题保留', async () => {
  await loginAs('perm-a', 'teacher');
  const qid = await newQuestion({ stem: '永久删除引用保护题。' });
  await data.put('paperArchive', { title: '引用档案', questionIds: [qid] });
  await data.remove('question', qid);
  await assert.rejects(() => data.hardDelete('question', qid), { code: 'E_REFERENCED' });
  assert.equal((await adapter.get('question', qid)).deleted, true, '被引用时题目仍留在回收站');
});

await test('A6 原件删除前检查草稿/正式题引用；被引用时拒绝或跳过清理', async () => {
  await loginAs('perm-a', 'teacher');
  const sourceDocId = await importer.saveSourceDoc('原件引用测试.pdf', new TextEncoder().encode('%PDF-1.4 test'), { kind: 'pdf' });
  const draft = await proof.addDrafts([{
    no: 'SRC-REF-1', stem: '原件引用测试草稿。', type: 'fill', subject: 'math', sourceDocId,
  }]);
  await assert.rejects(() => migrate.deleteFile('sourceDoc', sourceDocId), { code: 'E_REFERENCED' }, '草稿仍引用原件不能删');
  const skipped = await migrate.pruneFiles('sourceDoc', { olderThanDays: 0 });
  assert.ok(skipped.skipped >= 1, '清理必须跳过仍被引用的原件');
  assert.ok(await adapter.get('sourceDoc', sourceDocId), '被引用原件仍保留');

  await proof.removeDrafts([draft.ids[0]]);
  const cleaned = await migrate.pruneFiles('sourceDoc', { olderThanDays: 0 });
  assert.equal(cleaned.removed, 1);
  assert.equal(await adapter.get('sourceDoc', sourceDocId), null, '无引用后才被清理');

  // 其他教师私有题引用隐藏时也必须跳过，且不泄露引用细节
  const hiddenSourceId = await importer.saveSourceDoc('隐藏引用原件.pdf', new TextEncoder().encode('%PDF-hidden'), { kind: 'pdf' });
  await loginAs('perm-b', 'teacher');
  await data.put('question', {
    id: 'hidden-source-question', stem: '教师乙私有题引用原件。', type: 'fill', subject: 'math',
    sourceDocId: hiddenSourceId, visibility: 'private', parts: [],
  });
  await loginAs('perm-a', 'teacher');
  await assert.rejects(
    () => migrate.deleteFile('sourceDoc', hiddenSourceId),
    (error) => error.code === 'E_REFERENCED_HIDDEN' && !error.message.includes('hidden-source-question'),
  );
  const hiddenSkip = await migrate.pruneFiles('sourceDoc', { olderThanDays: 0 });
  assert.ok(hiddenSkip.skippedItems.some((item) => item.id === hiddenSourceId && item.reason === 'E_REFERENCED_HIDDEN'));
  assert.ok(await adapter.get('sourceDoc', hiddenSourceId));
});

await test('D6 删除草稿后清理无引用材料；仍被正式题引用的材料必须保留', async () => {
  await loginAs('perm-a', 'teacher');

  // 待校对材料组：删完草稿后材料应清理
  const pendingAdded = await proof.addDrafts([
    { no: 'MAT-CLEAN-1', stem: '待删材料题一。', type: 'fill', subject: 'math' },
    { no: 'MAT-CLEAN-2', stem: '待删材料题二。', type: 'fill', subject: 'math' },
  ]);
  const pendingGroup = await proof.groupAsMaterial(pendingAdded.ids[0], { count: 2, body: '待删材料正文。', title: '待删材料' });
  assert.ok(await adapter.get('material', pendingGroup.materialId));
  const removedPending = await proof.removeDrafts(pendingAdded.ids);
  assert.equal(removedPending.removed, 2);
  assert.equal(await adapter.get('material', pendingGroup.materialId), null, '草稿全删后不能留下孤儿材料');

  // 已入库材料题：清掉已处理草稿后，正式题仍引用的材料不能被误删
  const approvedAdded = await proof.addDrafts([
    { no: 'MAT-KEEP-1', stem: '保留材料题一。', type: 'fill', subject: 'math', answer: '1' },
    { no: 'MAT-KEEP-2', stem: '保留材料题二。', type: 'fill', subject: 'math', answer: '2' },
  ]);
  const keepGroup = await proof.groupAsMaterial(approvedAdded.ids[0], { count: 2, body: '正式题仍引用的材料。', title: '保留材料' });
  const approved1 = await approveWithConfirm(approvedAdded.ids[0]);
  await approveWithConfirm(approvedAdded.ids[1]);
  assert.equal((await bank.get(approved1.questionId)).materialId, keepGroup.materialId);
  const cleared = await proof.clearDone();
  assert.ok(cleared.cleared >= 2);
  assert.ok(await adapter.get('material', keepGroup.materialId), '正式题仍引用的材料必须保留');
  assert.equal(cleared.materialsRemoved, 0);
  assert.ok(cleared.materialsKept.some((item) => item.id === keepGroup.materialId));

  // 同组仍有待校对草稿时删除其中一道，也不能删共享材料
  const mixedAdded = await proof.addDrafts([
    { no: 'MAT-MIX-1', stem: '混合材料题一。', type: 'fill', subject: 'math' },
    { no: 'MAT-MIX-2', stem: '混合材料题二。', type: 'fill', subject: 'math' },
  ]);
  const mixedGroup = await proof.groupAsMaterial(mixedAdded.ids[0], { count: 2, body: '混合引用材料。', title: '混合材料' });
  await proof.removeDrafts([mixedAdded.ids[1]]);
  assert.ok(await adapter.get('material', mixedGroup.materialId), '同组还有草稿引用时不能删材料');
});

await test('D7/D8 删除撤销、回收站恢复都恢复搜索索引（含显式清墓碑）', async () => {
  await loginAs('perm-a', 'teacher');
  const qid = await newQuestion({ stem: '恢复索引关键词甲乙丙丁。' });
  const before = await adapter.get('searchDoc', qid);
  assert.ok(before && !before.deleted, '入库后应有搜索索引');

  const removed = await bank.remove(qid);
  assert.equal(removed.indexPending ?? false, false);
  assert.equal((await adapter.get('searchDoc', qid)).deleted, true, '软删后索引应标墓碑');
  const restored = await bank.restore(qid);
  assert.equal(restored.indexPending ?? false, false);
  const after = await adapter.get('searchDoc', qid);
  assert.equal(after.deleted, false, '恢复题目必须清掉搜索索引墓碑');
  assert.equal(after.deletedAt, null);
  const ids = await search.candidateIds({ keyword: '恢复索引关键词甲乙丙丁', limit: 100 });
  assert.ok(ids?.includes(qid), '恢复后应能重新搜到题目');

  const srcs = {
    bank: readFileSync(new URL('../src/screens/bank.js', import.meta.url), 'utf8'),
    answer: readFileSync(new URL('../src/screens/answer-fill.js', import.meta.url), 'utf8'),
    trash: readFileSync(new URL('../src/screens/trash.js', import.meta.url), 'utf8'),
    demo: readFileSync(new URL('../src/screens/demo-bank.js', import.meta.url), 'utf8'),
  };
  assert.match(srcs.bank, /bank\.restore\(id\)/, '题库撤销删除走带索引恢复的 bank.restore');
  assert.match(srcs.answer, /bank\.restore\(q\.id\)/, '补答案撤销删除走 bank.restore');
  assert.match(srcs.trash, /bank\.restore\(b\.dataset\.restore\)/, '回收站恢复走 bank.restore');
  assert.match(srcs.demo, /bankMod\.restore\(b\.dataset\.restore\)/, '演示题库恢复走 bank.restore');
});

await test('D4/D5 批量撤回中途失败：整批回滚到未删除状态并恢复索引', async () => {
  await loginAs('perm-a', 'teacher');
  const q1 = await newQuestion({ stem: '批量回滚测试题甲。', batchId: 'batch-rollback-test' });
  const q2 = await newQuestion({ stem: '批量回滚测试题乙。', batchId: 'batch-rollback-test' });
  assert.equal((await adapter.get('searchDoc', q1)).deleted, false);
  // 精确注入「第二道题删除失败」；批次操作记录的持久化写入不能算作题目故障。
  faults.put = (table, row) => (table === 'question' && row.id === q2 && row.deleted === true);
  await assert.rejects(
    () => bank.removeBatch('batch-rollback-test'),
    /模拟写入故障/,
  );
  faults.put = null;
  assert.equal((await adapter.get('question', q1)).deleted, false, '第一题必须回滚为未删除');
  assert.equal((await adapter.get('question', q2)).deleted, false, '第二题保持未删除');
  assert.equal((await adapter.get('searchDoc', q1)).deleted, false, '回滚后第一题索引必须恢复');
  assert.equal((await adapter.get('searchDoc', q2)).deleted, false);

  const ok = await bank.removeBatch('batch-rollback-test');
  assert.equal(ok.removed, 2);
  assert.equal((await adapter.get('question', q1)).deleted, true);
  assert.equal((await adapter.get('question', q2)).deleted, true);
  // 清理测试数据
  await bank.restore(q1);
  await bank.restore(q2);
});

await test('账号边界：最后一个管理员不能降级；内容不能移交给学生或停用账号', async () => {
  await loginAs('perm-admin', 'admin');
  await assert.rejects(
    () => account.setRole('perm-admin', 'teacher'),
    { code: 'E_FORBIDDEN' },
    '最后一个管理员不能被降级',
  );
  await data.put('user', { id: 'perm-student-target', role: 'student', name: '学生目标', status: 'active' });
  await data.put('user', { id: 'perm-disabled-target', role: 'teacher', name: '停用老师', status: 'disabled' });
  await assert.rejects(
    () => account.transfer('perm-a', 'perm-student-target', 'bank'),
    { code: 'E_FORBIDDEN' },
    '不能把内容移交给学生',
  );
  await assert.rejects(
    () => account.transfer('perm-a', 'perm-disabled-target', 'bank'),
    { code: 'E_FORBIDDEN' },
    '不能把内容移交给停用账号',
  );
});

await test('F4 修改答案也会同步搜索索引（candidate 词项与正式题一致）', async () => {
  await loginAs('perm-a', 'teacher');
  const qid = await newQuestion({ stem: '答案索引同步测试题。' });
  await bank.applyAnswer(qid, { answer: '唯一定制答案甲乙丙丁', solution: '唯一定制解析戊己庚辛' });
  const doc = await adapter.get('searchDoc', qid);
  assert.ok(doc && !doc.deleted, '搜索索引必须存在');
  assert.ok(String(doc.fields?.answer ?? '').includes('唯一定制答案甲乙丙丁'), '答案修改后索引字段必须同步');
  const found = await search.candidateIds({ keyword: '唯一定制答案甲乙丙丁', limit: 50 });
  assert.ok(found?.includes(qid), '按新答案关键词应能搜到这道题');
});

await test('系统表保护：通用接口不能降级/删除最后管理员，不能物理删除 user/class/audit/settings', async () => {
  await loginAs('perm-admin', 'admin');
  await assert.rejects(
    () => data.put('user', { id: 'perm-admin', role: 'teacher' }),
    { code: 'E_FORBIDDEN' },
    '通用 put 不能把最后管理员降级',
  );
  await assert.rejects(
    () => data.put('user', { id: 'perm-admin', status: 'disabled' }),
    { code: 'E_FORBIDDEN' },
    '通用 put 不能停用最后管理员',
  );
  await assert.rejects(() => data.remove('user', 'perm-admin'), { code: 'E_FORBIDDEN' }, '管理员不能删除自己');
  for (const table of ['user', 'class', 'audit', 'settings']) {
    await assert.rejects(
      () => data.hardDelete(table, 'any-id'),
      { code: 'E_FORBIDDEN' },
      `通用 hardDelete 必须拒绝系统表 ${table}`,
    );
  }
  await loginAs('perm-a', 'teacher');
  await assert.rejects(() => data.remove('user', 'perm-b'), { code: 'E_FORBIDDEN' }, '普通教师不能删除账号');
  await assert.rejects(() => data.hardDelete('audit', 'any-id'), { code: 'E_FORBIDDEN' });
});

console.log(`\n通过 ${passed} 项，失败 ${failed} 项\n`);
if (failed) process.exitCode = 1;
