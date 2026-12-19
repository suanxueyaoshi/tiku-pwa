// 四口径度量（第1批 · 造尺子）
// ---------------------------------------------------------------------------
// 为什么要有这个文件：黄金集只校「题数/公式数」这种结构指标，内容对不对
//   从没量过。这里把「正确率」拆成四个可复算的口径，任何识别通道（本地规则、
//   纯 AI、人工）都塞进同一把尺子量，分数才可比较。
//
// 四个口径：
//   ① 题数：切出来的题数 / 真值题数。按题号集合比，多切少切都扣。
//   ② 字符级：题干逐字符 LCS 命中率（去空白/标点差异），容忍空格浮动。
//   ③ 公式一字不差：公式片段 normalizeFormula 归一后**精确相等**才算对，
//      这是行业里最容易虚报的口径（看着对≠一字不差）。
//   ④ 整题能用：上面三样 + 答案，全过才算「这题能直接用」。
//
// 铁律：
//   · 拿不到真值的字段不参与分母（例如原卷版没答案，答案口径就不算它）。
//   · 拿不到识别结果（AI 没跑）就明确返回 null，绝不返回 0 或编一个数。
//   · 纯函数，不联网、不写库、不碰产品代码。
// ---------------------------------------------------------------------------
import { diffStats } from '../../src/modules/proof/diff.js';
import { normalizeFormula } from '../../src/modules/search/text.js';

const WS = /\s+/g;
const stripWs = (s) => String(s ?? '').replace(WS, '');

/** 题干字符级：用 token 级 diff 的缺失/额外估算，返回 0~1。 */
export function charSimilarity(truth = '', got = '') {
  const a = stripWs(truth);
  const b = stripWs(got);
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  const { missing, extra } = diffStats(a, b);
  const wrong = Math.min(missing + extra, a.length + b.length);
  return Math.max(0, 1 - wrong / (a.length + b.length));
}

/** 提一段文本里的公式片段（$...$ 内），归一后比「一字不差」。 */
export function formulasIn(stem = '') {
  const out = [];
  const re = /\$([^$\n]+)\$/g;
  let m;
  while ((m = re.exec(String(stem ?? '')))) {
    const v = normalizeFormula(m[1]).trim();
    if (v) out.push(v);
  }
  return out;
}

/** 一道题的公式 = 显式 formulas + 题干 + 所有选项。两边口径必须对称（真值/识别都走它）。 */
export function formulasInQuestion(q = {}) {
  const parts = [String(q?.stem ?? ''), ...(Array.isArray(q?.options) ? q.options : []).map((x) => String(x ?? ''))];
  return [...new Set(parts.flatMap(formulasIn))];
}

/** 公式一字不差率：真值里每条公式都按归一后在识别结果里找得到才算命中。 */
export function formulaExact(truthFormulas = [], gotFormulas = []) {
  const want = (Array.isArray(truthFormulas) ? truthFormulas : [])
    .map((f) => normalizeFormula(f).trim()).filter(Boolean);
  const got = new Set((Array.isArray(gotFormulas) ? gotFormulas : [])
    .map((f) => normalizeFormula(f).trim()).filter(Boolean));
  if (!want.length) return { rate: null, hit: 0, total: 0 }; // 真值没公式，不参与分母
  let hit = 0;
  const miss = [];
  for (const f of want) {
    if (got.has(f)) hit += 1;
    else miss.push(f);
  }
  return { rate: hit / want.length, hit, total: want.length, miss };
}

/** 按题号建索引；题号统一成字符串，容错 "1" / 1 / "01"。 */
export function byNo(questions = []) {
  const map = new Map();
  for (const q of Array.isArray(questions) ? questions : []) {
    const no = String(q?.no ?? '').replace(/^0+(?=\d)/, '').trim();
    if (no && !map.has(no)) map.set(no, q);
  }
  return map;
}

