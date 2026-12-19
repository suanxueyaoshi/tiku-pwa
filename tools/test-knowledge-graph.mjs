import { seedDemo } from './fixtures-demo.mjs';
// 知识树：图算法 + 数学种子 + 边表 CRUD
// 用法：node tools/test-knowledge-graph.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as concept from '../src/modules/concept/index.js';
import { MATH_GRAPH } from '../src/modules/concept/seed-math.js';
import {
  buildGraph, topoSort, levels, ancestors, descendants, impact, nextAfter,
  prereqPath, neighborhood, recommend, hubs, subtreeCounts, validateGraph,
} from '../src/modules/concept/graph.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\n知识树：图算法 / 种子 / 边表\n');

/* ---------- 种子数据本身 ---------- */

await test('种子：节点 90~110，边 150~200', () => {
  assert.ok(MATH_GRAPH.nodes.length >= 90 && MATH_GRAPH.nodes.length <= 110, `节点 ${MATH_GRAPH.nodes.length}`);
  const edgeCount = MATH_GRAPH.nodes.reduce((n, x) => n + (x.prereq ?? []).length, 0)
    + (MATH_GRAPH.related ?? []).length;
  assert.ok(edgeCount >= 150 && edgeCount <= 200, `边 ${edgeCount}`);
});

await test('种子：节点 id / 名字都不重复', () => {
  const ids = new Set();
  const names = new Set();
  for (const n of MATH_GRAPH.nodes) {
    assert.ok(!ids.has(n.id), `id 重复：${n.id}`);
    assert.ok(!names.has(n.name), `名字重复：${n.name}`);
    ids.add(n.id);
    names.add(n.name);
  }
});

await test('种子：先修边不成环，且都指向已定义节点', async () => {
  const seedNodes = MATH_GRAPH.nodes.map((n) => ({ ...n }));
  const seedEdges = [];
  for (const n of MATH_GRAPH.nodes) for (const p of n.prereq ?? []) seedEdges.push({ from: p, to: n.id, type: 'prereq' });
  const check = validateGraph(seedNodes, seedEdges);
  assert.equal(check.ok, true, check.errors.join('；'));
});

/* ---------- 写进数据库 ---------- */

let saved = null;
await test('铺一套：节点/边写进库，成环校验通过', async () => {
  saved = await concept.seedMathGraph();
  assert.ok(saved.createdNodes > 80, `只建了 ${saved.createdNodes} 个`);
  assert.ok(saved.createdEdges > 140, `只建了 ${saved.createdEdges} 条边`);
  assert.equal(saved.ok, true, (saved.errors ?? []).join('；'));
});

await test('幂等：再铺一次不重复建节点/边', async () => {
  const before = await concept.graph();
  const r = await concept.seedMathGraph();
  const after = await concept.graph();
  assert.equal(after.nodes.length, before.nodes.length);
  assert.equal(after.edges.length, before.edges.length);
  assert.equal(r.createdNodes, 0);
  assert.equal(r.createdEdges, 0);
});

await test('白名单：知识树节点都进白名单', async () => {
  const wl = await concept.whitelist();
  assert.equal(wl.length, MATH_GRAPH.nodes.length);
  assert.ok(wl.every((c) => c.whitelist === true));
});

const G = buildGraph(
  (await concept.graph()).nodes,
  (await concept.graph()).edges,
);

/* 用名字查实际 id（种子 id 只用于测试里的映射） */
const nodeByName = new Map(G.nodes.map((n) => [n.name, n]));
const idOf = (name) => nodeByName.get(name)?.id;
const seedName = new Map(MATH_GRAPH.nodes.map((n) => [n.id, n.name]));
const sid = (seedId) => idOf(seedName.get(seedId));

/* ---------- 图算法 ---------- */

await test('拓扑：顺序覆盖全部节点，无环', () => {
  const r = topoSort(G);
  assert.equal(r.cycle, null);
  assert.equal(r.order.length, G.nodes.length);
});

await test('层级：每层都大于它的所有前置', () => {
  const { levels: lv, cycle } = levels(G);
  assert.equal(cycle, null);
  for (const [from, list] of G.out) {
    for (const to of list) assert.ok((lv.get(to) ?? 0) > (lv.get(from) ?? 0), `${from} → ${to} 层级不对`);
  }
});

