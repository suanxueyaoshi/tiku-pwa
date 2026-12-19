// P1-③ · 低置信度分流 + 纠错回流
// ---------------------------------------------------------------------------
// 校对页的队列顺序恒按原卷题号走（sortByPaperOrder），疑点靠当前题的告警框
// 暴露，不靠打乱顺序。这里的 lowConfidence 只做分流统计，
// 缺的是**回流**：
//   老师改了哪道题的哪个字段、从什么改成什么，以前改完就丢了，
//   下次想调切题/答案解析规则只能靠回忆。
//
// 这里做三件事：
//   1. diffEdit()：把一次 update 的前后差异变成结构化日志条目；
//   2. appendChangeLog()：安全地往草稿/题目上追加（限长、不改原数组）；
//   3. reviewQueue() / summarizeFeedback()：低分题分流出统计，
//      并把「改得最多的字段」翻译成可执行的规则改进提示（这就是规则输入）。
//
// 规矩：只记录，不拦截、不改老师的输入、不自动套用任何规则。
// ---------------------------------------------------------------------------
import { fieldConfidence, confidenceTier } from './confidence.js';
import { calibrateThresholds, loadCalibration, saveCalibration } from '../importer/rules.js';
import { THRESHOLDS as T } from '../parser/thresholds.js';

export const LOW_CONFIDENCE = T.review.lowConfidence;
export const MAX_CHANGE_LOG = 100;
const MAX_TEXT = 400;

/** 会被记录的字段。图片/表格这种大数组只记「变了」，不记全量内容。 */
export const TRACKED_FIELDS = [
  'stem', 'options', 'answer', 'solution', 'type', 'subject', 'subjectRaw',
  'difficulty', 'no', 'group', 'tags', 'materialId', 'score', 'source', 'chapterPath', 'audio',
];
const HEAVY_FIELDS = new Set(['options', 'tags']);

const compact = (v, field) => {
  if (v == null) return '';
  if (HEAVY_FIELDS.has(field) && Array.isArray(v)) return `${v.length} 项`;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return String(s ?? '').length > MAX_TEXT ? `${String(s).slice(0, MAX_TEXT)}…` : String(s ?? '');
};

const same = (a, b) => {
  if (typeof a === 'string' && typeof b === 'string') return a.trim() === b.trim();
  if (a == null && b == null) return true;
  if (Array.isArray(a) || Array.isArray(b) || (a && typeof a === 'object') || (b && typeof b === 'object')) {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  }
  return a === b;
};

/**
 * 一次编辑的差异。只记录真正变了的字段，忽略 change_log 这类元数据自身。
 * @returns {Array<{field:string,from:string,to:string,at:number,by:string,source:string}>}
 */
export function diffEdit(before = {}, after = {}, { at = Date.now(), by = '', source = 'teacher', fields = TRACKED_FIELDS } = {}) {
  const out = [];
  for (const field of fields) {
    if (!(field in (after ?? {}))) continue;   // 没提交的字段不算改动
    if (same(before?.[field], after?.[field])) continue;
    out.push({
      field,
      from: compact(before?.[field], field),
      to: compact(after?.[field], field),
      at,
      by: String(by ?? ''),
      source: String(source ?? 'teacher'),
    });
  }
  return out;
}

/** 追加日志：不修改原数组，限长，坏数据当空 */
export function appendChangeLog(existing, entries, { limit = MAX_CHANGE_LOG } = {}) {
  const prev = Array.isArray(existing) ? existing : [];
  const add = Array.isArray(entries) ? entries : [];
  if (!add.length) return prev.slice(-limit);
  return [...prev, ...add].slice(-limit);
}

/** 低置信度优先队列：排序口径沿用校对页 fieldConfidence，另外打标记和统计 */
export function reviewQueue(drafts = [], { threshold = LOW_CONFIDENCE } = {}) {
  const rows = (Array.isArray(drafts) ? drafts : []).map((d) => {
    const score = Number.isFinite(Number(d?.confidence)) && d.confidence != null
      ? Number(d.confidence)
      : fieldConfidence(d).overall;
    return { ...d, reviewScore: score, lowConfidence: score < threshold };
  });
  rows.sort((a, b) => a.reviewScore - b.reviewScore || (Number(a.no) || 999) - (Number(b.no) || 999));
  return {
    rows,
    threshold,
    total: rows.length,
    lowCount: rows.filter((x) => x.lowConfidence).length,
    lowIds: rows.filter((x) => x.lowConfidence).map((x) => x.id).filter(Boolean),
  };
}

