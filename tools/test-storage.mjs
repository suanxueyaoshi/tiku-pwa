import { seedDemo } from './fixtures-demo.mjs';
﻿import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as textbook from '../src/modules/textbook/index.js';
import * as board from '../src/modules/board/index.js';
import * as migrate from '../src/modules/migrate/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n存储清理测试\n');

await test('概况：能统计各表条数', async () => {
  await bank.save({ type: 'fill', stem: '题目甲', parts: [{ answer: '1' }] });
  await bank.save({ type: 'fill', stem: '题目乙', parts: [{ answer: '2' }] });
  const st = await migrate.storageStats();
  assert.equal(st.tables.question.count, 2);
});

await test('清理原文档：题目和卷子不受影响', async () => {
  await data.put('sourceDoc', { name: 'a.docx', dataUrl: 'data:x;base64,' + 'A'.repeat(4000), size: 3000, importedAt: Date.now() });
  const { rows } = await bank.list({});
  for (const q of rows) await bank.cartAdd(q.id);
  await compose.fromCart({ title: '保护测试卷' });

  const r = await migrate.pruneFiles('sourceDoc');
  assert.equal(r.removed, 1);
  assert.equal((await bank.list({})).total, 2, '题目必须还在');
  assert.equal((await compose.list()).length, 1, '卷子必须还在');
});

await test('清理课本文件：题目不受影响', async () => {
  await textbook.addFile({ name: 'k.pdf', mime: 'application/pdf', blob: new Blob([new Uint8Array(2000)]), size: 2000 });
  const r = await migrate.pruneFiles('textbook');
  assert.equal(r.removed, 1);
  assert.equal((await bank.list({})).total, 2);
});

await test('不进文件表就删不了：清理题目表会被拒', async () => {
  await assert.rejects(() => migrate.pruneFiles('question'), (e) => e.code === 'E_VALIDATION');
  await assert.rejects(() => migrate.deleteFile('paper', 'x'), (e) => e.code === 'E_VALIDATION');
});

await test('回收站：能数出来，清空时删除未引用题并保留仍被试卷引用的题', async () => {
  const { rows } = await bank.list({});
  await bank.remove(rows[0].id); // 这道题已进入试卷，不能物理删除
  const orphan = await bank.save({ type: 'fill', stem: '未被引用的回收站测试题', parts: [{ answer: '3' }] });
  await bank.remove(orphan.id);
  assert.equal((await migrate.trashStats()).count, 2);
  assert.equal((await bank.list({})).total, 1);
  const r = await migrate.emptyTrash();
  assert.equal(r.removed, 1, '未被引用的题目应彻底删除');
  assert.ok(r.blocked.some((x) => x.id === rows[0].id), '仍被试卷引用的题目必须保留并说明原因');
  assert.equal((await bank.list({})).total, 1);
});

await test('黑板：能列出、能删，题目不受影响', async () => {
  const { id } = await board.create({ title: '临时黑板' });
  await board.addStroke(id, { points: [{ x: 1, y: 1 }] });
  const list = await migrate.listBoards();
  assert.equal(list.length, 1);
  await migrate.deleteBoard(id);
  assert.equal((await migrate.listBoards()).length, 0);
  assert.equal((await bank.list({})).total, 1);
});

console.log(`\n通过 ${passed} 项\n`);
