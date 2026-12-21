// 切题收口（各科目共用）：让「切题丢了」不再靠老师在校对页手工补。
//
// 两件事：
// ① ownedText：这道题实际拥有的全部文本 = 题干 + 选项 + 答案 + 解析 + 所属材料正文。
//    判据是「真的丢了」才算丢，不把材料/选项误标成丢失。
//    （原校对页「文档原文」面板 2026-11-23 下线，字段仍留：双通道互校采用 B 要同步写，
//      切题不丢的回归测试也用它做判据。）
// ② 无主行回收：没被任何题目区间覆盖的原文行，按就近原则并回上一道题，
//    而不是悄悄丢弃、留到校对页让老师发现。卷头、页眉、答案区不回收。
//
// 2026-11-12：用户反馈语文第 24 题整篇阅读材料被标红，其实是材料挂在材料组里、
// 不在 stem 里，属于误报；同时语文切题确实有「散行丢弃」。一并处理，语文/英语/
// 数学及其它科目走同一个收口。
import { enforceTypeSchema, typeSchemaWarning } from './type-schema.js';
import { profileGate } from './profile-gate.js';
import { annotateQuestions, loadCalibration } from './rules.js';
import { evaluateQuestions } from './evaluate.js';

const NOISE = /^(?:\[\[(?:PAGE|IMG|TBL)[^\]]*\]\]|第?\s*\d{1,3}\s*页(?:共\s*\d+\s*页)?|[-—=＝_·．.。\s]{0,8})$/;
const ANSWER_BLOCK = /^(?:【(?:答案|解析|详解|例文|参考译文|导语|\d+\s*题详解)】?|参考答案|答案[:：]|解析[:：]|分析[:：]|详解[:：]|\d{1,3}\s*[.．、]\s*【答案】|[①②③④⑤⑥⑦⑧⑨⑩])/;
// 版式/结构行：卷头、大题标题、材料导语，本来就不属于任何一道题，不回收也不标红
const STRUCT_LINE = /^(?:(?:19|20)\d{2}年.{0,30}(?:试卷|试题)$|[一二三四五六七八九十]+\s*[、.]|卷[一二三四五六七八九十]|本试卷|注意事项|阅读下面的|完成下面|完成下列)/;
// 答案/评分细则碎片：看似散行，其实属于参考答案，不能回收进题干
const ANSWER_FRAGMENT = /^(?:内容上|结构上|语言上|立意|示例|点评|参考)[:：]|[①②③④⑤⑥⑦⑧⑨⑩]/;
// 选项行（含「A. x  B. y」挤在一行的情况）：早已收进 q.options，不算无主行
const OPTION_LIKE = /^\s*[A-H]\s*[.．、:：)）]/;
const NUM_LINE = /^\s*\d{1,3}\s*[.．、)）]/;

function isNoise(line) { return !line || NOISE.test(line) || line.length < 2; }
function isAnswerLine(line) { return ANSWER_BLOCK.test(line); }

/** 行号缺失的管线（英语等）：按题号在原文里定位区间，用于覆盖率与原文对照 */
function inferLineRanges(questions, lines) {
  const withNo = questions.filter((q) => q.no !== '' && q.no != null);
  const broken = questions.filter((q) => q.lineStart == null || q.lineEnd == null
    || !Number.isFinite(Number(q.lineStart)) || !Number.isFinite(Number(q.lineEnd))
    || Number(q.lineEnd) < Number(q.lineStart));
  if (!broken.length || withNo.length < 2) return 0;
  const marks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*(\d{1,3})\s*[.．、]/.exec(String(lines[i] ?? ''));
    if (m) marks.push({ no: m[1], idx: i });
  }
  let inferred = 0;
  for (const q of broken) {
    const at = marks.findIndex((x) => x.no === String(q.no));
    if (at < 0) continue;
    q.lineStart = marks[at].idx;
    q.lineEnd = at + 1 < marks.length ? marks[at + 1].idx - 1 : lines.length - 1;
    inferred += 1;
  }
  return inferred;
}