/** 单题四口径。答案真值为 null/缺时不参与。 */
export function scoreQuestion(truth = {}, got = null) {
  const out = {
    no: String(truth.no ?? ''),
    found: Boolean(got),
    char: null,
    formula: null,
    answer: null,
    usable: false,
    issues: [],
  };
  if (!got) { out.issues.push('这道题没切出来'); return out; }

  const tStem = String(truth.stem ?? '');
  const gStem = String(got.stem ?? '');
  out.char = charSimilarity(tStem, gStem);
  if (out.char < 0.98) out.issues.push(`题干字符级 ${(out.char * 100).toFixed(1)}%`);

  // 公式：显式 formulas + 题干 + 选项，两条通道走同一个函数，口径对称
  const tFormulas = [...new Set([...(truth.formulas ?? []), ...formulasInQuestion(truth)])];
  if (tFormulas.length) {
    const gFormulas = [...new Set([...(got.formulas ?? []), ...formulasInQuestion(got)])];
    const fr = formulaExact(tFormulas, gFormulas);
    out.formula = fr.rate;
    if (fr.miss?.length) out.issues.push(`公式没对上 ${fr.miss.length}/${fr.total}`);
  }

  const tAns = truth.answer;
  const gAns = got.answer;
  if (tAns != null && String(tAns).trim() !== '') {
    out.answer = String(tAns).trim() === String(gAns ?? '').trim();
    if (!out.answer) out.issues.push(`答案 ${JSON.stringify(gAns)} ≠ ${JSON.stringify(tAns)}`);
  }

  // 整题能用：题干逐字达标（≥0.98）+ 公式全中 + 答案对（有的话）
  const charOk = out.char >= 0.98;
  const formulaOk = out.formula == null || out.formula >= 1;
  const answerOk = out.answer == null || out.answer === true;
  out.usable = charOk && formulaOk && answerOk;
  return out;
}

/** 整卷四口径汇总。questions=真值题数组，gotMap=识别结果 byNo，gotCount=识别题数。 */
export function scorePaper(truth = {}, questions = [], gotQuestionList = null) {
  const truthQs = Array.isArray(questions) ? questions : [];
  const noSet = new Set(truthQs.map((q) => String(q?.no ?? '')));
  const gotMap = gotQuestionList == null ? null : byNo(gotQuestionList);
  const per = truthQs.map((t) => scoreQuestion(t, gotMap ? (gotMap.get(String(t.no)) ?? null) : null));

  const avg = (vals) => {
    const xs = vals.filter((v) => typeof v === 'number' && Number.isFinite(v));
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const countRate = gotQuestionList == null ? null
    : noSet.size ? [...noSet].filter((n) => gotMap.has(n)).length / noSet.size : null;

  // 题数：真值 N 题，识别切出 M 题；既看题号覆盖率也看有没有多切
  const count = gotQuestionList == null ? null : {
    truth: noSet.size,
    got: gotQuestionList.length,
    matched: noSet.size ? [...noSet].filter((n) => gotMap.has(n)).length : 0,
    rate: countRate,
    extra: gotQuestionList.filter((q) => !noSet.has(String(q?.no ?? ''))).length,
  };

  return {
    id: truth.id ?? '',
    shape: truth.shape ?? '',
    // 通道没跑就是 null，调用方必须原样显示「未跑」，不许当 0
    ran: gotQuestionList != null,
    metrics: {
      count: countRate,
      char: avg(per.map((p) => p.char)),
      formula: avg(per.map((p) => p.formula)),
      answer: avg(per.map((p) => p.answer === true ? 1 : p.answer === false ? 0 : null)),
      // 整卷没跑：usable 也必须 null，不能因为「每题都没找到」就算成 0%
      usable: gotQuestionList == null || !per.length
        ? null
        : per.filter((p) => p.usable).length / per.length,
    },
    count,
    per,
  };
}

export const METRICS = ['count', 'char', 'formula', 'answer', 'usable'];
export const METRIC_LABEL = {
  count: '题数',
  char: '字符级',
  formula: '公式一字不差',
  answer: '答案',
  usable: '整题能用',
};

/** 把分数格式化成表格单元格；null 显示「未跑」，绝不显示 0%。 */
export function cell(v) {
  if (v == null || !Number.isFinite(v)) return '未跑';
  return `${(v * 100).toFixed(1)}%`;
}
