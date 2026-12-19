// 命题规律分析（阶段 2）：从一批真题里统计高频考点、难度分布、常见设问方式。
// 默认纯本地统计零成本（本地规则不算 AI）；AI 只在老师显式点「AI 解读」时可选增强。
// 报告不写库、不影响正式题——是教研参考，不是规则。
// 用户口径：真题纯自用教研，先铺数学。

/** 从题干抽设问方式关键词（用于「常考设问」统计，纯规则） */
const ASK_PATTERNS = [
  ['求', /求(?:出|解|证|值|范围|法|导|和|积|角|面积|体积|概率|期望|方差|定义域|值域|单调区间|通项|前n项和)?/g],
  ['证明', /证明|求证|试证/g],
  ['判断', /判断|指出|说明|是否/g],
  ['比较', /比较|大小关系|不等式/g],
  ['探究', /探究|是否存在|能否/g],
  ['作图', /画出|作出|作图|图象/g],
  ['计算', /计算|求算|化简|解关于/g],
];

/** 归一化考点名（去空白/序号），空值不进统计 */
const cleanTag = (t) => String(t ?? '').replace(/^\d+[.、]\s*/, '').trim();

/**
 * 统计命题规律。
 * @param {Array} questions 真题数组：{ tags, difficulty, stem, answer, year, examType, region }
 * @returns {{count:number, concepts:Array, difficulties:object, asks:Array, years:object, coverage:object}}
 */
export function analyzePatterns(questions = []) {
  const list = (Array.isArray(questions) ? questions : []).filter(Boolean);
  const concepts = new Map();
  const difficulties = { easy: 0, medium: 0, hard: 0, unknown: 0 };
  const asks = new Map();
  const years = new Map();
  let withTags = 0;

  for (const q of list) {
    const tags = Array.isArray(q.tags) ? q.tags : [q.tag].filter(Boolean);
    const seen = new Set();
    for (const raw of tags) {
      const t = cleanTag(raw);
      if (!t || seen.has(t)) continue;
      seen.add(t);
      concepts.set(t, (concepts.get(t) ?? 0) + 1);
    }
    if (seen.size) withTags += 1;

    const d = ['easy', 'medium', 'hard'].includes(q.difficulty) ? q.difficulty : 'unknown';
    difficulties[d] += 1;

    const stem = String(q.stem ?? '');
    const stemSeen = new Set();
    for (const [label, re] of ASK_PATTERNS) {
      re.lastIndex = 0;
      if (re.test(stem) && !stemSeen.has(label)) {
        stemSeen.add(label);
        asks.set(label, (asks.get(label) ?? 0) + 1);
      }
    }

    const y = String(q.year ?? '').match(/20\d{2}/)?.[0] ?? '';
    if (y) years.set(y, (years.get(y) ?? 0) + 1);
  }

  const n = list.length || 1;
  const rank = (m) => [...m.entries()]
    .map(([name, count]) => ({ name, count, pct: Math.round(count / n * 100) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return {
    count: list.length,
    concepts: rank(concepts),
    difficulties: {
      ...difficulties,
      pct: Object.fromEntries(['easy', 'medium', 'hard', 'unknown'].map((k) => [k, Math.round(difficulties[k] / n * 100)])),
    },
    asks: rank(asks),
    years: [...years.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([year, count]) => ({ year, count })),
    coverage: { withTags, withoutTags: list.length - withTags },
  };
}

/** 给 AI 解读用的紧凑输入（只喂统计结果，不喂整题，省 token 也防泄题） */
export function analysisBrief(result) {
  const top = (result?.concepts ?? []).slice(0, 12).map((x) => `${x.name} ${x.count}题`).join('、');
  const asks = (result?.asks ?? []).slice(0, 6).map((x) => `${x.name} ${x.count}题`).join('、');
  const d = result?.difficulties?.pct ?? {};
  return `${result?.count ?? 0} 道真题；高频考点：${top || '未标注'}；难度：易${d.easy ?? 0}%/中${d.medium ?? 0}%/难${d.hard ?? 0}%；设问：${asks || '未统计'}`;
}

/** 一句话摘要（看板/报告头部用） */
export function analysisLine(result) {
  if (!result?.count) return '还没有真题可分析，先把真题导入题库并打上标签。';
  const c = result.concepts[0];
  const a = result.asks[0];
  return `${result.count} 道真题：最高频考点「${c?.name ?? '未标注'}」（${c?.pct ?? 0}%），最常见设问「${a?.name ?? '—'}」；${result.coverage.withoutTags} 道没标考点。`;
}
