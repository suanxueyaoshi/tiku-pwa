// P1-⑥ · 评分规则显式建模（判分引擎 / 组卷 / 讲评共用）
// ---------------------------------------------------------------------------
// 以前判分口径散在 practice/index.js 的几个函数里（"多选少选给一半、错选 0"），
// 是**写死在代码里**的；组卷只有一个 score 数字，多空题怎么按空给分、
// 多选题漏选怎么给部分分，都只能靠老师在题干里手写说明。
//
// 这里把口径抽成一条可存档、可显示、可导出的规则对象（借 QTI 的
// responseDeclaration / responseProcessing 思路，但**不实现 XML 绑定**）：
//   { version, mode, points, blankCount, creditPerBlank, partialRatio, auto }
//
// 四种模式：
//   · all-or-nothing  单选/判断/单空填空：全对才给分
//   · partial-multi   多选：错选 0、漏选给部分分（默认一半，沿用用户已定口径）
//   · per-blank       多空：按空独立计分，答对几个空给几分
//   · subjective      解答/作文/读后续写：不自动判，交人工
//
// 规矩：规则是数据，不是塞进题干的文字；不改 question.stem，不拦作答。
// ---------------------------------------------------------------------------

export const SCORING_RULE_VERSION = 1;
export const MODES = {
  ALL: 'all-or-nothing',
  PER_BLANK: 'per-blank',
  PARTIAL_MULTI: 'partial-multi',
  SUBJECTIVE: 'subjective',
};
export const DEFAULT_PARTIAL_RATIO = 0.5;

const norm = (s) => String(s ?? '')
  .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  .replace(/\s+/g, '')
  .replace(/[，,、；;]/g, ',')
  .replace(/\$/g, '')
  .toLowerCase();

const lettersOf = (v) => {
  const s = Array.isArray(v) ? v.map((x) => String(x ?? '')).join('') : String(v ?? '');
  return [...new Set((s.toUpperCase().match(/[A-H]/g) ?? []))].sort();
};

// 空与空之间用换行/分号分隔；`|` / 「或」留给「同一个空的多种可接受写法」
const splitBlanks = (v) => {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean);
  return String(v ?? '').split(/\r?\n|[；;]/).map((x) => x.trim()).filter(Boolean);
};

// 同一空的多种写法有两套历史口径：编辑器写入用「或/或者」（见 bank/editor-model.js
// 的 answersFromEditor），导入/变体用 `|｜,`（见 variants.js）。判分必须两套都认，
// 否则「甲|乙」被编辑器规范化成「甲或乙」后，多空判分会把整串当一个写法判错。
// 「或者」要排在「或」前面，避免先匹配短词把「或者」拆出个「者」。
const ACCEPTED_SEP = /或者|或|[|｜,]/;
const splitAccepted = (v) => String(v ?? '').split(ACCEPTED_SEP).map((x) => x.trim()).filter(Boolean);

/** 数一数这题有几个空：显式 blanks > 题干空位 > 答案条数 > 小问数 */
export function countBlanks(q = {}) {
  const explicit = Number(q.blanks ?? q.blankCount);
  if (Number.isFinite(explicit) && explicit >= 2) return Math.min(explicit, 12);
  const stem = String(q.stem ?? '');
  const marks = (stem.match(/_{2,}|＿{2,}|[（(]\s*\d+\s*[）)]/g) ?? []).length;
  const ansLines = splitBlanks(q.parts?.[0]?.answer ?? q.answer ?? '').length;
  const parts = Array.isArray(q.parts) ? q.parts.filter((p) => String(p?.answer ?? '').trim()).length : 0;
  return Math.min(Math.max(marks, ansLines, parts, 1), 12);
}

/**
 * 为一道题生成评分规则。
 * @param {object} q 题目
 * @param {object} opts { score: 满分 }
 */
