// 题库「内容轴」的纯函数层：知识点树 / 教材章节树、题量、搜索、多选上限、选题篮结构。
// UI 只负责把这些结构画出来，判断逻辑都在这里，便于回归测试。

export const MAX_CONCEPT_PICKS = 3;

/** 扁平知识点 → 树；usage 是 Map<id, 题量>，父节点的题量含全部子孙 */
export function buildConceptTree(nodes = [], usageMap) {
  // 不用带括号的默认参数：静态检查器的参数正则遇到 `new Map()` 会漏声明
  const usage = usageMap instanceof Map ? usageMap : new Map();
  const list = (Array.isArray(nodes) ? nodes : []).map((n) => ({
    id: String(n.id), name: String(n.name ?? ''), subject: String(n.subject ?? ''),
    parentId: n.parentId == null ? '' : String(n.parentId),
    own: Number(usage.get(String(n.id)) ?? 0) || 0,
    children: [], leaf: true, depth: 0,
  }));
  const byId = new Map(list.map((n) => [n.id, n]));
  const roots = [];
  for (const n of list) {
    const p = n.parentId && byId.get(n.parentId);
    if (p && p !== n) p.children.push(n);
    else roots.push(n);
  }
  const sort = (arr) => {
    arr.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    for (const n of arr) sort(n.children);
    return arr;
  };
  const fill = (n, depth) => {
    n.depth = depth;
    n.leaf = n.children.length === 0;
    n.count = n.own + n.children.reduce((sum, c) => sum + fill(c, depth + 1), 0);
    return n.count;
  };
  for (const r of roots) fill(r, 0);
  return { roots: sort(roots), byId };
}

/** 教材章节扁平行（path = "教材 / 册 / 章 / 节"）→ 树；节点 id 就是 path */
export function buildChapterTree(rows = []) {
  const roots = [];
  const byPath = new Map();
  for (const row of (Array.isArray(rows) ? rows : [])) {
    const parts = String(row.path ?? '').split(' / ').map((x) => x.trim()).filter(Boolean);
    let prefix = '';
    let siblings = roots;
    for (const part of parts) {
      prefix = prefix ? `${prefix} / ${part}` : part;
      let node = byPath.get(prefix);
      if (!node) {
        node = { id: prefix, name: part, parentId: prefix === part ? '' : prefix.slice(0, prefix.lastIndexOf(' / ')), children: [], leaf: true, depth: 0, own: 0, count: 0 };
        byPath.set(prefix, node);
        siblings.push(node);
      }
      siblings = node.children;
    }
  }
  const fill = (n, depth) => {
    n.depth = depth;
    n.leaf = n.children.length === 0;
    n.count = n.own + n.children.reduce((s, c) => s + fill(c, depth + 1), 0);
    return n.count;
  };
  for (const r of roots) fill(r, 0);
  return { roots, byId: byPath };
}

/** 按关键词过滤树：命中节点的祖先与子孙都保留，父链不断 */
export function searchTree(roots = [], keyword = '') {
  const kw = String(keyword ?? '').trim().toLowerCase();
  if (!kw) return roots;
  const keep = (n) => {
    const selfHit = String(n.name ?? '').toLowerCase().includes(kw);
    const kids = (n.children ?? []).map(keep).filter(Boolean);
    if (!selfHit && !kids.length) return null;
    return { ...n, children: selfHit ? (n.children ?? []) : kids, hit: selfHit };
  };
  return roots.map(keep).filter(Boolean);
}

export function flattenTree(roots = []) {
  const out = [];
  const walk = (n) => { out.push(n); for (const c of n.children ?? []) walk(c); };
  for (const r of roots) walk(r);
  return out;
}

/** 只勾末级、最多 3 个；再点一次取消。返回 { ids, rejected } */
export function togglePick(ids = [], id, { leaf = true, max = MAX_CONCEPT_PICKS } = {}) {
  const key = String(id ?? '');
  if (!key) return { ids, rejected: '' };
  const has = ids.includes(key);
  if (has) return { ids: ids.filter((x) => x !== key), rejected: '' };
  if (!leaf) return { ids, rejected: '请选到最末一级的知识点' };
  if (ids.length >= max) return { ids, rejected: `一次最多选 ${max} 个知识点` };
  return { ids: [...ids, key], rejected: '' };
}

/** 知识点多选的命中方式：任一 / 全部 */
export function conceptMatch(qConceptIds = [], picked = [], mode = 'any') {
  if (!picked.length) return true;
  const have = new Set((Array.isArray(qConceptIds) ? qConceptIds : []).map(String));
  return mode === 'all' ? picked.every((id) => have.has(String(id))) : picked.some((id) => have.has(String(id)));
}

/** 选题篮结构仪表盘：题量 + 题型/难度/科目分布 */
export function cartStructure(items = []) {
  const list = Array.isArray(items) ? items : [];
  const tally = (pick) => {
    const m = new Map();
    for (const q of list) {
      const k = String(pick(q) ?? '其他');
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count }));
  };
  return {
    total: list.length,
    byType: tally((q) => q.type),
    byDifficulty: tally((q) => q.difficulty),
    bySubject: tally((q) => q.subject),
  };
}