/** 把「老师改了什么」翻译成能直接拿去调规则的提示（后续规则输入） */
const RULE_HINTS = {
  answer: '答案字段改得最多：优先复查卷末答案区识别 / 答案解析逐题配对规则',
  solution: '解析字段改得最多：优先复查【N题详解】回填与题解错位检测',
  stem: '题干改得最多：优先复查切题边界、散行回收与原文对照覆盖',
  type: '题型改得最多：优先复查 sectionType / guessTypeChinese 与题型字典映射',
  subject: '学科改得最多：优先复查 detectSubject 关键词与学科归一化',
  options: '选项改得最多：优先复查选项切分与两栏排版识别',
  no: '题号改得最多：优先复查题号识别与跨页合并',
};

export function summarizeFeedback(logs = []) {
  const list = Array.isArray(logs) ? logs : [];
  const byField = new Map();
  const bySource = new Map();
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    byField.set(e.field, (byField.get(e.field) ?? 0) + 1);
    bySource.set(e.source ?? 'teacher', (bySource.get(e.source ?? 'teacher') ?? 0) + 1);
  }
  const fields = [...byField.entries()]
    .map(([field, n]) => ({ field, n }))
    .sort((a, b) => b.n - a.n || a.field.localeCompare(b.field));
  const hints = fields.filter((x) => RULE_HINTS[x.field]).slice(0, 3).map((x) => RULE_HINTS[x.field]);
  return {
    total: list.length,
    byField: fields,
    bySource: [...bySource.entries()].map(([source, n]) => ({ source, n })),
    topField: fields[0]?.field ?? '',
    hints,
  };
}

// ---------------------------------------------------------------------------
// 方案第 2 层 · 原因码 + 修正看板 + 难例回流（2026-11-22）
// ---------------------------------------------------------------------------
// 老师以前点「标记有问题」只能写一句自由文本，改完就散在 flagNote 里，
// 没人知道「这类问题见过几次」。原因码把「没问题说清哪里有问题」变成一次点击。
// 规矩照旧：只提示、不自动套用。看板说「这类错了 7 次，建议看 XX 规则」，
// 改不改规则、改哪条，永远是人的决定。
/** 标记原因码。hint 指向一条可执行规则，不是空泛的「注意质量」。 */
export const FLAG_REASONS = [
  { id: 'formula-empty', label: '公式没认出来 / 空', field: 'stem', hint: '复查公式还原：Word 的 EQ 域 / MathType OLE / OMML，PDF 的矢量根号与分式线' },
  { id: 'split-wrong', label: '切错题 / 题干断', field: 'stem', hint: '复查切题边界、散行回收与原文覆盖；别把答案解析当题干' },
  { id: 'no-messed', label: '题号乱 / 缺号重号', field: 'no', hint: '复查题号识别与跨页合并；注意「12-2」这类子题号' },
  { id: 'table-wrong', label: '表格错列 / 串行', field: 'options', hint: '复查表格按线聚簇、格内文字 viewport 排序、定列用字块中心' },
  { id: 'answer-misplaced', label: '答案错位 / 答案错', field: 'answer', hint: '复查卷末答案区切分与逐题配对；解析版里答案常连着写' },
  { id: 'option-wrong', label: '选项漏了 / 串了', field: 'options', hint: '复查选项切分与双栏排版判定（真双栏左右共用基线）' },
  { id: 'image-lost', label: '图丢了 / 图串题', field: 'stem', hint: '复查 [[IMG:n]] 绑定；占位图只能置空，绝不能删 images 数组元素' },
  { id: 'other', label: '其他（下面写清楚）', field: '', hint: '' },
];

export const reasonLabel = (code) => FLAG_REASONS.find((r) => r.id === code)?.label ?? '';
export const isReason = (code) => FLAG_REASONS.some((r) => r.id === code);

/** 标记时写进 change_log 的那一条。field 用 flagReason，和字段改动区分开。 */
export function reasonEntry(code, { at = Date.now(), by = '', note = '' } = {}) {
  if (!isReason(code)) return null;
  return {
    field: 'flagReason',
    from: '',
    to: reasonLabel(code),
    at,
    by: String(by ?? ''),
    source: 'teacher',
    reason: code,
    ...(note ? { note: String(note).slice(0, 400) } : {}),
  };
}

