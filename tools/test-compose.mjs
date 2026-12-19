import { seedDemo } from './fixtures-demo.mjs';
// compose（组卷）测试：选题篮成卷、调序/分值、导出 docx 合法性
// 用法：node tools/test-compose.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\ncompose 模块测试\n');

const mk = (stem, type, difficulty) => bank.save({
  type, stem, difficulty, parts: [{ answer: '答案', score: 5 }], subject: 'math',
});

let q1, q2, q3;

await test('准备：建 3 道题并放进选题篮', async () => {
  q1 = (await mk('第一题：集合运算', 'choice', 'easy')).id;
  q2 = (await mk('第二题：函数单调性', 'fill', 'medium')).id;
  q3 = (await mk('第三题：导数综合', 'solve', 'hard')).id;
  await bank.cartAdd(q1); await bank.cartAdd(q2); await bank.cartAdd(q3);
  assert.equal((await bank.cart()).length, 3);
});

let paperId;

await test('从选题篮生成卷子：3 题、总分自动算', async () => {
  const { id } = await compose.fromCart({ title: '测试卷 A' });
  paperId = id;
  const p = await compose.get(paperId);
  assert.equal(p.items.length, 3);
  assert.ok(p.items.reduce((n, i) => n + i.score, 0) > 0);
  assert.equal(p.header.totalScore, p.items.reduce((n, i) => n + i.score, 0));
});

await test('调整顺序：上移/下移真的换位置', async () => {
  const before = (await compose.get(paperId)).items.map((i) => i.questionId);
  await compose.moveItem(paperId, before[1], -1);
  const after = (await compose.get(paperId)).items.map((i) => i.questionId);
  assert.deepEqual(after.slice(0, 2), [before[1], before[0]]);
});

await test('改分值：总分跟着变', async () => {
  await compose.setScore(paperId, q1, 20);
  const p = await compose.get(paperId);
  assert.equal(p.items.find((i) => i.questionId === q1).score, 20);
  assert.equal(p.header.totalScore, p.items.reduce((n, i) => n + i.score, 0));
});

await test('移出题目', async () => {
  await compose.removeItem(paperId, q2);
  assert.equal((await compose.get(paperId)).items.length, 2);
});

await test('导出 docx：是合法 zip（PK 头 + 中央目录 + 三个必需文件）', async () => {
  const { bytes, fileName } = await compose.exportDocx(paperId);
  assert.ok(bytes.length > 500, '内容不能是空的');
  assert.equal(fileName.endsWith('.docx'), true);

  const dv = new DataView(bytes.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50, '应以 ZIP 本地文件头开头');
  const text = new TextDecoder('utf-8').decode(bytes);
  assert.ok(text.includes('[Content_Types].xml'));
  assert.ok(text.includes('word/document.xml'));
  assert.ok(text.includes('_rels/.rels'));
});

await test('docx 里包含卷子标题与题干', async () => {
  const { bytes } = await compose.exportDocx(paperId);
  const xml = new TextDecoder('utf-8').decode(bytes);
  assert.ok(xml.includes('测试卷 A'), '应含标题');
  assert.ok(xml.includes('集合运算') || xml.includes('导数综合'), '应含题干文字');
});

await test('题目被删后导出：不崩，标记"题目已删除"', async () => {
  const p = await compose.get(paperId);
  const victim = p.items[0].questionId;
  await data.remove('question', victim);
  const { bytes, missing } = await compose.exportDocx(paperId);
  assert.equal(missing.length, 1);
  const xml = new TextDecoder('utf-8').decode(bytes);
  assert.ok(xml.includes('题目已删除'));
  await data.restore('question', victim);
});

await test('按条件抽题：能抽到题；空条件报 E_EMPTY', async () => {
  const { id } = await compose.generate({
    title: '条件卷',
    criteria: [{ type: 'choice', difficulty: 'easy', count: 1 }],
  });
  assert.ok((await compose.get(id)).items.length >= 1);
  await assert.rejects(() => compose.generate({ criteria: [] }), (e) => e.code === 'E_EMPTY');
});

await test('选题篮为空时报 E_EMPTY', async () => {
  await bank.cartClear();
  await assert.rejects(() => compose.fromCart({ title: 'x' }), (e) => e.code === 'E_EMPTY');
});

console.log(`\n通过 ${passed} 项\n`);