/** 覆盖区间（题目 + 材料组） */
function coveredMask(questions, materialGroups, lines) {
  const covered = new Uint8Array(lines.length);
  const mark = (a, b) => {
    const s = Math.max(0, Math.min(lines.length, Number(a) || 0));
    const e = Math.max(s, Math.min(lines.length, Number(b) || s));
    for (let i = s; i < e; i += 1) covered[i] = 1;
  };
  // lineEnd 是「最后一行内容」的闭区间行号，mark 按 [s,e) 覆盖，必须 +1；
  // 否则每题最后一行（常见是 (2) 小问 / 末选项）被当孤儿行回收，重复追加进题干。
  for (const q of questions) {
    const s = Number(q.lineStart) || 0;
    const rawEnd = q.lineEnd == null ? NaN : Number(q.lineEnd);
    const e = Number.isFinite(rawEnd) ? rawEnd : s;
    mark(s, e + 1);
  }
  // 材料正文行也算「已收纳」，不能因为不在 stem 里就被当成孤儿塞进题干
  for (const m of materialGroups) {
    const s = Number(m.lineStart) || 0;
    const text = String(m.text ?? '');
    const rowCount = text ? text.split('\n').filter(Boolean).length : 0;
    if (rowCount) mark(s, s + rowCount + 2);
  }
  return covered;
}

/**
 * @param {object} result splitPaper 的返回值 { title, questions, lines, materialGroups?, warnings? }
 * @param {string} subject 学科（仅用于日志/统计）
 */