/** 按原因码汇总，给出「这类错了 N 次，建议看 XX 规则」的可执行提示。 */
export function summarizeReasons(logs = []) {
  const list = Array.isArray(logs) ? logs : [];
  const byCode = new Map();
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const code = e.reason || (e.field === 'flagReason' ? e.to : '');
    if (!code) continue;
    byCode.set(code, (byCode.get(code) ?? 0) + 1);
  }
  const items = [...byCode.entries()]
    .map(([code, n]) => {
      const r = FLAG_REASONS.find((x) => x.id === code || x.label === code);
      return { code: r?.id ?? code, label: r?.label ?? code, n, hint: r?.hint ?? '' };
    })
    .sort((a, b) => b.n - a.n || a.code.localeCompare(b.code));
  return {
    total: items.reduce((s, x) => s + x.n, 0),
    items,
    hints: items.filter((x) => x.hint).slice(0, 3).map((x) => `「${x.label}」${x.n} 次：${x.hint}`),
  };
}

/**
 * 难例池：不是另存一份数据，而是从草稿里按标记实时筛。
 * 每条带原文件指纹 + 当时的规则版本，争议题能用当时的配置复现。
 */
export function hardCasePool(drafts = [], { limit = 50 } = {}) {
  return (Array.isArray(drafts) ? drafts : [])
    .filter((d) => d?.flagged)
    .map((d) => ({
      id: d.id,
      no: d.no ?? '',
      stem: String(d.stem ?? '').slice(0, 80),
      reason: d.flagReason ?? '',
      reasonText: reasonLabel(d.flagReason) || d.flagNote || '',
      note: d.flagNote ?? '',
      sourceFile: d.source_file ?? '',
      ruleVersion: d.version ?? '',
      changeCount: Array.isArray(d.change_log) ? d.change_log.length : 0,
      at: d.flaggedAt ?? 0,
    }))
    .sort((a, b) => (b.at || 0) - (a.at || 0))
    .slice(0, limit);
}

/**
 * 三档人审量/误报率（第4批 · 自家标定看板）。
 * 误报率 = 这一档里被老师改过的比例（change_log 非空即算「机器给了要改的东西」）。
 * 数据源是老师真实修正，不是厂商数字；阈值取当前标定值，没标定就用 thresholds.js。
 */
export function bandStats(drafts = [], calibration = null) {
  const low = Number(calibration?.mid) || T.review.lowConfidence;
  const high = Math.max(low + 1, Number(calibration?.high) || T.review.highConfidence);
  const buckets = { high: { total: 0, edited: 0 }, mid: { total: 0, edited: 0 }, low: { total: 0, edited: 0 } };
  for (const d of Array.isArray(drafts) ? drafts : []) {
    const t = confidenceTier(d, { mid: low, high });
    if (!t) continue;
    const b = buckets[t.tier];
    b.total += 1;
    if (Array.isArray(d.change_log) && d.change_log.length) b.edited += 1;
  }
  const out = {};
  for (const [k, v] of Object.entries(buckets)) {
    out[k] = { ...v, rate: v.total ? v.edited / v.total : null };
  }
  return { ...out, thresholds: { low, high } };
}

/**
 * P2 · 后台阈值回流（2026-11-20）
 * 老师每次确认/修改都已经在 change_log 里，这里只是"定期拿它把分档阈值校准一次"。
 * 不改题、不写库、不联网、不提示、不新增任何界面控件；纯本地统计。
 * 触发点：校对确认后 / 下一批导入后，且 10 分钟内最多跑一次。
 */
const CALIB_RUN_KEY = 'tiku.importer.calibration.lastRun';
const CALIB_MIN_GAP = 10 * 60 * 1000;

export async function maybeRecalibrate({ force = false } = {}) {
  try {
    if (typeof localStorage === 'undefined') return false;
    const now = Date.now();
    const last = Number(localStorage.getItem(CALIB_RUN_KEY) || 0);
    if (!force && now - last < CALIB_MIN_GAP) return false;
    localStorage.setItem(CALIB_RUN_KEY, String(now));
    const data = await import('../data/index.js');
    const [drafts, bank] = await Promise.all([
      data.list('draft', { limit: 500 }).catch(() => ({ rows: [] })),
      data.list('question', { limit: 500 }).catch(() => ({ rows: [] })),
    ]);
    const rows = [...(drafts.rows ?? []), ...(bank.rows ?? [])];
    const base = loadCalibration();
    const next = calibrateThresholds(rows, base);
    if (next.samples >= base.samples) saveCalibration(next);
    return next;
  } catch { return false; }
}

/** 导出成可存档的紧凑 JSON 行（给以后做规则回放用，不在这里自动执行） */
export function feedbackToJsonl(logs = []) {
  return (Array.isArray(logs) ? logs : []).map((e) => JSON.stringify(e)).join('\n');
}
