// 知识点 concept · 批 7
// 规矩（docs/21）第 2 层：一题可挂多个知识点；知识点有父子（函数 → 单调性）。
// 用途：组卷/题库按知识点抽题、学情按知识点算。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as search from '../search/index.js';
import { MATH_GRAPH } from './seed-math.js';
import { buildGraph, topoSort, validateGraph } from './graph.js';

export const id = 'concept';
export const label = '知识点';
export const batch = 7;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  return s;
}

/* ---------------- 增删改 ---------------- */

export async function create({ name, parentId = null, subject = 'math', order = 0, chapterPath = '' } = {}) {
  await me();
  const n = String(name ?? '').trim();
  if (!n) throw fail('E_VALIDATION', '知识点要有名字');
  if (n.length > 40) throw fail('E_VALIDATION', '知识点名字太长（40 字以内）');

  const siblings = await list({ subject });
  if (siblings.some((c) => c.name === n && (c.parentId ?? null) === (parentId ?? null))) {
    throw fail('E_DUPLICATE', `同级已经有「${n}」了`);
  }

  const { id: cid } = await data.put('concept', {
    name: n,
    parentId: parentId ?? null,
    subject: String(subject ?? 'math'),
    chapterPath: String(chapterPath ?? ''),
    order: Number(order) || 0,
    visibility: 'school',      // 知识点是全校共用的一份
  });
  return { id: cid };
}

/** 按名称自动匹配：章节名包含知识点名，取最长匹配。只补未对应。 */
export async function autoMapChapters(subject = 'math') {
  await me();
  const { list: listChapters } = await import('../bank/chapter.js');
  const chapters = await listChapters({ subject });
  const concepts = await list({ subject });
  const clean = (x) => String(x ?? '').replace(/^\s*\d+(\.\d+)*\s*/, '').replace(/[（(].*?[)）]/g, '').replace(/[\s·、，,。：:；;]/g, '');
  let mapped = 0; const unmatched = [];
  for (const c of concepts) {
    if (c.chapterPath) continue;
    const cn = clean(c.name);
    if (!cn) continue;
    const hit = chapters
      .map((ch) => ({ ch, sec: clean(ch.section) }))
      .filter((x) => x.sec && (x.sec.includes(cn) || cn.includes(x.sec)))
      .sort((a, b) => b.sec.length - a.sec.length)[0];
    if (hit) { await data.put('concept', { id: c.id, chapterPath: hit.ch.path }); mapped++; }
    else unmatched.push(c.name);
  }
  return { mapped, unmatched };
}

export async function rename(cid, name) {
  await me();
  const n = String(name ?? '').trim();
  if (!n) throw fail('E_VALIDATION', '知识点要有名字');
  await data.put('concept', { id: cid, name: n });
  return { ok: true };
}

/** 删除：只删这一条，子节点升为顶层（不连带删） */
export async function remove(cid) {
  await me();
  const all = await list({});
  for (const c of all) {
    if ((c.parentId ?? null) === cid) await data.put('concept', { id: c.id, parentId: null });
  }
  await data.remove('concept', cid);
  return { ok: true };
}

/* ---------------- 查 ---------------- */

export async function list({ subject = null } = {}) {
  await me();
  const { rows } = await data.list('concept', { limit: 2000 });
  return rows
    .filter((r) => (subject ? (r.subject ?? '') === subject : true))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name), 'zh'));
}

/** 树：顶层 + children */
export async function tree({ subject = null } = {}) {
  const all = await list({ subject });
  const byParent = new Map();
  for (const c of all) {
    const p = c.parentId ?? null;
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(c);
  }
  const build = (pid) => (byParent.get(pid) ?? []).map((c) => ({ ...c, children: build(c.id) }));
  return build(null);
}

/** 一个知识点连同它下面所有子孙的 id（筛题时要用） */
export function withDescendants(allConcepts, cid) {
  const ids = [cid];
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of allConcepts) {
      if (c.parentId && ids.includes(c.parentId) && !ids.includes(c.id)) {
        ids.push(c.id);
        changed = true;
      }
    }
  }
  return ids;
}

/* ---------------- 挂到题上 ---------------- */

export async function assign(questionId, conceptIds, { bank = null } = {}) {
  await me();
  const ids = [...new Set((conceptIds ?? []).map(String).filter(Boolean))];
  // 走 data 直写：题目表归属由数据层处理，这里只补字段
  await data.put('question', { id: questionId, conceptIds: ids });
  // 知识点变了要同步检索索引：否则 usage()/按知识点筛会读到旧的 conceptIds（零漏题）
  const q = await data.get('question', questionId).catch(() => null);
  let indexError = '';
  if (q) {
    try { await search.indexQuestion(q); }
    catch (error) { indexError = error?.message ?? String(error); }
  }
  return { ok: true, count: ids.length, ...(indexError ? { indexPending: true, indexError } : {}) };
}

