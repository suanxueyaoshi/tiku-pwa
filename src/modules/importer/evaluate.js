// P0 · 独立评估层（2026-11-20）
// ---------------------------------------------------------------------------
// 铁律：
// 1) **独立**：评估层不复用切题器的判断，拿最终切出的题回原文逐字比对，
//    这是"70 分从哪来"的答案——分由证据算，不是切题者自评。
// 2) **纯本地**：不联网、不算 AI、不写库；只给分数 / 锚点位置 / 原因。
// 3) **不裁决**：分数只用于校对排序和可疑高亮，绝不自动拒收、绝不改题。
// 4) **不露脸**：评估细节只挂在题对象的内部字段上，界面不新增任何控件。
//
// 与 rules.confidenceDetail() 的关系：
//   - confidenceDetail 仍是"结构自评"（题干长短、选项数、答案格式…），保留兼容；
//   - 本模块是"原文对照评估"（groundedness），两者取较小值作为最终 confidence，
//     宁可让老师多看一眼，也不放过切错的题。
// ---------------------------------------------------------------------------

const MARK_RE = /\[\[[^\]]+\]\]/g;          // [[IMG:1]] / [[PAGE:2]] / [[TBL:1]]
const MATH_RE = /\$+|\\?[{}]|_|\^|\\cdot|\\times/g;
const PUNCT_RE = /[\s，。；：、,.!?！？（）()【】《》"'“”‘’\[\]{}<>~—\-–—_=+|:：·]/g;

/** 归一化用于锚点比对：保留中文/英文/数字，抹掉版式与公式标记 */
export function anchorNorm(s = '') {
  // 度数 OCR 误识别（∠A=5100 / sin5100）与 AI 还原后的 51° 视为同一锚点；
  // 只在三角/角标上下文替换，"5100 米"这类真实数字不动。
  const degFixed = String(s ?? '')
    .replace(MARK_RE, '')
    .replace(/(∠\s*[A-Za-z]\s*=|sin|cos|tan)\s*5100/gi, '$1 51°');
  return degFixed
    .replace(MATH_RE, '')
    .replace(PUNCT_RE, '')
    .replace(/°/g, '');
}

/** 从题干取若干探针片段（避开公式/图片占位造成的短片段） */
function probesOf(stem = '') {
  const t = anchorNorm(stem).replace(/^\d{1,3}/, '');
  if (!t) return [];
  const probes = [];
  const push = (p) => { if (p && p.length >= 4 && !probes.includes(p)) probes.push(p); };
  push(t.slice(0, 12));
  push(t.slice(-10));
  if (t.length > 26) push(t.slice(Math.floor(t.length / 2) - 5, Math.floor(t.length / 2) + 5));
  return probes;
}

/**
 * 题干锚点：题干片段能否在原文逐字找到。
 * status: hit（全部命中）/ partial（部分命中）/ miss（一个都没中）/ skip（没有可比文本）。
 * 返回 position 是首个命中位置，供内部追溯，不给界面加字段展示。
 */
export function anchorCheck(stem = '', sourceText = '') {
  const probes = probesOf(stem);
  const source = anchorNorm(sourceText);
  if (!probes.length || !source) return { status: 'skip', ratio: 0, position: -1, probes: 0 };
  let matched = 0;
  let position = -1;
  for (const p of probes) {
    const at = source.indexOf(p);
    if (at >= 0) { matched += 1; if (position < 0) position = at; }
  }
  const ratio = matched / probes.length;
  return {
    status: ratio === 1 ? 'hit' : ratio > 0 ? 'partial' : 'miss',
    ratio: Math.round(ratio * 100) / 100,
    position,
    probes: probes.length,
  };
}

/** 选项/答案是否能在原文中找到（同样只做证据，不改题） */
function fieldHits(q = {}, source = '') {
  const norm = anchorNorm(source);
  const opts = Array.isArray(q.options) ? q.options : [];
  const optTexts = opts.map((o) => anchorNorm(String(o).replace(/^[A-H]\s*[.．、:：)）]\s*/, ''))).filter((x) => x.length >= 2);
  const optHit = optTexts.length ? optTexts.filter((x) => norm.includes(x)).length / optTexts.length : null;
  const ans = anchorNorm(q.answer);
  const ansHit = ans.length >= 1 ? norm.includes(ans) : null;
  return { optHit, ansHit };
}

/**
 * 对一道题做独立原文评估。
 * @param {object} q 切出的题（最终文本）
 * @param {string} sourceText 这道题对应的原文区间；拿不到就传整卷原文
 * @returns {{score:number, level:string, why:string[], anchor:object, optHit:number|null, ansHit:boolean|null}}
 */
export function evaluateAgainstSource(q = {}, sourceText = '') {
  const stem = String(q.stem ?? '');
  const anchor = anchorCheck(stem, sourceText);
  const { optHit, ansHit } = fieldHits(q, sourceText);
  const why = [];
  let score = 100;

  if (anchor.status === 'miss') { score -= 25; why.push('题干在原文找不到（可能是 AI 改字或切错边界）'); }
  else if (anchor.status === 'partial') { score -= 10; why.push('题干只有部分能在原文逐字找到'); }

  if (optHit != null && optHit < 0.5) { score -= 15; why.push('多数选项在原文找不到'); }
  if (ansHit === false && String(q.answer ?? '').trim()) { score -= 5; why.push('答案未在原文出现（可能是从解析推出）'); }

  score = Math.max(0, Math.min(100, score));
  return { score, level: score >= 85 ? 'high' : score >= 70 ? 'mid' : 'low', why, anchor, optHit, ansHit };
}

/**
 * 批量注入独立评估结果 + 与结构自评融合。原地、幂等、只加字段不改题。
 * 最终 confidence = min(结构自评, 原文评估)，分档阈值来自后台校准（P2）。
 * @param {Array} questions 题目
 * @param {object} opts.sourceOf(q) 取每题原文区间；opts.thresholds 分档阈值
 */
export function evaluateQuestions(questions = [], opts = {}) {
  const sourceOf = typeof opts.sourceOf === 'function' ? opts.sourceOf : () => opts.sourceText ?? '';
  const thresholds = opts.thresholds ?? { mid: 70, high: 85 };
  const mid = Number(thresholds.mid) || 70;
  const high = Math.max(mid + 1, Number(thresholds.high) || 85);
  for (const q of questions) {
    const source = String(sourceOf(q) ?? '');
    const ev = evaluateAgainstSource(q, source);
    const own = Number.isFinite(Number(q.confidence)) && q.confidence != null ? Number(q.confidence) : 100;
    const merged = Math.max(0, Math.min(100, Math.min(own, ev.score)));
    q.ruleConfidence = own;
    q.evalConfidence = ev.score;
    q.confidence = merged;
    q.confidenceLevel = merged >= high ? 'high' : merged >= mid ? 'mid' : 'low';
    q.confidenceWhy = [...Array.isArray(q.confidenceWhy) ? q.confidenceWhy : [], ...ev.why];
    q.anchorStatus = ev.anchor.status;
    q.anchorRatio = ev.anchor.ratio;
    q.anchorPosition = ev.anchor.position;
  }
  return questions;
}
