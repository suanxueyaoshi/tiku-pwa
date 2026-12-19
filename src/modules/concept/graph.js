// 知识点图：先修关系（DAG）的纯函数层。
// 不读数据库、不碰界面，所有算法都能单测。
//
// 约定：
//   edge.from → edge.to 表示「学 to 之前先会 from」
//   type: 'prereq'（必修前置）| 'related'（相关，不参与拓扑）

export function buildGraph(nodes = [], edges = []) {
  const list = (nodes ?? []).filter((n) => n && n.id);
  const byId = new Map(list.map((n) => [n.id, n]));
  const out = new Map(list.map((n) => [n.id, []]));
  const inn = new Map(list.map((n) => [n.id, []]));
  const valid = [];
  const seen = new Set();
  for (const e of edges ?? []) {
    if (!e || !byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    const key = `${e.from}>${e.to}:${e.type ?? 'prereq'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(e);
    if ((e.type ?? 'prereq') === 'prereq') {
      out.get(e.from).push(e.to);
      inn.get(e.to).push(e.from);
    }
  }
  return { nodes: list, byId, out, inn, edges: valid };
}

function findCycle(graph) {
  const color = new Map();   // 0 未访问 1 栈中 2 完成
  const stack = [];
  let found = null;

  const dfs = (id) => {
    if (found) return;
    color.set(id, 1);
    stack.push(id);
    for (const next of graph.out.get(id) ?? []) {
      if (found) break;
      const c = color.get(next) ?? 0;
      if (c === 1) {
        const at = stack.indexOf(next);
        found = stack.slice(at >= 0 ? at : 0).concat([next]);
        break;
      }
      if (c === 0) dfs(next);
    }
    stack.pop();
    color.set(id, 2);
  };

  for (const n of graph.nodes) {
    if (found) break;
    if ((color.get(n.id) ?? 0) === 0) dfs(n.id);
  }
  return found;
}

/** 拓扑排序；有环时返回 cycle 路径 */
export function topoSort(graph) {
  const indeg = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (const [from, list] of graph.out) for (const to of list) indeg.set(to, (indeg.get(to) ?? 0) + 1);
  const queue = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id)
    .sort((a, b) => String(a).localeCompare(String(b), 'zh'));
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const next of graph.out.get(id) ?? []) {
      indeg.set(next, indeg.get(next) - 1);
      if (indeg.get(next) === 0) queue.push(next);
    }
  }
  if (order.length !== graph.nodes.length) return { order, cycle: findCycle(graph) };
  return { order, cycle: null };
}

/** 每个节点的层级（从 1 开始，最长前置链） */
export function levels(graph) {
  const { order, cycle } = topoSort(graph);
  if (cycle) return { levels: new Map(), cycle };
  const lv = new Map(order.map((id) => [id, 1]));
  for (const id of order) {
    const cur = lv.get(id) ?? 1;
    for (const next of graph.out.get(id) ?? []) lv.set(next, Math.max(lv.get(next) ?? 1, cur + 1));
  }
  return { levels: lv, cycle: null };
}

/** 所有前置（不含自己） */
export function ancestors(graph, id) {
  const out = new Set();
  const queue = [...(graph.inn.get(id) ?? [])];
  while (queue.length) {
    const cur = queue.shift();
    if (out.has(cur)) continue;
    out.add(cur);
    for (const next of graph.inn.get(cur) ?? []) queue.push(next);
  }
  return [...out];
}

/** 所有后续（不含自己） */
export function descendants(graph, id) {
  const out = new Set();
  const queue = [...(graph.out.get(id) ?? [])];
  while (queue.length) {
    const cur = queue.shift();
    if (out.has(cur)) continue;
    out.add(cur);
    for (const next of graph.out.get(cur) ?? []) queue.push(next);
  }
  return [...out];
}

/** 影响面：后面挂了多少个知识点 */
export function impact(graph, id) {
  return descendants(graph, id).length;
}

/** 直接后续 */
export function nextAfter(graph, id) {
  return [...(graph.out.get(id) ?? [])];
}

/** 从根到目标的先修链（按层级排序；DAG 可能有多条，这里合并去重） */
export function prereqPath(graph, target) {
  const { levels: lv } = levels(graph);
  const ids = [target, ...ancestors(graph, target)];
  return ids.sort((a, b) => (lv.get(a) ?? 99) - (lv.get(b) ?? 99)
    || String(graph.byId.get(a)?.name ?? a).localeCompare(String(graph.byId.get(b)?.name ?? b), 'zh'));
}

/** 本地邻域：上下各 depth 层，用于"不一团乱麻"的默认视图 */
export function neighborhood(graph, id, depth = 2) {
  const keep = new Set([id]);
  const walk = (start, dir) => {
    let frontier = [start];
    for (let d = 0; d < depth; d++) {
      const next = [];
      for (const cur of frontier) {
        for (const n of graph[dir].get(cur) ?? []) {
          if (!keep.has(n)) { keep.add(n); next.push(n); }
        }
      }
      frontier = next;
    }
  };
  walk(id, 'inn');
  walk(id, 'out');
  return graph.nodes.filter((n) => keep.has(n.id));
}

/** 推荐下一步：前置里最薄弱的 3 个；都稳就推直接后续 */
export function recommend(graph, mastery = {}, target = null) {
  const m = (id) => {
    const v = mastery[id];
    return typeof v === 'number' ? v : null;
  };
  const { levels: lv } = levels(graph);
  const pool = target ? [target, ...ancestors(graph, target)] : graph.nodes.map((n) => n.id);
  const weak = pool
    .filter((id) => m(id) !== null && m(id) < 0.6)
    .sort((a, b) => (lv.get(a) ?? 99) - (lv.get(b) ?? 99) || m(a) - m(b))
    .slice(0, 3);
  if (weak.length) return weak;
  if (target) return [target];
  return graph.nodes.filter((n) => (graph.inn.get(n.id) ?? []).length === 0).slice(0, 3).map((n) => n.id);
}

/** 枢纽：影响面最大；并列时看被依赖数 */
export function hubs(graph, topN = 10) {
  return graph.nodes
    .map((n) => ({
      id: n.id,
      name: n.name,
      impact: impact(graph, n.id),
      deps: (graph.inn.get(n.id) ?? []).length,
    }))
    .sort((a, b) => b.impact - a.impact || b.deps - a.deps || String(a.name).localeCompare(String(b.name), 'zh'))
    .slice(0, topN);
}

/** 直接题数 → 含子孙题数（DAG 去重） */
export function subtreeCounts(graph, directMap) {
  const direct = directMap ?? new Map();
  const out = new Map();
  for (const n of graph.nodes) {
    const ids = new Set([n.id, ...descendants(graph, n.id)]);
    let sum = 0;
    for (const id of ids) sum += Number(direct.get(id) ?? 0);
    out.set(n.id, sum);
  }
  return out;
}

/** 校验：重复 id / 悬空边 / 自环 / 重复边 / 成环 */
export function validateGraph(nodes = [], edges = []) {
  const errors = [];
  const ids = new Set();
  for (const n of nodes ?? []) {
    if (!n?.id) { errors.push('有节点缺少 id'); continue; }
    if (ids.has(n.id)) errors.push(`节点 id 重复：${n.id}`);
    ids.add(n.id);
  }
  const seen = new Set();
  for (const e of edges ?? []) {
    if (!e?.from || !e?.to) { errors.push('有边缺少 from/to'); continue; }
    if (!ids.has(e.from)) errors.push(`边指向不存在的起点：${e.from}`);
    if (!ids.has(e.to)) errors.push(`边指向不存在的终点：${e.to}`);
    if (e.from === e.to) errors.push(`自环：${e.from}`);
    const key = `${e.from}>${e.to}:${e.type ?? 'prereq'}`;
    if (seen.has(key)) errors.push(`重复边：${key}`);
    seen.add(key);
  }
  const graph = buildGraph(nodes, edges);
  const { cycle } = topoSort(graph);
  if (cycle) errors.push(`成环：${cycle.join(' → ')}`);
  return { ok: errors.length === 0, errors, cycle };
}

/** 缺口：影响面大、但题很少/没有题的知识点 */
export function gaps(graph, subtreeMap, { minImpact = 5, lowCoverage = 3 } = {}) {
  const subtree = subtreeMap ?? new Map();
  return graph.nodes
    .map((n) => ({
      id: n.id,
      name: n.name,
      module: n.module ?? '',
      impact: impact(graph, n.id),
      deps: (graph.inn.get(n.id) ?? []).length,
      count: Number(subtree.get(n.id) ?? 0),
    }))
    .filter((x) => (x.impact >= minImpact && x.count === 0) || (x.impact >= minImpact * 3 && x.count < lowCoverage))
    .sort((a, b) => b.impact - a.impact || a.count - b.count || String(a.name).localeCompare(String(b.name), 'zh'));
}

/** 按模块分组（界面左栏） */
export function moduleGroups(nodes = []) {
  const map = new Map();
  for (const n of nodes) {
    const mod = String(n.module ?? '未分组');
    if (!map.has(mod)) map.set(mod, []);
    map.get(mod).push(n);
  }
  return [...map.entries()].map(([module, list]) => ({ module, nodes: list }));
}

