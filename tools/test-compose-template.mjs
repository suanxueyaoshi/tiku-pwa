import { seedDemo } from './fixtures-demo.mjs';
﻿// 组卷：模板 + 导出格式
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import { listTemplates, applyPlan, TEMPLATES } from '../src/modules/compose/templates.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n组卷模板/导出测试\n');

let paperId;
await test('准备：3 道选择题 + 2 道解答题', async () => {
  for (let i = 1; i <= 3; i++) {
    const q = await bank.save({ type: 'choice', stem: `选择题${i}`, options: ['A．1', 'B．2'], parts: [{ answer: 'A' }] });
    await bank.cartAdd(q.id);
  }
  for (let i = 1; i <= 2; i++) {
    const q = await bank.save({ type: 'solve', stem: `解答题${i}`, parts: [{ answer: '略' }] });
    await bank.cartAdd(q.id);
  }
  const r = await compose.fromCart({ title: '模板测试卷' });
  paperId = r.id;
  assert.ok(paperId);
});

await test('模板清单至少有 4 套', () => {
  const list = listTemplates();
  assert.ok(list.length >= 4);
  assert.ok(list.every((t) => t.key && t.name && t.desc));
});

await test('套用「标准期中卷」：按题型分段 + 分值正确', async () => {
  await compose.applyTemplate(paperId, 'midterm');
  const p = await compose.get(paperId);
  assert.equal(p.items.length, 5);
  const choice = p.items.filter((it) => it.group === '一、选择题');
  const solve = p.items.filter((it) => it.group === '三、解答题');
  assert.equal(choice.length, 3);
  assert.equal(solve.length, 2);
  assert.equal(choice[0].score, 5);
  assert.equal(solve[0].score, 10);
  assert.equal(p.header.duration, 120);
});

await test('选择题排在解答题前面（不管原来顺序）', async () => {
  const p = await compose.get(paperId);
  const firstSolve = p.items.findIndex((it) => it.group === '三、解答题');
  const lastChoice = p.items.map((it) => it.group).lastIndexOf('一、选择题');
  assert.ok(lastChoice < firstSolve);
});

await test('套用「课后作业」：一段到底、统一 5 分', async () => {
  await compose.applyTemplate(paperId, 'homework');
  const p = await compose.get(paperId);
  assert.equal(new Set(p.items.map((i) => i.group)).size, 1);
  assert.ok(p.items.every((i) => i.score === 5));
});

await test('导出 HTML：单文件、含题干、不依赖外部资源', async () => {
  const r = await compose.exportHtml(paperId);
  assert.ok(r.fileName.endsWith('.html'));
  assert.ok(r.text.includes('选择题1'));
  assert.ok(r.text.startsWith('<!DOCTYPE html'));
  assert.ok(!/<script/i.test(r.text), '不能带脚本');
  assert.ok(!/https?:\/\//.test(r.text), '不能引用外部资源（离线要能看）');
});

await test('导出 HTML：关掉答案就不出现"答案："', async () => {
  await compose.setWithAnswers(paperId, false);
  const r = await compose.exportHtml(paperId);
  assert.ok(!r.text.includes('答案：'));
  await compose.setWithAnswers(paperId, true);
  const r2 = await compose.exportHtml(paperId);
  assert.ok(r2.text.includes('答案：'));
});

await test('导出纯文本：编号连续、带分值', async () => {
  const r = await compose.exportText(paperId);
  assert.ok(r.fileName.endsWith('.txt'));
  assert.ok(r.text.includes('1. 选择题1'));
  assert.ok(r.text.includes('(5 分)'));
});

await test('不存在的模板要报错', async () => {
  await assert.rejects(() => compose.applyTemplate(paperId, 'nope'), (e) => /没有这个模板/.test(e.message));
});
console.log(`\n通过 ${passed} 项\n`);
