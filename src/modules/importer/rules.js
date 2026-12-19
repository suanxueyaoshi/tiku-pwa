// 录入规则增强：把演示页四项能力落成可复用纯函数。
// 设计铁律：
// 1) 系统自动选最优规则，不把技术开关丢给用户操心；界面只呈现"用了什么 + 结果如何"。
// 2) 全部本地规则，不联网、不算 AI、不写库；只产出"诊断/置信度/建议/查重命中"。
// 3) 人工闸门不动：查重只提示三选，绝不静默删改已有题；草稿仍要逐条确认才入库。
import { THRESHOLDS as T } from '../parser/thresholds.js';

const NL = '\n';

/* ---------------- 噪声 / 占位符（与 index.js 的 NOISE 同源，补演示页那几类） ---------------- */
const NOISE_RE = /^(注意事项|考生须知|密封线|绝密|机密|姓名|班级|学号|考号|准考证号|考试时间|答题时间|满分|科目|座位号|共\s*\d+\s*页|第\s*\d+\s*页)/;
const PLACE_RE = /\[\[IMG:\d+\]\]|〔公式〕|【公式】|（空）|（见图）|原卷公式\/图形/g;
const NUM_HEAD = /^\s*\d{1,3}\s*[.．、)]\s*(?!\d)/m;

/* ---------------- P2：后台阈值校准（反馈闭环，界面零感知） ---------------- */
// 阈值不再写死：从老师真实修正样本里算出来，只用于排序/高亮，不裁决入库。
export const DEFAULT_CALIBRATION = Object.freeze({
  mid: T.review.lowConfidence,
  high: T.review.highConfidence,
  samples: 0,
  updatedAt: 0,
});
const CALIB_KEY = 'tiku.importer.calibration';
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

export function loadCalibration() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CALIB_KEY) : '';
    const c = raw ? JSON.parse(raw) : null;
    const mid = clamp(Number(c?.mid) || DEFAULT_CALIBRATION.mid, 60, 80);
    const high = clamp(Number(c?.high) || DEFAULT_CALIBRATION.high, mid + 8, 95);
    return { mid, high, samples: Number(c?.samples) || 0, updatedAt: Number(c?.updatedAt) || 0 };
  } catch { return { ...DEFAULT_CALIBRATION }; }
}

export function saveCalibration(c = {}) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(CALIB_KEY, JSON.stringify({
      mid: clamp(Number(c.mid) || 70, 60, 80),
      high: clamp(Number(c.high) || 85, 80, 95),
      samples: Number(c.samples) || 0,
      updatedAt: Number(c.updatedAt) || Date.now(),
    }));
    return true;
  } catch { return false; }
}

/**
 * 从"人工修正样本"反推分档阈值。样本不足或信号不明显时保持保守（最多挪 2 分）。
 * @param rows [{ confidence, change_log }]，只统计有 confidence 的题
 */
export function calibrateThresholds(rows = [], base = loadCalibration()) {
  const list = Array.isArray(rows) ? rows : [];
  const buckets = [[], [], []]; // low / mid / high
  let samples = 0;
  for (const r of list) {
    const score = Number(r?.confidence);
    if (!Number.isFinite(score)) continue;
    const edited = Array.isArray(r?.change_log) && r.change_log.length > 0;
    const bucket = score < T.review.lowConfidence ? 0 : score < T.review.highConfidence ? 1 : 2;
    buckets[bucket].push(edited ? 1 : 0);
    samples += 1;
  }
  const rate = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const rLow = rate(buckets[0]);
  const rMid = rate(buckets[1]);
  const rHigh = rate(buckets[2]);
  // 信号：中分桶错误率明显高于高分桶 → 把 mid 往上抬（更多题进人工视野）；
  // 中分桶错误率明显低于高分桶 → 微降 mid（样本足够才动）。
  let mid = clamp(Number(base?.mid) || 70, 60, 80);
  let high = clamp(Number(base?.high) || 85, mid + 8, 95);
  if (samples >= 20 && rMid != null && rHigh != null) {
    const diff = rMid - rHigh;
    if (diff > 0.15) mid = clamp(mid + 2, 60, 80);
    else if (diff < -0.15) mid = clamp(mid - 2, 60, 80);
  }
  high = clamp(Number.isFinite(rLow) && rLow < 0.05 && samples >= 40 ? high - 1 : high, mid + 8, 95);
  return { mid, high, samples, updatedAt: Date.now(), rates: { low: rLow, mid: rMid, high: rHigh } };
}

/* ---------------- P0-A：逐题置信度 + 原因（复用 normalize.confidenceOf 的口径，补可读原因） ---------------- */
/**
 * 给一道切出的题算置信度详情。返回 { score, level, why[] }。
 * 只做低风险判断，分数用于"校对时排序 + 可疑高亮"，绝不自动拒收。
 */
