// 校对页的"导航 / 统计 / 筛选"纯函数
// 放在模块层是为了能直接测：界面坏了、数据对不对，一条命令就能查。

export const TYPE_ORDER = ['choice', 'multi', 'judge', 'fill', 'solve', 'short', 'wenyan', 'modern', 'poem', 'dictation', 'essay'];
export const TYPE_LABEL = {
  choice: '单选题',
  multi: '多选题',
  judge: '判断题',
  fill: '填空题',
  solve: '解答题',
  // 语文（2026-11-09 标准 B）
  short: '主观简答',
  wenyan: '文言文阅读',
  modern: '现代文阅读',
  poem: '古诗鉴赏',
  dictation: '默写',
  essay: '作文',
};

/** 题号：优先用原卷题号（"1"/"12"），没有就退回序号 */
export function labelOf(d, index = 0) {
  const no = String(d?.no ?? '').trim();
  return no || String(index + 1);
}

/** 题型统计：返回 { total, rows:[{type,label,count}] }，顺序固定 */
export function typeCounts(list = []) {
  const byType = new Map();
  for (const d of list) {
    const t = String(d?.type ?? '').trim() || 'unknown';
    byType.set(t, (byType.get(t) ?? 0) + 1);
  }
  const rows = [];
  for (const t of TYPE_ORDER) {
    if (byType.has(t)) rows.push({ type: t, label: TYPE_LABEL[t] ?? t, count: byType.get(t) });
  }
  for (const [t, count] of byType) {
    if (!TYPE_ORDER.includes(t)) rows.push({ type: t, label: t === 'unknown' ? '未填题型' : t, count });
  }
  return { total: list.length, rows };
}

/** 题号：取前 1~3 位数字（"12-2" → 12，"第7题" → 7） */
const noOf = (d) => {
  const m = /\d{1,3}/.exec(String(d?.no ?? ''));
  return m ? Number(m[0]) : Number.MAX_SAFE_INTEGER;
};
const hasNo = (d) => /\d/.test(String(d?.no ?? ''));
const byNo = (a, b) => {
  const na = noOf(a);
  const nb = noOf(b);
  if (na !== nb) return na - nb;
  const sa = String(a?.no ?? '');
  const sb = String(b?.no ?? '');
  if (sa !== sb) return sa.localeCompare(sb, 'zh-Hans-CN', { numeric: true });
  return (a?.createdAt ?? 0) - (b?.createdAt ?? 0);
};

/**
 * 一份卷内的顺序：连续有题号的段按题号排，没题号的题（材料导语、残片）
 * 原地不动——它们是上一题的附属，扔到批尾反而错位。
 */
function orderWithinPaper(items = []) {
  const out = [];
  let seg = [];
  const flush = () => { if (seg.length) out.push(...seg.sort(byNo)); seg = []; };
  for (const d of items) {
    if (hasNo(d)) seg.push(d);
    else { flush(); out.push(d); }
  }
  flush();
  return out;
}

/**
 * 原卷顺序：先按「这是哪份卷 / 哪批」分块，块之间按导入先后，块内按原题号。
 *
 * 为什么不只按题号排：校对队列里可能同时有多份卷（今天导的 A 卷 + 昨天没校完的 B 卷），
 * 只按题号会变成 1、1、2、2… 两份卷交错，比按可信度排还乱。
 * 散题（粘贴/单题录入，没有卷信息）各自独立成块，保持老师的录入先后。
 *
 * 校对页默认用它——老师是拿原卷逐题核对的，队列必须跟卷面一致，
 * 不能因为某题可信度低就被提到第 1 条去（那会让题号看起来乱跳）。
 */
