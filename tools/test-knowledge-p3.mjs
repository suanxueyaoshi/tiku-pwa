import { seedDemo } from './fixtures-demo.mjs';
// P3：缺口报告 + 编辑定义/公式 + 编辑先修关系 + 导出图片
// 用法：node tools/test-knowledge-p3.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as concept from '../src/modules/concept/index.js';
import { buildGraph, gaps } from '../src/modules/concept/graph.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n知识树 P3\n');

/* ---------- 缺口算法 ---------- */

const chain = Array.from({ length: 16 }, (_, i) => ({ id: `n${i}`, name: `点${i}`, module: 'M' }));
const chainEdges = chain.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id, type: 'prereq' }));
const G = buildGraph(chain, chainEdges);

await test('缺口：影响面 ≥5 且 0 题 → 上榜', () => {
  const rows = gaps(G, new Map(), { minImpact: 5 });
  assert.ok(rows.some((x) => x.id === 'n0'));
  assert.equal(rows.find((x) => x.id === 'n0').impact, 15);
  assert.ok(!rows.some((x) => x.id === 'n14'), '影响面太小不上榜');
});

await test('缺口：影响面大但只有 2 题 → 也上榜（低覆盖）', () => {
  const rows = gaps(G, new Map([['n0', 2]]), { minImpact: 5 });
  assert.ok(rows.some((x) => x.id === 'n0' && x.count === 2));
});

await test('缺口：题量够了就不上榜', () => {
  const rows = gaps(G, new Map([['n0', 9]]), { minImpact: 5 });
  assert.ok(!rows.some((x) => x.id === 'n0'));
});

await test('缺口：按影响面从大到小排', () => {
  const rows = gaps(G, new Map(), { minImpact: 5 });
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].impact >= rows[i].impact);
});

/* ---------- 编辑节点/边 ---------- */

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
await concept.seedMathGraph();
const graph = await concept.graph();
const byName = new Map(graph.nodes.map((n) => [n.name, n]));
const jihe = byName.get('集合');
const daoshu = byName.get('导数综合');
assert.ok(jihe && daoshu);

await test('编辑定义/公式：保存后读回', async () => {
  await concept.updateNode(jihe.id, { note: '改过的集合定义', formula: 'A={x|x∈R}' });
  const { nodes } = await concept.graph();
  const cur = nodes.find((n) => n.id === jihe.id);
  assert.equal(cur.note, '改过的集合定义');
  assert.equal(cur.formula, 'A={x|x∈R}');
});

await test('加一条相关边：能读回，也能删', async () => {
  const r = await concept.addEdge({ from: jihe.id, to: daoshu.id, type: 'related', note: '测试相关' });
  assert.ok(r.id);
  let edges = await concept.listEdges();
  const edge = edges.find((e) => e.id === r.id);
  assert.equal(edge.type, 'related');
  await concept.removeEdge(r.id);
  edges = await concept.listEdges();
  assert.ok(!edges.some((e) => e.id === r.id));
});

await test('加先修边成环：拒绝（E_CYCLE）', async () => {
  await assert.rejects(
    () => concept.addEdge({ from: daoshu.id, to: jihe.id, type: 'prereq' }),
    (e) => e.code === 'E_CYCLE',
  );
});

/* ---------- 界面接线 ---------- */
const screenSrc = readFileSync(new URL('../src/screens/knowledge.js', import.meta.url), 'utf8');
await test('页面有：编辑关系 / 编辑定义 / 导出图片 / 缺口', () => {
  assert.match(screenSrc, /data-kedge/);
  assert.match(screenSrc, /data-knodeedit/);
  assert.match(screenSrc, /data-kexport/);
  assert.match(screenSrc, /data-kgaps/);
  assert.match(screenSrc, /concept\.updateNode/);
  assert.match(screenSrc, /exportGraphPng/);
});

console.log(`\n通过 ${passed} 项\n`);
