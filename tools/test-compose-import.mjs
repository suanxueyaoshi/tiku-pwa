import { seedDemo } from './fixtures-demo.mjs';
﻿import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as compose from '../src/modules/compose/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n上传卷子替换当前卷 测试\n');

const paper = await compose.create({ title: '上传测试卷' });

await test('传一份 docx：题数 > 0，且卷子被整体替换', async () => {
  const bytes = new Uint8Array(readFileSync('_产出/2025年山东省春季高考数学-题库导出.docx'));
  const r = await compose.importIntoPaper(paper.id, { fileName: 'x.docx', bytes, keepAnswers: false });
  assert.ok(r.count > 0, '应该解析出题目');
  const p = await compose.get(paper.id);
  assert.equal(p.items.length, r.count);
  assert.equal(p.withAnswers, false, '选了"不要答案"，卷子应设为不印答案');
});

await test('"不要答案"时导出的 HTML 里没有"答案："', async () => {
  const r = await compose.exportHtml(paper.id);
  assert.ok(!r.text.includes('答案：'));
});

await test('保留答案时导出 HTML 有答案区', async () => {
  const pts = await compose.get(paper.id);
  await data.put('paper', { id: paper.id, withAnswers: true });
  const r = await compose.exportHtml(paper.id);
  assert.ok(r.text.includes('答案：'));
  await data.put('paper', { id: paper.id, withAnswers: false });
});

await test('解析结果按题型分了段（选择/填空/解答至少两段）', async () => {
  const p = await compose.get(paper.id);
  const groups = new Set(p.items.map((i) => i.group));
  assert.ok(groups.size >= 2, `实际分组：${[...groups].join('、')}`);
});

await test('套模板后总分能算出来（每题都有分值）', async () => {
  await compose.applyTemplate(paper.id, 'midterm');
  const p = await compose.get(paper.id);
  assert.ok(p.items.every((i) => Number(i.score) > 0));
});
console.log(`\n通过 ${passed} 项\n`);