export function sortByPaperOrder(list = []) {
  const keyOf = (d) => String(d?.paper?.key ?? d?.batchId ?? d?.sourceDocId ?? '')
    || `#${d?.id ?? ''}`;                       // 无卷信息：自己一块，不与别人交织
  // 块的先后 = 该块最早录入时间（= 导入这份卷的那一刻）
  const startOf = new Map();
  for (const d of list) {
    const k = keyOf(d);
    const t = d?.createdAt ?? 0;
    if (!startOf.has(k) || t < startOf.get(k)) startOf.set(k, t);
  }
  const blocks = new Map();
  for (const d of [...list].sort((a, b) => (a?.createdAt ?? 0) - (b?.createdAt ?? 0))) {
    const k = keyOf(d);
    if (!blocks.has(k)) blocks.set(k, []);
    blocks.get(k).push(d);
  }
  const keys = [...blocks.keys()].sort((a, b) => (startOf.get(a) ?? 0) - (startOf.get(b) ?? 0));
  const out = [];
  for (const k of keys) out.push(...orderWithinPaper(blocks.get(k)));
  return out;
}

/**
 * 筛选：题型 + 风险通道。
 * 题型筛选沿用老行为；风险通道是「只看可疑 / 缺原页 / 公式 / 跨页 / 标疑」，
 * 只缩窄列表、不隐藏全局统计——老师随时能切回「全部」看全貌。
 * @param {any[]} list
 * @param {{type?:string, risk?:string}} o
 */
export function filterDrafts(list = [], { type = '', risk = '' } = {}) {
  let out = list.filter((d) => !type || d?.type === type);
  if (!risk || risk === 'all') return out;
  const text = (d) => `${d?.stem ?? ''}${(d?.options ?? []).join('')}`;
  switch (risk) {
    case 'suspect':
      return out.filter((d) => (d?.flagged || Number(d?.mathFailed) > 0
        || Number(d?.confidence) < 70 || /\$[^$\n]*$|\\left(?![\s\S]*\\right)/.test(text(d))));
    case 'no-source':
      return out.filter((d) => {
        const kind = String(d?.sourceKind ?? '');
        const fromPdf = /PDF|图片|扫描|image|pdf/i.test(`${d?.source ?? ''} ${kind}`);
        return fromPdf && !d?.sourceDocId && !d?.sourceCrop
          && !(d?.images ?? []).some((x) => typeof x === 'string' && x.startsWith('data:image/'));
      });
    case 'formula':
      return out.filter((d) => Number(d?.mathFailed) > 0 || /〔公式〕|\$[^$\n]*$|\\left(?![\s\S]*\\right)/.test(text(d)));
    case 'cross-page':
      return out.filter((d) => Number(d?.pageEnd ?? d?.page ?? 0) > Number(d?.page ?? 0));
    case 'flagged':
      return out.filter((d) => Boolean(d?.flagged));
    default:
      return out;
  }
}

/**
 * 风险优先排序：先把高分题排前面，同分仍按原卷顺序。
 * 注意「不隐藏任何题」——这是排序不是过滤，题一道都不少。
 * 风险分从 approval.js 复用，保证和入库闸门同一把尺子。
 */
export function sortByRisk(list = []) {
  const score = (d) => Math.max(0, Number(d?.__riskScore ?? 0) || 0);
  const paperIndex = new Map(sortByPaperOrder(list).map((d, i) => [d, i]));
  return [...list].sort((a, b) => {
    const gap = score(b) - score(a);
    if (gap) return gap;
    // 同分：先按题号（散题没有 batchId 时 sortByPaperOrder 各成一块，靠它排会乱），
    // 题号相同或都没有时再退回原卷顺序。
    const na = noOf(a);
    const nb = noOf(b);
    if (na !== nb) return na - nb;
    return (paperIndex.get(a) ?? 0) - (paperIndex.get(b) ?? 0);
  });
}

/** 给一组草稿挂上临时风险分（不改原对象，返回新数组） */
export function withRiskScores(list = [], scoreOf = () => 0) {
  return list.map((d) => ({ ...d, __riskScore: Math.max(0, Number(scoreOf(d)) || 0) }));
}