await test('祖先/后代/影响面：集合是函数的祖先，函数影响很多后续', () => {
  const fn = sid('hanshu');
  const jihe = sid('jihe');
  assert.ok(ancestors(G, fn).includes(jihe));
  assert.ok(descendants(G, jihe).includes(fn));
  assert.ok(impact(G, fn) >= 8, `影响面只有 ${impact(G, fn)}`);
});

await test('直接后续：函数的概念后面有表示法/定义域/单调性等', () => {
  const next = nextAfter(G, sid('hanshu')).map((id) => G.byId.get(id).name);
  assert.ok(next.includes('函数的表示法'));
  assert.ok(next.includes('函数的单调性'));
});

await test('先修链：从根到「导数综合」按层级排，起点是基础节点', () => {
  const path = prereqPath(G, sid('daoshu_zonghe')).map((id) => G.byId.get(id).name);
  assert.ok(path.includes('函数的概念'));
  assert.ok(path.includes('导数的概念'));
  assert.equal(path[0], '集合');
  const { levels: lv } = levels(G);
  for (let i = 1; i < path.length; i++) {
    assert.ok((lv.get(path[i - 1]) ?? 0) <= (lv.get(path[i]) ?? 0), `路径层级倒退：${path[i - 1]} → ${path[i]}`);
  }
});

await test('局部邻域：只取上下 2 层，不全图', () => {
  const near = neighborhood(G, sid('hanshu'), 2);
  assert.ok(near.length >= 3);
  assert.ok(near.length < G.nodes.length);
});

await test('枢纽：返回影响面最大的点，函数/导数/集合在榜上', () => {
  const top = hubs(G, 10);
  assert.equal(top.length, 10);
  const names = top.map((x) => x.name);
  assert.ok(names.includes('函数的概念') || names.includes('集合') || names.includes('导数的概念'));
  for (let i = 1; i < top.length; i++) assert.ok(top[i - 1].impact >= top[i].impact);
});

await test('推荐：前置里最薄弱的优先补', () => {
  const target = sid('daoshu_zonghe');
  const mastery = {};
  mastery[sid('hanshu')] = 0.3;
  mastery[sid('dandiao')] = 0.4;
  mastery[sid('daoshu_jizhi')] = 0.92;
  const rec = recommend(G, mastery, target).map((id) => G.byId.get(id).name);
  assert.ok(rec.includes('函数的概念'), rec.join('、'));
  assert.ok(rec.includes('函数的单调性'), rec.join('、'));
});

await test('子树题数：父节点能汇总子节点的题', () => {
  const fn = sid('hanshu');
  const child = sid('dandiao');
  const direct = new Map([[fn, 2], [child, 3]]);
  const sum = subtreeCounts(G, direct);
  assert.equal(sum.get(child), 3);
  assert.ok(sum.get(fn) >= 5);
});

await test('校验器：能抓出人为的环', () => {
  const nodes = [{ id: 'a' }, { id: 'b' }];
  const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }];
  const r = validateGraph(nodes, edges);
  assert.equal(r.ok, false);
  assert.ok(r.cycle);
});

await test('加边：反向连成环会被拒绝（E_CYCLE）', async () => {
  const from = sid('daoshu_zonghe');
  const to = sid('jihe');
  await assert.rejects(() => concept.addEdge({ from, to, type: 'prereq' }), (e) => e.code === 'E_CYCLE');
});

await test('自动标知识点：只从白名单里选', () => {
  const job = readFileSync(new URL('../src/modules/concept/autotag-job.js', import.meta.url), 'utf8');
  assert.match(job, /whitelist/);
});

/* ---------- 界面接线 ---------- */
const screenSrc = readFileSync(new URL('../src/screens/knowledge.js', import.meta.url), 'utf8');
await test('页面接线：有树/详情/路径/搜索/枢纽', () => {
  assert.match(screenSrc, /data-kgraph/);
  assert.match(screenSrc, /data-kdetail/);
  assert.match(screenSrc, /data-kpath/);
  assert.match(screenSrc, /data-ksearch/);
  assert.match(screenSrc, /data-khubs/);
});

console.log(`\n通过 ${passed} 项\n`);