export async function ofQuestion(questionId) {
  const q = await data.get('question', questionId).catch(() => null);
  return q?.conceptIds ?? [];
}

/** 每个知识点被多少题用了（题库页显示用） */
export async function usage() {
  const rows = await search.allDocs({ limit: 100000 }).catch(async () =>
    (await data.list('question', { limit: 100000 })).rows);
  const map = new Map();
  for (const q of rows) {
    for (const cid of q.conceptIds ?? []) map.set(cid, (map.get(cid) ?? 0) + 1);
  }
  return map;
}

/* ---------------- 一次性铺一套常用知识点 ---------------- */

// P1：这里曾经把 chinese / english 各写了两次，后一份静默覆盖前一份，
// 结果 english 的「听力」种子（短对话/长对话/独白）从来没被铺出来过。
// 现在合并成唯一一份：以内容更全的那份为骨架，另一份独有的子项去重后并入，
// 语义重复的子项（文言实词≈实词、句子翻译≈翻译、古诗鉴赏≈鉴赏）不再重复建节点。
// 规矩：一个对象字面量里每个学科只允许出现一次；新增种子只能往同一份里加。
const SEEDS = {
  chinese: [
    ['现代文阅读', ['论述类文本', '文学类文本', '实用类文本', '选择题', '内容理解', '赏析表达', '主旨概括']],
    ['文言文阅读', ['实词', '虚词', '句式', '翻译', '断句']],
    ['古代诗歌', ['意象', '表达技巧', '思想感情', '鉴赏']],
    ['古诗文默写', ['名句名篇', '默写']],
    ['写作', ['审题立意', '结构', '素材', '语言', '论证结构']],
    ['语言文字运用', ['成语', '病句', '衔接', '修辞', '仿写']],
  ],
  english: [
    ['语法', ['时态', '非谓语', '从句', '虚拟语气', '情态动词', '构词法']],
    ['词汇', ['高频词', '词组', '词义辨析', '词汇语法']],
    ['阅读理解', ['细节题', '主旨题', '推断题', '七选五', '细节理解', '推理判断', '主旨大意']],
    ['完形填空', ['语境', '逻辑', '固定搭配', '逻辑衔接', '词义复现']],
    ['听力', ['短对话', '长对话', '独白']],
    ['写作', ['应用文', '读后续写', '书面表达']],
  ],
  math: [
    ['集合与逻辑', ['集合的运算', '充分必要条件']],
    ['函数', ['定义域与值域', '单调性', '奇偶性', '周期性', '二次函数', '指数与对数', '函数图像变换']],
    ['三角函数', ['诱导公式', '图像与性质', '解三角形']],
    ['数列', ['等差数列', '等比数列', '数列求和']],
    ['不等式', ['一元二次不等式', '基本不等式']],
    ['立体几何', ['线面关系', '体积与表面积']],
    ['解析几何', ['直线与圆', '椭圆', '双曲线', '抛物线']],
    ['导数', ['切线', '单调性讨论', '极值与最值']],
    ['概率统计', ['古典概型', '条件概率', '统计与抽样']],
    ['复数与向量', ['复数运算', '平面向量']],
  ],
};

/** 只读的预置方案（给自检/界面用，避免再去读源码猜） */
export function seedPlanOf(subject) {
  return (SEEDS[subject] ?? []).map(([parent, children]) => ({ parent, children: [...children] }));
}

/** 某学科预置了多少个知识点（父 + 子），给回归测试当硬断言 */
export function seedCountOf(subject) {
  return (SEEDS[subject] ?? []).reduce((n, [, children]) => n + 1 + children.length, 0);
}

export async function seed(subject = 'math') {
  await me();
  const plan = SEEDS[subject];
  if (!plan) throw fail('E_VALIDATION', '这个学科还没有预置知识点');
  const existing = await list({ subject });
  if (existing.length) return { created: 0, skipped: true };

  let created = 0;
  let order = 0;
  for (const [parent, children] of plan) {
    const p = await create({ name: parent, subject, order: order++ });
    created++;
    let childOrder = 0;
    for (const ch of children) {
      await create({ name: ch, parentId: p.id, subject, order: childOrder++ });
      created++;
    }
  }
  return { created, skipped: false };
}

export function subjectsWithSeeds() {
  return Object.keys(SEEDS);
}

/* ---------------- 知识树：先修边 ---------------- */

/** 所有边（默认全部类型） */
export async function listEdges({ type = null } = {}) {
  await me();
  const { rows } = await data.list('conceptEdge', { limit: 5000, order: 'createdAt', desc: false });
  return type ? rows.filter((e) => e.type === type) : rows;
}

/** 一次取"节点 + 边"，界面/算法用 */
export async function graph() {
  return { nodes: await list(), edges: await listEdges() };
}