export function finalizeSplit(result, subject = '') {
  const questions = Array.isArray(result?.questions) ? result.questions : [];
  const lines = Array.isArray(result?.lines) ? result.lines : [];
  const materials = Array.isArray(result?.materialGroups) ? result.materialGroups : [];
  const warnings = Array.isArray(result?.warnings) ? [...result.warnings] : [];
  if (!questions.length || !lines.length) return { ...result, ownedTextFor: () => '' };

  // 英语专用管线不写 lineStart/lineEnd，以前直接跳过推断，导致校对页完全没有原文对照。
  // 现在按题号在原文里定位区间（inferLineRanges），让老师能核对「这一题录进来丢了什么」。
  // 但英语篇章长、行内空号多，**只推断不回收**：散行大多是 passage 正文或答案区，
  // 回收会把整篇文章塞进题干。材料正文由 ownedText 计入，不会误标红。
  const isEnglish = subject === 'english';
  const inferredCount = inferLineRanges(questions, lines);
  const covered = coveredMask(questions, materials, lines);
  const skipRecovery = isEnglish || inferredCount > 0;

  // 答案解析行其实已经进了 q.answer / q.solution（语文卷是逐题内联答案），
  // 不能因为不在题目行区间里就被当成「孤儿」塞回题干。
  const answerRows = new Set();
  for (const q of questions) {
    for (const field of [q.answer, q.solution]) {
      for (const row of String(field ?? '').split('\n')) {
        const t = row.trim();
        if (t.length >= 4) answerRows.add(t);
      }
    }
  }

  // 按原文顺序排列，孤儿行就近吸附到「上方最近的题」
  const ordered = [...questions].sort((a, b) => (Number(a.lineStart) || 0) - (Number(b.lineStart) || 0));
  const firstStart = Number(ordered[0]?.lineStart) || 0;
  const recovered = [];
  let run = [];
  const flush = () => {
    // 连续孤儿行超过 3 行，多半是答案区/整块材料，宁可保留也不硬塞进题干
    if (!run.length || run.length > 3) { run = []; return; }
    const anchor = [...ordered].reverse().find((q) => (Number(q.lineStart) || 0) <= run[0].idx);
    if (!anchor) { run = []; return; }
    const addition = run.map((x) => x.text).join('\n');
    anchor.stem = [String(anchor.stem ?? '').trim(), addition].filter(Boolean).join('\n');
    anchor.lineEnd = Math.max(Number(anchor.lineEnd) || 0, run[run.length - 1].idx);
    for (const x of run) covered[x.idx] = 1;
    recovered.push(...run.map((x) => ({ line: x.idx, no: anchor.no })));
    run = [];
  };

  if (!skipRecovery) for (let i = firstStart; i < lines.length; i += 1) {
    if (covered[i]) { flush(); continue; }
    const text = String(lines[i] ?? '').trim();
    if (isNoise(text) || isAnswerLine(text) || STRUCT_LINE.test(text)
      || ANSWER_FRAGMENT.test(text) || OPTION_LIKE.test(text)) { flush(); continue; }
    // 已收纳到答案/解析的行：算「没丢」，但不回收进题干
    if (answerRows.has(text)) { covered[i] = 1; flush(); continue; }
    // 落单的题号行 = 可能漏切了一题，不能塞进上一题，交给缺号体检报告
    if (NUM_LINE.test(text)) { flush(); continue; }
    run.push({ idx: i, text });
  }
  flush();

  // 每题「已收纳文本」：材料组的标题/作者/导语/正文/译文都算已收纳，
  // 否则整篇文章（甚至标题）会被校对页误标成「切题丢了」
  const matById = new Map(materials.map((m) => [m.id, [
    m.title, m.author, m.source, m.lead, m.text, m.translation,
  ].filter((x) => x != null && String(x).trim()).join('\n')]));
  // 语文 lead 题的原文区间覆盖整个材料组（含同组其它小题的题干/选项）。
  // 那些内容已收纳到同组的别的题目里，不该在 lead 题的红底里报「丢了」。
  const groupById = new Map();
  for (const q of questions) {
    if (!q.materialId) continue;
    const t = [q.stem, ...(Array.isArray(q.options) ? q.options : []), q.answer, q.solution]
      .filter((x) => x != null && String(x).trim()).join('\n');
    groupById.set(q.materialId, `${groupById.get(q.materialId) ?? ''}\n${t}`);
  }
  for (const q of questions) {
    const parts = [
      q.stem,
      ...(Array.isArray(q.options) ? q.options : []),
      q.answer,
      q.solution,
      matById.get(q.materialId) || '',
      groupById.get(q.materialId) || '',
    ];
    q.ownedText = parts.filter((x) => x != null && String(x).trim()).join('\n');
  }

  // P0 独立评估层：切题器自评 + "拿最终题干回原文逐字比对"的独立评估，
  // 两者取小作为 confidence。分档阈值来自 P2 后台校准，界面不新增任何控件。
  // 必须在散行回收 / ownedText 计算完成后跑，评估的才是真正要进草稿的文本。
  {
    const calibration = loadCalibration();
    const rawSource = lines.join('\n');
    const sourceOf = (q) => {
      const s = Math.max(0, Number(q.lineStart) || 0);
      const e = Math.min(lines.length, (Number(q.lineEnd) || s) + 1);
      const slice = lines.slice(s, e).join('\n');
      return slice.length >= 12 ? slice : rawSource;
    };
    annotateQuestions(questions, { thresholds: calibration });
    evaluateQuestions(questions, { sourceOf, thresholds: calibration });
  }

  if (recovered.length) {
    warnings.push(`已自动回收 ${recovered.length} 行原文到相邻题目（不用手工补）`);
  }

  // P0-⑤：题型必须属于本学科字典，否则落到「其它」并把原值保真到 typeRaw。
  // 不改学科、不改题数、不删题；给一条体检提示让老师在校对页看得见。
  const typeReport = enforceTypeSchema(questions, subject);
  const typeWarn = typeSchemaWarning(typeReport);
  if (typeWarn) warnings.push(typeWarn);

  // P1-⑧：这里是语文/英语/数学所有切题管线的共同出口，按本学科 profile 做一次
  // 「松紧度体检」，让 minStem / maxNumber 不再只是定义了却没人读的旋钮。
  // 只追加提示，不改题、不删题（沿用 P0 规矩）。
  const profileReport = profileGate(questions, subject);
  warnings.push(...profileReport.warnings);

  return { ...result, warnings, recoveredLines: recovered, subject, typeSchema: typeReport, profileGate: profileReport };
}
