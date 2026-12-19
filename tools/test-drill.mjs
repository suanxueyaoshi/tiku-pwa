import { seedDemo } from './fixtures-demo.mjs';
﻿// 刷题：开一轮 → 答题判分 → 统计 → 错题重练
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as concept from '../src/modules/concept/index.js';
import * as drill from '../src/modules/drill/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n刷题测试\n');

const c = await concept.create({ name: '函数与导数' });
let q1, q2, q3;
await test('准备：3 道选择题（2 道挂知识点）', async () => {
  q1 = await bank.save({ type: 'choice', stem: '题一', options: ['A．1', 'B．2'], parts: [{ answer: 'A', solution: '因为…' }], difficulty: 'easy', conceptIds: [c.id] });
  q2 = await bank.save({ type: 'choice', stem: '题二', options: ['A．1', 'B．2'], parts: [{ answer: 'B' }], difficulty: 'hard', conceptIds: [c.id] });
  q3 = await bank.save({ type: 'choice', stem: '题三', options: ['A．1', 'B．2'], parts: [{ answer: 'A' }] });
  assert.ok(q1.id && q2.id && q3.id);
});

await test('随机刷：能开出 N 题，并生成一条 attempt', async () => {
  const s = await drill.start({ count: 2 });
  assert.equal(s.count, 2);
  assert.ok(s.attemptId, '没有 attemptId');
  assert.equal(s.questions.length, 2);
});

await test('按知识点刷：只出挂该知识点的题', async () => {
  const s = await drill.start({ mode: 'concept', conceptIds: [c.id], count: 10 });
  assert.equal(s.count, 2);
  for (const q of s.questions) assert.ok((q.conceptIds ?? []).includes(c.id));
});

await test('按难度筛：只出 easy', async () => {
  const s = await drill.start({ conceptIds: [c.id], difficulty: 'easy', count: 10 });
  assert.equal(s.count, 1);
  assert.equal(s.questions[0].id, q1.id);
});

await test('答对：判 true + 有解析', async () => {
  const s = await drill.start({ count: 1 });
  const r = await drill.answer(s.attemptId, q1.id, 'A');
  assert.equal(r.correct, true);
  assert.equal(r.solution, '因为…');
});

await test('答错：判 false + 给出正确答案', async () => {
  const s = await drill.start({ count: 1 });
  const r = await drill.answer(s.attemptId, q1.id, 'B');
  assert.equal(r.correct, false);
  assert.equal(r.answer, 'A');
  assert.ok(r.expected);
});

await test('统计：对/错各自计数', async () => {
  const s = await drill.start({ count: 2 });
  await drill.answer(s.attemptId, q1.id, 'A');   // 对
  await drill.answer(s.attemptId, q3.id, 'B');   // 错
  const p = await drill.progress(s.attemptId);
  assert.equal(p.answered, 2);
  assert.equal(p.right, 1);
  assert.equal(p.wrong, 1);
});

await test('交卷：attempt 有结束时间', async () => {
  const s = await drill.start({ count: 1 });
  await drill.answer(s.attemptId, q1.id, 'A');
  const r = await drill.finish(s.attemptId);
  assert.ok(r?.ok !== false);
  const row = await data.get('attempt', s.attemptId);
  assert.ok(row.finishedAt, '没写 finishedAt');
});

await test('错题重练：只出之前答错的题', async () => {
  // 用两道新题做干净对照（前面的测试已经把 q1 答错过，不能拿来当"没答错"）
  const qWrong = await bank.save({ type: 'choice', stem: '专门答错的题', options: ['A．1', 'B．2'], parts: [{ answer: 'A' }] });
  const qRight = await bank.save({ type: 'choice', stem: '专门答对的题', options: ['A．1', 'B．2'], parts: [{ answer: 'A' }] });

  const s = await drill.start({ count: 1 });
  await drill.answer(s.attemptId, qWrong.id, 'B');   // 错
  await drill.answer(s.attemptId, qRight.id, 'A');   // 对

  const ids = (await drill.wrongQuestions(20)).map((q) => q.id);
  assert.ok(ids.includes(qWrong.id), '答错的题应在错题里');
  assert.ok(!ids.includes(qRight.id), '答对的题不该在错题里');
});

await test('题数夹紧：要 999 题最多给 50，要 0 题给 1', async () => {
  const big = await drill.start({ count: 999 });
  assert.ok(big.count >= 1 && big.count <= 50, `实际给了 ${big.count} 题`);
  const small = await drill.start({ count: 0 });
  assert.equal(small.count, 1);
});

await test('没登录就报 E_AUTH', async () => {
  await auth.logout();
  await assert.rejects(() => drill.start({ count: 1 }), (e) => e.code === 'E_AUTH');
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
});

await test('模块自述：implemented = true', () => {
  assert.equal(drill.describe().implemented, true);
});

console.log(`\n通过 ${passed} 项\n`);
