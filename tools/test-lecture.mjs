import { seedDemo } from './fixtures-demo.mjs';
﻿import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as lecture from '../src/modules/lecture/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\nlecture 测试\n');

const { id: qid } = await bank.save({ type: 'fill', stem: '求 $x^2-3x+2=0$ 的根', parts: [{ answer: '1,2' }] });
let lid;

await test('讲义：能建、能改标题', async () => {
  const r = await lecture.create({ title: '第一章' });
  lid = r.id;
  await lecture.rename(lid, '二次方程');
  assert.equal((await lecture.get(lid)).title, '二次方程');
});

await test('讲义：块能加、能排序、能删', async () => {
  await lecture.addBlock(lid, { type: 'heading', text: '一、回顾' });
  await lecture.addBlock(lid, { type: 'text', text: '因式分解' });
  await lecture.addBlock(lid, { type: 'question', questionId: qid, showAnswer: true });
  assert.equal((await lecture.get(lid)).blocks.length, 3);

  await lecture.moveBlock(lid, 0, 1);
  assert.equal((await lecture.get(lid)).blocks[0].type, 'text');

  await lecture.removeBlock(lid, 0);
  assert.equal((await lecture.get(lid)).blocks.length, 2);
});

await test('讲义：题目块必须带题目', async () => {
  await assert.rejects(() => lecture.addBlock(lid, { type: 'question' }), (e) => e.code === 'E_VALIDATION');
});

await test('讲义：布尔字段能切换（显示/隐藏答案）', async () => {
  const l = await lecture.get(lid);
  const idx = l.blocks.findIndex((b) => b.type === 'question');
  await lecture.updateBlock(lid, idx, { showAnswer: false });
  assert.equal((await lecture.get(lid)).blocks[idx].showAnswer, false);
});

await test('讲义：导出 docx 是合法 zip，含标题与题干', async () => {
  const r = await lecture.exportDocx(lid);
  const dv = new DataView(r.bytes.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  const xml = new TextDecoder().decode(r.bytes);
  assert.ok(xml.includes('二次方程'));
  assert.ok(xml.includes('word/document.xml'));
  assert.equal(r.fileName.endsWith('.docx'), true);
  assert.equal(r.questions, 1);
});

await test('讲义：题目被删后导出不崩', async () => {
  await data.remove('question', qid);
  const r = await lecture.exportDocx(lid);
  const xml = new TextDecoder().decode(r.bytes);
  assert.ok(xml.includes('题目已删除'));
  await data.restore('question', qid);
});

console.log(`\n通过 ${passed} 项\n`);
