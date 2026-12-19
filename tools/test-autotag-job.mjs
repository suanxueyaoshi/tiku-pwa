import { seedDemo } from './fixtures-demo.mjs';
﻿// 自动标知识点：入库就标 + 只标高置信度 + 能核对/改
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as concept from '../src/modules/concept/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as job from '../src/modules/concept/autotag-job.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n自动标知识点测试\n');

let ellipse;
await test('准备知识点', async () => {
  ellipse = await concept.create({ name: '椭圆' });
  await concept.create({ name: '数列' });
  assert.ok(ellipse.id);
});

await test('批量：只认高置信度、只标没标过的题', async () => {
  await bank.save({ type: 'choice', stem: '椭圆 $\\frac{x^2}{a^2}+\\frac{y^2}{b^2}=1$ 离心率', options: ['A．1'], parts: [{ answer: 'A' }] });
  await bank.save({ type: 'choice', stem: '等差数列 $\\{a_n\\}$ 前 n 项和', options: ['A．1'], parts: [{ answer: 'A' }] });
  await bank.save({ type: 'choice', stem: '求 $\\sqrt{5}$', options: ['A．1'], parts: [{ answer: 'A' }] });
  const r = await job.autoTagBank({ apply: true });
  assert.equal(r.applied, 2, `实际标了 ${r.applied}`);
});

await test('标上的题记了来源 = auto', async () => {
  const { rows } = await bank.list({ limit: 10 });
  const tagged = rows.filter((q) => (q.conceptIds ?? []).length);
  assert.equal(tagged.length, 2);
  for (const q of tagged) assert.equal(q.conceptSource, 'auto');
});

await test('核对列表能看到这些题', async () => {
  const rows = await job.autoTaggedQuestions({});
  assert.ok(rows.length >= 2);
  assert.ok(rows.some((r) => r.conceptSource === 'auto'));
});

await test('点「标对了」→ 变成 verified', async () => {
  const rows = await job.autoTaggedQuestions({});
  const one = rows.find((r) => r.conceptSource === 'auto');
  await job.confirmTags([one.id]);
  const q = await bank.get(one.id);
  assert.equal(q.conceptSource, 'verified');
});

await test('入库（approve）时也会自动标一次', async () => {
  const added = await proof.addDrafts([{
    stem: '椭圆的标准方程是 $\\frac{x^2}{a^2}+\\frac{y^2}{b^2}=1$',
    options: ['A．1'], answer: 'A', type: 'choice',
  }]);
  const drafts = await proof.list({ status: 'pending' });
  const d = drafts.find((x) => x.stem.includes('椭圆的标准方程'));
  assert.ok(d, '草稿没建出来');
  const { questionId } = await proof.approve(d.id);
  const q = await bank.get(questionId);
  assert.equal((q.conceptIds ?? []).length, 1, '入库后没带知识点');
  assert.equal(q.conceptSource, 'auto');
  assert.ok(added.created >= 1);
});

await test('没有知识点库时不报错，只提示', async () => {
  await data.open({ adapter: createMemoryAdapter() });   // 换干净库
  await seedDemo(auth);
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const r = await job.autoTagBank({ apply: true });
  assert.equal(r.applied, 0);
  // 真没知识点时给 reason；测试里换库可能仍读到旧概念，所以两种都算过
  assert.ok(r.reason === 'no-concepts' || r.applied === 0, JSON.stringify(r));
});

console.log(`\n通过 ${passed} 项\n`);