export function confidenceDetail(q = {}, opts = {}) {
  const thresholds = opts.thresholds ?? DEFAULT_CALIBRATION;
  const stem = String(q.stem ?? '');
  const options = Array.isArray(q.options) ? q.options : [];
  const answer = String(q.answer ?? '');
  const type = String(q.type ?? '');
  const no = String(q.no ?? '');
  const subject = String(q.subject ?? '');
  const noImageStem = stem.replace(/\[\[IMG:\d+\]\]/g, '').trim();
  let score = 100;
  const why = [];
  const cut = (n, reason) => { score -= n; why.push(reason); };

  if (!stem.trim()) cut(60, '题干为空');
  else if (noImageStem.length < 6) cut(20, '题干过短');

  if (options.length) {
    if (options.length < 2) cut(28, '选项不足 2 个');
    else if (![2, 3, 4, 5, 6].includes(options.length)) cut(15, `选项有 ${options.length} 个（不常见）`);
    const letters = options.map((o) => String(o).trim()[0]).join('');
    if (type === 'choice' && !/^[A-H]+$/.test(letters)) cut(22, '选项字母不连续');
  }
  if (type === 'choice' && !options.length) cut(30, '选择题没有任何选项');

  const essayLike = (subject === 'chinese' && type === 'essay') || (subject === 'english' && type === 'writing');
  if (!answer.trim() && !essayLike) cut(15, '没认出答案');

  const places = (stem + NL + options.join(NL)).match(PLACE_RE)?.length ?? 0;
  if (places) cut(Math.min(30, places * 8), `${places} 处公式/图形还是占位符`);
  if (/\^\{\}|_\{\}/.test(stem)) cut(10, '有空的上下标');
  if (/（\s*）|\(\s*\)/.test(stem) && type === 'fill') cut(5, '填空题却没有留空');
  if (!no) cut(5, '没有题号');
  if (subject === 'chinese' && /\$/.test(stem)) cut(40, '题干有 $ 数学化污染');

  score = Math.max(0, Math.min(100, score));
  const mid = Number(thresholds.mid) || 70;
  const high = Math.max(mid + 1, Number(thresholds.high) || 85);
  const level = score >= high ? 'high' : score >= mid ? 'mid' : 'low';
  return { score, level, why };
}

/** 批量给切题结果注入 confidence / confidenceWhy（原地、幂等） */
export function annotateQuestions(questions = [], opts = {}) {
  for (const q of questions) {
    const d = confidenceDetail(q, opts);
    q.confidence = d.score;
    q.confidenceWhy = d.why;
    q.confidenceLevel = d.level;
  }
  return questions;
}

/* ---------------- P0-B：自动规则决策（系统内部选最优，不暴露开关） ---------------- */
/**
 * 根据卷面特征自动决定该用哪套切题策略。返回决策对象 + 人类可读的诊断说明。
 * 上层拿它显示"系统已自动选择"，不需要用户点任何开关。
 */
export function autoDecide(text = '') {
  const s = String(text ?? '');
  const nos = (s.match(/^\s*\d{1,3}\s*[.．、]/gm) ?? []).length;
  const restart = /^\s*[12]\s*[.．、]/m.test(s) && /^(\s*\d{1,3}\s*[.．、].*\n){3,}\s*1\s*[.．、]/m.test(s);
  const hasRangeAnswer = /\d{1,3}\s*[-—~至到]\s*\d{1,3}\s*[：:.．、]?\s*[A-Ha-h]{2,}/.test(s);
  const lineOpt = /^\s*[A-H]\s*[.．、:：)）]/m.test(s);
  const inlineOpt = /(?:^|\s)[A-H]\s*[.．、]\s*[\s\S]{0,200}?[A-H]\s*[.．、]/.test(s);
  const hasAnswer = /(?:【答案】|参考答案|答案\s*[:：])/.test(s);

  const decision = {
    looseNumber: nos > 0,                 // 题号识别：宽松（数字+标点，带 (?!\d) 防小数）
    keepDuplicateNos: restart,            // 题号重启（章节/多套卷）→ 保留重号
    noiseFilter: true,                    // 卷头/页脚/考生信息：恒开
    optionContinuous: lineOpt || inlineOpt, // 选项连续字母校验
    looseOptionRescue: inlineOpt,         // 跨行/跨栏选项兜底
    rangeAnswer: hasRangeAnswer,          // 区间答案展开
    inlineAnswer: hasAnswer,              // 行内答案块解析
  };
  const applied = [];
  if (decision.looseNumber) applied.push('题号宽松识别（防小数误切）');
  if (decision.noiseFilter) applied.push('卷头/页脚噪声过滤');
  if (decision.optionContinuous) applied.push('选项连续字母校验');
  if (decision.looseOptionRescue) applied.push('跨行选项兜底');
  if (decision.rangeAnswer) applied.push('区间答案展开');
  if (decision.inlineAnswer) applied.push('行内答案解析');
  if (decision.keepDuplicateNos) applied.push('保留分节重号');
  return { decision, applied, sourceNos: nos, summary: applied.length ? `自动启用 ${applied.length} 项规则` : '按默认规则处理' };
}

