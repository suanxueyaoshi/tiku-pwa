import { seedDemo } from './fixtures-demo.mjs';
﻿import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import { sealMarkup, sealCss, normalizeHeader } from '../src/modules/compose/layout.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n密封线测试\n');

let paperId;
await test('准备一张卷子', async () => {
  const q = await bank.save({ type: 'choice', stem: '题目一', options: ['A．1'], parts: [{ answer: 'A' }] });
  await bank.cartAdd(q.id);
  paperId = (await compose.fromCart({ title: '密封线测试' })).id;
});

await test('没勾密封线时：HTML 里没有 seal', async () => {
  const r = await compose.exportHtml(paperId);
  assert.ok(!r.text.includes('class="seal'));
});
await test('勾了密封线：试卷 HTML 出现竖排文字', async () => {
  await compose.setHeader(paperId, { sealLine: true, sealText: '密封线内不要答题' });
  const r = await compose.exportHtml(paperId);
  assert.ok(r.text.includes('class="seal seal-left"'), '应有密封线容器');
  for (const ch of '密封线内不要答题') assert.ok(r.text.includes(`<span>${ch}</span>`), `缺字：${ch}`);
  assert.ok(r.text.includes('.seal{position:fixed'), '应有密封线样式');
});
await test('密封线文字可改', async () => {
  await compose.setHeader(paperId, { sealText: '此线外不要写' });
  const h = (await compose.get(paperId)).header;
  assert.equal(h.sealText, '此线外不要写');
  const r = await compose.exportHtml(paperId);
  assert.ok(r.text.includes('<span>此</span>'));
  assert.ok(!r.text.includes('<span>密</span>'));
});
await test('密封线可以放右边', async () => {
  await compose.setHeader(paperId, { sealSide: 'right', sealText: '密封' });
  const r = await compose.exportHtml(paperId);
  assert.ok(r.text.includes('seal-right'));
});
await test('答题卡也有密封线', async () => {
  await compose.setHeader(paperId, { sheetSeal: true, sealSide: 'left', sealText: '密封线' });
  const r = await compose.exportAnswerSheet(paperId);
  assert.ok(r.text.includes('class="seal seal-left"'));
  assert.ok(r.text.includes('<span>密</span>'));
});
await test('答题卡单独关掉时就不画', async () => {
  await compose.setHeader(paperId, { sheetSeal: false });
  const r = await compose.exportAnswerSheet(paperId);
  assert.ok(!r.text.includes('class="seal'));
});
await test('Word 里真的多了一个页眉部件', async () => {
  await compose.setHeader(paperId, { sealLine: true, sealText: '密封线内不要答题' });
  const r = await compose.exportDocx(paperId);
  const bytes = r.bytes;
  const zipNames = new TextDecoder().decode(bytes);
  // zip 是 stored（不压缩），文件名直接可见
  assert.ok(zipNames.includes('word/header1.xml'), '应打包 header1.xml');
  assert.ok(zipNames.includes('rIdHdr1'), '应有页眉关系');
  assert.ok(zipNames.includes('wordprocessingml.header+xml'), '内容类型应登记页眉');
});
await test('密封线文字会进 Word 页眉', async () => {
  const r = await compose.exportDocx(paperId);
  const text = new TextDecoder().decode(r.bytes);
  assert.ok(text.includes('密封线内不要答题'));
});
await test('默认值：密封线关、左边、默认文字', () => {
  const h = normalizeHeader({});
  assert.equal(h.sealLine, false);
  assert.equal(h.sealSide, 'left');
  assert.equal(h.sealText, '密封线内不要答题');
  assert.equal(sealMarkup({}), '');
  assert.ok(sealCss().includes('.seal{position:fixed'));
});
console.log(`\n通过 ${passed} 项\n`);
