import assert from 'node:assert/strict';
import { test, openFresh, passed } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n题库规矩测试\n');

const mk = (stem, extra = {}, opts = {}) => bank.save({
  type: 'fill', stem, difficulty: 'medium', parts: [{ answer: '1' }], subject: 'math', ...extra,
}, opts);

await test('新题默认是"已入库"，带批次号', async () => {
  const r = await mk('批次题一', {}, { batchId: 'b_001' });
  const q = await bank.get(r.id);
  assert.equal(q.stage, 'active');
  assert.equal(q.batchId, 'b_001');
});

await test('停用/恢复：状态切换，题目还在', async () => {
  const r = await mk('要停用的题');
  await bank.retire(r.id);
  assert.equal((await bank.get(r.id)).stage, 'retired');
  await bank.unretire(r.id);
  assert.equal((await bank.get(r.id)).stage, 'active');
});

await test('按批次列题、按批次撤回', async () => {
  await mk('批A-1', {}, { batchId: 'b_002' });
  await mk('批A-2', {}, { batchId: 'b_002' });
  await mk('批B-1', {}, { batchId: 'b_003' });
  assert.equal((await bank.listByBatch('b_002')).length, 2);

  const r = await bank.removeBatch('b_002');
  assert.equal(r.removed, 2);
  assert.equal((await bank.listByBatch('b_002')).length, 0, '撤销后查不到');
  assert.equal((await bank.listByBatch('b_003')).length, 1, '别的批次不受影响');
});

await test('最近批次：能列出批次和条数', async () => {
  const list = await bank.recentBatches();
  assert.ok(list.length >= 2);
  assert.ok(list.every((x) => x.batchId && x.count > 0));
});

await test('必填项检查：缺什么报什么（不拦保存）', async () => {
  const r = await mk('缺字段的题', { subject: '', grade: '', source: '' });
  const q = await bank.get(r.id);
  const miss = bank.missingFields(q);
  assert.ok(miss.includes('年级'));
  assert.ok(miss.includes('来源'));
  assert.equal(miss.includes('题型'), false, '题型是有的');
});

await test('删除仍是软删：进回收站还能恢复', async () => {
  const r = await mk('可恢复的题');
  await bank.remove(r.id);
  assert.equal((await bank.list({})).rows.some((x) => x.id === r.id), false);
  await data.restore('question', r.id);
  assert.equal((await bank.get(r.id)).id, r.id);
});

await test('校对填的年级/来源，入库后留在题上', async () => {
  const importer = await import('../src/modules/importer/index.js');
  const proof = await import('../src/modules/proof/index.js');
  const { readFileSync } = await import('node:fs');
  const r = await importer.importDocx(new Uint8Array(readFileSync('tools/fixtures/示例试卷.docx')), { fileName: 'a.docx' });
  const drafts = (await proof.list()).filter((d) => d.batchId === r.batchId || true);
  const d = drafts[0];
  await proof.update(d.id, { grade: '高一', source: '真题' });
  await proof.approve(d.id);
  const q = (await bank.list({})).rows.find((x) => x.batchId === r.batchId);
  assert.equal(q.grade, '高一');
  assert.equal(q.source, '真题');
});

await test('必填项体检：填齐了就不报缺', async () => {
  const { id } = await bank.save({
    type: 'choice', stem: '完整题', difficulty: 'easy', subject: 'math',
    grade: '高一', source: '模拟', parts: [{ answer: 'A' }],
  });
  assert.deepEqual(bank.missingFields(await bank.get(id)), []);
});console.log(`\n通过 ${passed} 项\n`);