/** 加一条边；先修边会做环检测，拒绝成环 */
export async function addEdge({ from, to, type = 'prereq', weight = 1, note = '' } = {}) {
  await me();
  if (!from || !to) throw fail('E_VALIDATION', '边的起点/终点不能为空');
  if (from === to) throw fail('E_VALIDATION', '不能连到自己');
  const { nodes, edges } = await graph();
  if (!nodes.some((n) => n.id === from) || !nodes.some((n) => n.id === to)) {
    throw fail('E_NOT_FOUND', '起点或终点不存在');
  }
  const existed = edges.find((e) => e.from === from && e.to === to && (e.type ?? 'prereq') === type);
  if (existed) return { id: existed.id, existed: true };

  const candidate = { from, to, type };
  if (type === 'prereq') {
    const check = topoSort(buildGraph(nodes, [...edges, candidate]));
    if (check.cycle) throw fail('E_CYCLE', `会成环：${check.cycle.join(' → ')}`);
  }
  const { id } = await data.put('conceptEdge', {
    from, to, type, weight: Number(weight) || 1, note: String(note ?? ''),
    source: 'manual', visibility: 'school',
  });
  return { id, existed: false };
}

export async function removeEdge(edgeId) {
  await me();
  await data.remove('conceptEdge', edgeId);
  return { ok: true };
}

/** 改知识点的一句话定义 / 公式（不碰名字和先修边） */
export async function updateNode(id, patch = {}) {
  await me();
  const c = await data.get('concept', id).catch(() => null);
  if (!c) throw fail('E_NOT_FOUND', '找不到这个知识点');
  const next = { id };
  if (patch.note !== undefined) next.note = String(patch.note ?? '');
  if (patch.formula !== undefined) next.formula = String(patch.formula ?? '');
  if (patch.module !== undefined) next.module = String(patch.module ?? '');
  await data.put('concept', next);
  return { ok: true };
}

/**
 * 铺一套高中数学知识树（幂等）：
 * - 按名字合并已有知识点，不产生重复；
 * - 先修边按 from→to 去重；
 * - 成环直接报错，不写入半套。
 */
export async function seedMathGraph() {
  await me();
  const seed = MATH_GRAPH;
  const existing = await list({ subject: 'math' });
  const byName = new Map(existing.map((c) => [String(c.name), c]));
  const idMap = new Map();   // seed id → concept id

  let createdNodes = 0;
  let updatedNodes = 0;
  for (let i = 0; i < seed.nodes.length; i++) {
    const n = seed.nodes[i];
    const old = byName.get(n.name);
    if (old) {
      await data.put('concept', {
        id: old.id, name: n.name, module: n.module, level: n.level,
        note: n.note ?? '', formula: n.formula ?? '', order: i, whitelist: true,
      });
      idMap.set(n.id, old.id);
      updatedNodes++;
    } else {
      const { id } = await data.put('concept', {
        name: n.name, parentId: null, subject: 'math',
        module: n.module, level: n.level, note: n.note ?? '', formula: n.formula ?? '',
        order: i, visibility: 'school', whitelist: true,
      });
      idMap.set(n.id, id);
      createdNodes++;
    }
  }

  const edges = await listEdges();
  const seen = new Set(edges.map((e) => `${e.from}>${e.to}:${e.type ?? 'prereq'}`));
  let createdEdges = 0;
  let skippedEdges = 0;

  const addSeedEdge = async (from, to, type, note = '') => {
    const a = idMap.get(from);
    const b = idMap.get(to);
    if (!a || !b || a === b) return;
    const key = `${a}>${b}:${type}`;
    if (seen.has(key)) { skippedEdges++; return; }
    await data.put('conceptEdge', {
      from: a, to: b, type, weight: 1, note, source: 'seed', visibility: 'school',
    });
    seen.add(key);
    createdEdges++;
  };

  for (const n of seed.nodes) {
    for (const p of n.prereq ?? []) await addSeedEdge(p, n.id, 'prereq');
  }
  for (const [from, to, note] of seed.related ?? []) await addSeedEdge(from, to, 'related', note);

  const fresh = await graph();
  const check = validateGraph(fresh.nodes, fresh.edges);
  return {
    createdNodes, updatedNodes, createdEdges, skippedEdges,
    totalNodes: fresh.nodes.length, totalEdges: fresh.edges.length,
    ok: check.ok, errors: check.errors,
  };
}

/** 自动标知识点用的白名单（知识树种子节点）；没有就回退全部 */
export async function whitelist() {
  const all = await list();
  let wl = all.filter((c) => c.whitelist === true);
  if (!wl.length) {
    // 兼容旧数据：知识树种子节点都有 module 字段，补一次标记
    const guess = all.filter((c) => c.module);
    if (guess.length) {
      for (const c of guess) await data.put('concept', { id: c.id, whitelist: true });
      wl = guess;
    }
  }
  return wl.length ? wl : all;
}

export function describe() {
  return { id, label, batch, implemented: true };
}
