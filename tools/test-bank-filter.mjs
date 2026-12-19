import { seedDemo } from './fixtures-demo.mjs';
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ${name}`); }
  catch (e) { console.error(`  ${name}\n    ${e.message}`); process.exitCode = 1; }
}
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n筛选测试\n');

const mk = (stem, extra = {}, opts = {}) => bank.save({
  type: 'fill', stem, difficulty: 'medium', parts: [{ answer: '1' }], subject: 'math', ...extra,
}, opts);

await mk('高一真题', { grade: '高一', source: '真题' }, { batchId: 'b_a' });
await mk('高三模拟', { grade: '高三', source: '模拟' }, { batchId: 'b_a' });
await mk('初三自编', { grade: '初三', source: '自编' }, { batchId: 'b_b' });
const r = await mk('高一旧题', { grade: '高一', source: '真题' }, { batchId: 'b_b' });
await bank.retire(r.id);

await test('按年级筛', async () => {
  assert.equal((await bank.list({ grade: '高一' })).total, 1, '高三那条不算');
});

await test('按来源筛', async () => {
  assert.equal((await bank.list({ source: '模拟' })).total, 1);
});

await test('按批次筛', async () => {
  assert.equal((await bank.list({ batchId: 'b_a' })).total, 2);
});

await test('已停用默认不出现，勾了才出现', async () => {
  assert.equal((await bank.list({ grade: '高一' })).total, 1, '停用的那条默认藏起来');
  assert.equal((await bank.list({ grade: '高一', includeRetired: true })).total, 2);
});

await test('组合筛：年级+来源+批次', async () => {
  assert.equal((await bank.list({ grade: '高三', source: '模拟', batchId: 'b_a' })).total, 1);
  assert.equal((await bank.list({ grade: '高一', source: '模拟' })).total, 0);
});

/* ---------- 2026-11-17 真题三标签 + 真题归档视图 ---------- */
const RTAG = '__realtag_meta';
const rmk = (stem, extra = {}) => mk(stem, { tags: [RTAG], grade: '高三', ...extra }, { batchId: 'b_meta' });
await rmk('真题元数据-夏考山东', { source: '真题', year: '2025', examType: 'summer', region: '山东' });
await rmk('真题元数据-春考全国', { source: '真题', year: '2024', examType: 'spring', region: '全国' });
await rmk('真题元数据-卷别自由文本', { source: '2023·全国Ⅱ卷', year: '2023' });
await rmk('真题元数据-模拟卷不算真题', { source: '2025·海淀模拟', year: '2025' });
await rmk('真题元数据-自编无标签', { source: '自编' });

await test('按年份筛（等值）', async () => {
  const r = await bank.list({ tag: RTAG, year: '2025' });
  assert.equal(r.total, 2, '夏考山东 + 模拟卷都标了 2025');
});

await test('按考试类型筛（春考/夏考）', async () => {
  assert.equal((await bank.list({ tag: RTAG, examType: 'summer' })).total, 1);
  assert.equal((await bank.list({ tag: RTAG, examType: 'spring' })).total, 1);
  assert.equal((await bank.list({ tag: RTAG, examType: '' })).total >= 5, true, '不传 examType 不应过滤');
});

await test('按地区筛', async () => {
  assert.equal((await bank.list({ tag: RTAG, region: '山东' })).total, 1);
  assert.equal((await bank.list({ tag: RTAG, region: '全国' })).total, 1);
});

await test('真题归档：examType / 真题字面 / 卷别样式都命中，模拟卷与自编不命中', async () => {
  const r = await bank.list({ tag: RTAG, scope: 'real' });
  const stems = r.rows.map((x) => x.stem);
  assert.equal(stems.includes('真题元数据-夏考山东'), true, '标了夏考 → 真题');
  assert.equal(stems.includes('真题元数据-春考全国'), true, '标了春考 → 真题');
  assert.equal(stems.includes('真题元数据-卷别自由文本'), true, 'source 卷别样式 → 真题');
  assert.equal(stems.includes('真题元数据-模拟卷不算真题'), false, '模拟卷不算真题');
  assert.equal(stems.includes('真题元数据-自编无标签'), false, '自编无标签不算真题');
});

await test('真题归档可叠加年份/考试类型筛', async () => {
  assert.equal((await bank.list({ tag: RTAG, scope: 'real', examType: 'summer' })).total, 1);
  assert.equal((await bank.list({ tag: RTAG, scope: 'real', year: '2023' })).total, 1);
});

await test('老题没有三字段也不报错、不被真题归档误收', async () => {
  const r = await bank.list({ tag: RTAG, scope: 'real' });
  assert.equal(r.rows.some((x) => x.stem === '高一旧题'), false);
  assert.equal(typeof r.total, 'number');
});
console.log(`\n通过 ${passed} 项\n`);