export function scoringRuleFor(q = {}, { score = 5 } = {}) {
  const points = Math.max(0, Number(score) || 0);
  const type = String(q.type ?? 'fill');
  let mode = MODES.ALL;
  if (['solve', 'essay', 'writing', 'short'].includes(type)) mode = MODES.SUBJECTIVE;
  else if (type === 'multi') mode = MODES.PARTIAL_MULTI;
  else {
    const blanks = countBlanks(q);
    if (blanks >= 2) mode = MODES.PER_BLANK;
  }
  const blankCount = mode === MODES.PER_BLANK ? countBlanks(q) : 1;
  return {
    version: SCORING_RULE_VERSION,
    mode,
    points,
    blankCount,
    creditPerBlank: blankCount > 0 ? Math.round((points / blankCount) * 10) / 10 : 0,
    partialRatio: DEFAULT_PARTIAL_RATIO,
    auto: mode !== MODES.SUBJECTIVE,
  };
}

/** 规则的人话说明（讲评页 / 答案卷直接显示，不用塞进题干） */
export function describeRule(rule) {
  if (!rule) return '';
  if (rule.mode === MODES.SUBJECTIVE) return '主观题：按评分细则人工判，系统不自动给分';
  if (rule.mode === MODES.PARTIAL_MULTI) return `多选题：全对 ${rule.points} 分，漏选给 ${Math.round(rule.partialRatio * 100)}%，错选 0 分`;
  if (rule.mode === MODES.PER_BLANK) return `按空计分：共 ${rule.blankCount} 空，每空 ${rule.creditPerBlank} 分，合计 ${rule.points} 分`;
  return `全对才给分：${rule.points} 分`;
}

/**
 * 按规则算一次作答。
 * @returns {{score:number,max:number,ratio:number,auto:boolean,detail:Array}}
 */
export function gradeByRule(rule, expected, given) {
  const r = rule ?? scoringRuleFor({});
  const max = r.points;
  const round = (n) => Math.round(n * 10) / 10;
  if (r.mode === MODES.SUBJECTIVE) {
    return { score: 0, max, ratio: 0, auto: false, detail: [{ blank: 0, ok: null, reason: '需人工判' }] };
  }
  if (r.mode === MODES.PARTIAL_MULTI) {
    const correct = lettersOf(expected);
    const mine = lettersOf(given);
    const wrong = mine.filter((x) => !correct.includes(x));
    let ratio = 0;
    if (!mine.length) ratio = 0;
    else if (wrong.length) ratio = 0;
    else if (mine.length === correct.length) ratio = 1;
    else ratio = r.partialRatio;
    return {
      score: round(max * ratio), max, ratio, auto: true,
      detail: [{ blank: 0, ok: ratio === 1, reason: wrong.length ? `错选 ${wrong.join('')}` : ratio === 1 ? '全对' : ratio ? '少选给部分分' : '没选' }],
    };
  }
  if (r.mode === MODES.PER_BLANK) {
    const exp = splitBlanks(expected);
    const got = splitBlanks(given);
    const n = Math.max(exp.length, r.blankCount, 1);
    const detail = [];
    for (let i = 0; i < n; i += 1) {
      const e = norm(exp[i] ?? '');
      const g = norm(got[i] ?? '');
      // 同空多写法：认「或/或者」（编辑器口径）也认 `|｜,`（导入/变体口径）
      const accepted = e ? splitAccepted(e) : [];
      detail.push({ blank: i + 1, ok: !!e && !!g && (accepted.includes(g) || e === g), expected: e, given: g });
    }
    const hit = detail.filter((x) => x.ok).length;
    const ratio = hit / n;
    return { score: round(max * ratio), max, ratio, auto: true, detail };
  }
  const ok = !!norm(expected) && norm(expected) === norm(given);
  return { score: ok ? max : 0, max, ratio: ok ? 1 : 0, auto: true, detail: [{ blank: 0, ok, expected: norm(expected), given: norm(given) }] };
}

/** 组卷条目上挂规则快照；不改原 item */
export function withScoring(item = {}, q = {}) {
  return { ...item, scoring: scoringRuleFor(q, { score: item.score ?? q.score ?? 5 }) };
}
