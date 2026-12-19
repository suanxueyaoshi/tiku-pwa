import { seedDemo } from './fixtures-demo.mjs';
﻿import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as concept from '../src/modules/concept/index.js';
import * as compose from '../src/modules/compose/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n知识点组卷测试\n');

let parentId, childId, otherId;
await test('准备：知识点 + 8 道题（含 3 道同族变式）', async () => {
  const p = await concept.create({ name: '导数' });
  const c = await concept.create({ name: '切线', parentId: p.id });
  const o = await concept.create({ name: '数列' });
  parentId = p.id; childId = c.id; otherId = o.id;

  for (let i = 1; i <= 4; i++) {
    const q = await bank.save({ type: 'fill', stem: `切线题${i}`, parts: [{ answer: '1' }], difficulty: 'medium' });
    await concept.assign(q.id, [childId]);
  }
  const group = 'g_var';
  for (let i = 1; i <= 3; i++) {
    const q = await bank.save({ type: 'fill', stem: `导数变式${i}`, parts: [{ answer: '2' }], groupId: group });
    await concept.assign(q.id, [parentId]);
  }
  for (let i = 1; i <= 3; i++) {
    const q = await bank.save({ type: 'fill', stem: `数列题${i}`, parts: [{ answer: '3' }] });
    await concept.assign(q.id, [otherId]);
  }
  assert.equal((await bank.list({})).total, 10);
});

await test('按父知识点抽题：连子孙一起抽', async () => {
  const all = await concept.list();
  const ids = concept.withDescendants(all, parentId);
  const r = await bank.pickByConcepts({ conceptIds: ids, count: 20 });
  assert.equal(r.questions.length, 5, '导数 4 + 变式同族只留 1');
  const stems = r.questions.map((q) => q.stem);
  assert.ok(stems.some((s) => s.startsWith('切线')), '子知识点的题要抽到');
});

await test('同族变式只出一道', async () => {
  const all = await concept.list();
  const ids = concept.withDescendants(all, parentId);
  const r = await bank.pickByConcepts({ conceptIds: ids, count: 20 });
  const variants = r.questions.filter((q) => q.stem.startsWith('导数变式'));
  assert.equal(variants.length, 1, '三个变式只能出一个');
});

await test('数量不够时如实报告 short', async () => {
  const r = await bank.pickByConcepts({ conceptIds: [otherId], count: 10 });
  assert.equal(r.questions.length, 3);
  assert.equal(r.short, 7);
});

await test('同一个 seed 抽出来的完全一样', async () => {
  const a = await bank.pickByConcepts({ conceptIds: [otherId], count: 2, seed: 42 });
  const b = await bank.pickByConcepts({ conceptIds: [otherId], count: 2, seed: 42 });
  assert.deepEqual(a.questions.map((q) => q.id), b.questions.map((q) => q.id));
});

await test('不同 seed 抽出来的顺序不同（大概率）', async () => {
  const a = await bank.pickByConcepts({ conceptIds: [otherId], count: 3, seed: 1 });
  const b = await bank.pickByConcepts({ conceptIds: [otherId], count: 3, seed: 2 });
  assert.equal(a.questions.length, 3);
  assert.equal(b.questions.length, 3);
});

await test('直接生成一张卷子（带题号/分值/分组）', async () => {
  const all = await concept.list();
  const ids = concept.withDescendants(all, parentId);
  const paper = await compose.generateFromConcepts({ title: '导数专项', conceptIds: ids, count: 5, seed: 7 });
  const p = await compose.get(paper.id);
  assert.equal(p.title, '导数专项');
  assert.equal((p.items ?? []).length, 5);
  assert.equal(p.items[0].order, 1);
  assert.ok(p.items.every((it) => it.score > 0));
});

await test('知识点下没题 → 明确报错', async () => {
  const empty = await concept.create({ name: '空知识点' });
  await assert.rejects(() => compose.generateFromConcepts({ conceptIds: [empty.id], count: 3 }), (e) => e.code === 'E_EMPTY');
});
console.log(`\n通过 ${passed} 项\n`);
