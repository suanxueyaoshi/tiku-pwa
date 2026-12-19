import { seedDemo } from './fixtures-demo.mjs';
﻿import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import { sealMarkup, normalizeHeader } from '../src/modules/compose/layout.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n密封线：试卷/答题卡分开 + 距离可调\n');

let paperId;
await test('准备一张卷子', async () => {
  const q = await bank.save({ type: 'choice', stem: '题', options: ['A．1'], parts: [{ answer: 'A' }] });
  await bank.cartAdd(q.id);
  paperId = (await compose.fromCart({ title: 'T' })).id;
});

await test('默认：试卷没有密封线，答题卡有', async () => {
  const h = (await compose.get(paperId)).header ?? normalizeHeader({});
  const norm = normalizeHeader(h);
  assert.equal(norm.sealLine, false, '试卷默认不加');
  assert.equal(norm.sheetSeal, true, '答题卡默认加');
});

await test('只开答题卡：试卷 HTML 没有，答题卡 HTML 有', async () => {
  await compose.setHeader(paperId, { sealLine: false, sheetSeal: true, sealText: '密封线' });
  const paper = await compose.exportHtml(paperId);
  const sheet = await compose.exportAnswerSheet(paperId);
  assert.ok(!paper.text.includes('class="seal'), '试卷不该有密封线');
  assert.ok(sheet.text.includes('class="seal'), '答题卡该有密封线');
});

await test('只开试卷：反过来', async () => {
  await compose.setHeader(paperId, { sealLine: true, sheetSeal: false });
  const paper = await compose.exportHtml(paperId);
  const sheet = await compose.exportAnswerSheet(paperId);
  assert.ok(paper.text.includes('class="seal'), '试卷该有');
  assert.ok(!sheet.text.includes('class="seal'), '答题卡不该有');
});

await test('两个都开：两边都有', async () => {
  await compose.setHeader(paperId, { sealLine: true, sheetSeal: true });
  assert.ok((await compose.exportHtml(paperId)).text.includes('class="seal'));
  assert.ok((await compose.exportAnswerSheet(paperId)).text.includes('class="seal'));
});

await test('距离可设：写在 style 里（6mm → 20mm）', async () => {
  await compose.setHeader(paperId, { sealLine: true, sealOffset: 20 });
  const r = await compose.exportHtml(paperId);
  assert.ok(r.text.includes('left:20mm'), r.text.slice(0, 200));
});

await test('距离夹紧 0~40，乱填不崩', () => {
  assert.equal(normalizeHeader({ sealOffset: 99 }).sealOffset, 40);
  assert.equal(normalizeHeader({ sealOffset: -5 }).sealOffset, 0);
  assert.equal(normalizeHeader({ sealOffset: 'x' }).sealOffset, 0);
});

await test('放右边时距离照样生效', async () => {
  await compose.setHeader(paperId, { sealSide: 'right', sealOffset: 12 });
  const r = await compose.exportHtml(paperId);
  assert.ok(r.text.includes('right:12mm'));
});

await test('markup 在关掉时不产出任何东西', () => {
  assert.equal(sealMarkup({ sealLine: false, sheetSeal: false }, 'paper'), '');
  assert.equal(sealMarkup({ sealLine: false, sheetSeal: false }, 'sheet'), '');
});
console.log(`\n通过 ${passed} 项\n`);
