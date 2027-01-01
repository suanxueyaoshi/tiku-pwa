// 题库检索快照：题多了不卡，且搜索结果必须和老算法逐条一致
// 用法：node tools/test-bank-search-snapshot.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as bank from '../src/modules/bank/index.js';
import { displaySubject } from '../src/modules/subject/index.js';
import * as auth from '../src/modules/auth/index.js';
import { seedDemo, loginDemo } from './fixtures-demo.mjs';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
// 只建演示账号用于取得合法教师身份；题目全由本测试自己造，结果可逐条核对
await seedDemo(auth);
await loginDemo(auth, 'zhang');

const q = (stem, tags = [], subject = '') => ({
  stem, tags, subject, type: 'fill', parts: [{ answer: 'A', solution: '' }],
});

console.log('\n题库检索快照\n');

await test('searchSnapshot：归一化题干/标签/学科，带版本号', () => {
  const s = bank.searchSnapshot(q('已知 $x^2＝1$，求 x。', ['函数', '集合'], '不存在的科'));
  assert.equal(s.v, 1);
  assert.equal(s.stem, bank.normalize('已知 $x^2＝1$，求 x。'));
  assert.equal(s.tags, bank.normalize('函数,集合'));
  assert.equal(s.subject, displaySubject('不存在的科'));
  assert.ok(!s.stem.includes('，'), '标点该被抹掉');
});

await test('save 会写 search，且按「入库后的最终值」算', async () => {
  const { id } = await bank.save(q('  已知  集合  Ａ＝｛１，２｝  ', ['  集合  '], '数学'));
  const row = await bank.get(id);
  assert.equal(row.search?.v, 1);
  assert.equal(row.search.stem, bank.normalize(row.stem), '题干快照该用 trim 后的值');
  assert.equal(row.search.tags, bank.normalize(row.tags.join(',')));
  assert.equal(row.search.subject, displaySubject(row.subject));
});

await test('关键词搜索结果与老算法逐条一致（含全角/标点/标签命中）', async () => {
  await bank.save(q('第一题：集合的交集', ['集合']));
  await bank.save(q('第二题：函数单调性', ['单调']));
  await bank.save(q('第三题：数列求和', ['数列', '集合']));
  const all = (await data.list('question', { limit: 5000 })).rows;
  const k = bank.normalize('集合');
  const expect = all
    .filter((r) => bank.normalize(r.stem).includes(k) || bank.normalize((r.tags ?? []).join(',')).includes(k))
    .map((r) => r.id).sort();
  const got = (await bank.list({ keyword: '集合', limit: 5000 })).rows.map((r) => r.id).sort();
  assert.deepEqual(got, expect, '走快照后搜索结果变了');
  assert.ok(got.length >= 3, '该命中的题没搜到');
});

await test('学科筛选结果与老算法逐条一致', async () => {
  const all = (await data.list('question', { limit: 5000 })).rows;
  const subjects = [...new Set(all.map((r) => displaySubject(r.subject)))];
  for (const s of subjects) {
    const expect = all.filter((r) => displaySubject(r.subject) === s).map((r) => r.id).sort();
    const got = (await bank.list({ subject: s, limit: 5000 })).rows.map((r) => r.id).sort();
    assert.deepEqual(got, expect, `科目 ${s} 的筛选结果变了`);
  }
});

await test('老数据没有 search：自动回退现场算，照样搜得到', async () => {
  await data.put('question', { id: 'legacy-no-snapshot', ...q('这是一道老题  集合', ['旧数据']) });
  assert.equal((await bank.get('legacy-no-snapshot')).search, undefined);
  const got = (await bank.list({ keyword: '集合', limit: 5000 })).rows.map((r) => r.id);
  assert.ok(got.includes('legacy-no-snapshot'), '老题被漏掉了');
});

await test('版本号不对的快照也会被重算，不会被脏缓存骗过去', async () => {
  const row = q('版本号旧了  集合', ['旧']);
  await data.put('question', { id: 'stale-snapshot', ...row, search: { v: 0, stem: 'wrong', tags: 'wrong', subject: 'wrong' } });
  const got = (await bank.list({ keyword: '集合', limit: 5000 })).rows.map((r) => r.id);
  assert.ok(got.includes('stale-snapshot'), '旧版快照没被重算，搜索漏题');
});

await test('backfill 补齐老数据，且补完前后搜索结果完全一致', async () => {
  const before = (await bank.list({ keyword: '集合', limit: 5000 })).rows.map((r) => r.id).sort();
  const r = await bank.backfillSearchSnapshots();
  assert.ok(r.updated >= 2, `至少该补两条，实际 ${r.updated}`);
  const after = (await bank.list({ keyword: '集合', limit: 5000 })).rows.map((r) => r.id).sort();
  assert.deepEqual(after, before, '补快照改变了搜索结果');
  const legacy = await bank.get('legacy-no-snapshot');
  assert.equal(legacy.search?.v, 1);
  assert.equal(legacy.stem, '这是一道老题  集合', '不该改题干');
  assert.equal((await bank.backfillSearchSnapshots()).updated, 0, '第二次不该重复写');
});

await test('2000 题带快照的关键词查询：不卡，且每行都走快照', async () => {
  const bulk = [];
  for (let i = 0; i < 2000; i += 1) {
    const row = { id: `bulk-${i}`, ...q(`批量题 ${i}：三角函数与集合`, ['批量']) };
    bulk.push({ ...row, search: bank.searchSnapshot(row) });
  }
  for (const row of bulk) await data.put('question', row);
  const t0 = Date.now();
  const r = await bank.list({ keyword: '三角函数', limit: 5000 });
  const ms = Date.now() - t0;
  assert.equal(r.rows.length, 2000);
  // CI 上可能和别的负载并行，阈值只用来挡「灾难性退化」，不做精确基准；耗时打出来给人看
  assert.ok(ms < 5000, `2000 题查询用了 ${ms}ms，明显退化了`);
  const all = (await data.list('question', { limit: 5000 })).rows;
  assert.ok(all.every((x) => x.search?.v === 1), '还有题没快照（老数据才会现场算）');
  console.log(`     · 2000 题查询 ${ms}ms`);
});

console.log(`\n通过 ${passed} 项\n`);