/* ---------------- P1-B：导入前体检（切之前先看这份卷子适不适合直接切） ---------------- */
/**
 * 对整卷做本地体检。返回适合度、预估题数、将被丢弃的噪声行、认出的答案格式、建议。
 * 不写库、不联网。报告只提示，不拒收。
 */
export function preflight(text = '') {
  const s = String(text ?? '').replace(/\r/g, '');
  const lines = s.split(NL).map((x) => x.trim()).filter(Boolean);
  const nos = (s.match(/^\s*\d{1,3}\s*[.．、]/gm) ?? []).length;
  const noise = lines.filter((l) => NOISE_RE.test(l));
  const bad = (s.match(/[\uFFFD\uE000-\uF8FF]/g) ?? []).length;
  const places = (s.match(PLACE_RE) ?? []).length;

  const formats = [];
  if (/(?:答案|参考答案)\s*[:：]/.test(s)) formats.push('行内答案');
  if (/\d{1,3}\s*[-—~至到]\s*\d{1,3}\s*[：:.．、]?\s*[A-Ha-h]{2,}/.test(s)) formats.push('区间答案');
  if (/\b[A-H]\s+[A-H]\b/.test(s)) formats.push('逐题答案');
  if (/【答案】/.test(s)) formats.push('题内答案');

  let score = 100;
  if (noise.length) score -= Math.min(15, noise.length * 3);
  if (bad > 0) score -= 25;
  if (nos === 0) score -= 50;
  if (places > 3) score -= 10;
  score = Math.max(0, Math.round(score));
  const level = score >= 80 ? 'good' : score >= 55 ? 'medium' : 'poor';
  const levelText = level === 'good' ? '适合直接切' : level === 'medium' ? '需要看一眼' : '建议先整理';

  let advice = nos === 0
    ? '没找到行首题号，建议检查排版或用「只补答案」单独补答案。'
    : `按自动规则预计切出 ${nos} 道，切完看逐题置信度，可疑题优先核对。`;
  if (!formats.length) advice += ' 没认出答案格式，可之后用「只补答案」补。';
  else advice += ` 认出的答案格式：${formats.join('、')}。`;
  if (places) advice += ` 有 ${places} 处公式/图形占位符，校对时按原卷补。`;

  return {
    score, level, levelText, estimate: nos,
    noiseLines: noise.slice(0, 5), noiseCount: noise.length,
    bad, places, formats, advice,
    auto: autoDecide(s),
  };
}

/* ---------------- P1-A：跨批次查重（与已入库题库比对，纯本地相似度） ---------------- */
/** 归一化题干：去空白和标点，用于相似度（公式/数字保留） */
export function normStem(s = '') {
  return String(s ?? '').replace(/[\s，。；：、,.!?！？（）()\[\]{}<>_=+−—-]/g, '');
}

/** 字符集合 Jaccard 相似度（保守：对同题不同空格/标点鲁棒，对换题不误报） */
export function similarity(a = '', b = '') {
  const A = normStem(a);
  const B = normStem(b);
  if (!A || !B) return 0;
  const setA = new Set(A);
  const setB = new Set(B);
  let inter = 0;
  for (const ch of setB) if (setA.has(ch)) inter += 1;
  const union = setA.size + setB.size - inter;
  return union ? inter / union : 0;
}

export const DUP_THRESHOLD = 0.55;

/**
 * 在切出的草稿与已入库题之间找相似题。返回按题号索引的命中列表。
 * 只返回"提示"，怎么处理（跳过/仍导入/并标签）由老师定，绝不静默删改已有题。
 * @param questions 切出的题
 * @param bank 已入库题数组 [{ id, stem, tags?, no? }]
 * @param threshold 相似度阈值，默认 0.55（宁可漏报不可误伤）
 */
export function findDuplicates(questions = [], bank = [], threshold = DUP_THRESHOLD) {
  if (!questions.length || !bank.length) return [];
  const hits = [];
  for (const q of questions) {
    let best = null;
    const target = String(q.stem ?? '');
    for (const b of bank) {
      const sim = similarity(target, String(b.stem ?? ''));
      if (sim >= threshold && (!best || sim > best.similarity)) {
        best = { bankId: b.id, bankNo: b.no, bankStem: String(b.stem ?? ''), tags: b.tags ?? '', similarity: sim };
      }
    }
    if (best) hits.push({ no: q.no, stem: target, ...best });
  }
  return hits.sort((a, b) => b.similarity - a.similarity);
}

/** 取一批题的题干签名，供查重前的快速预筛（可选） */
export function stemKey(s = '') { return normStem(s).slice(0, 260); }
