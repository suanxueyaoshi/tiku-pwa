// 导入 importer · 批 2
// 现在做的是"本地规则切题"：不花 AI 费用，先把"粘贴文本 → 草稿"这条路跑通。
// AI 拆题（用旧版提示词）接在同一个接口后面，以后换实现不影响上层。
import * as auth from '../auth/index.js';
import * as proof from '../proof/index.js';
import { autoWrapMath } from './mathify.js';
import { normalizeQuestion, confidenceOf } from './normalize.js';
import * as data from '../data/index.js';
import { parseDocx } from '../parser/index.js';
import { humanError } from '../../ui/errors.js';
import { vectorFormulaLine } from '../parser/docx-audit.js';
import { extractLiteralTables } from '../parser/literal-table.js';
import { inferAll } from './meta.js';
import { scoreText, collectSplitStats, withSplitQuality } from './quality.js';
import { buildQualityReport, reportWarnings } from './quality-report.js';
import { uncoveredText } from './text-coverage.js';
import { verifyQuestions, browserKatexRenderer, readbackLine } from '../render/readback.js';
import { makeDocument } from './document.js';
import { detectSubjectHits, detectSubjectDetailed } from './profiles.js';
import { UNCLASSIFIED_SUBJECT, subjectName } from '../subject/index.js';
import { attachUrlImages, attachFigureMarkers, figureIndexes, imageIndexes, stripImageMarkers, stripTableMarkers, attachTables, replaceImageMarkersWithLatex, replaceFormulaMarkers } from './markers.js';
import { buildDraft } from './build-draft.js';
import { answerHeadStart, splitAnswerKey, guessAnswerFromSolution, rateToLevel, parseInlineAnswerBlocks } from './answer-split.js';
import { evaluateQuestions } from './evaluate.js';
import { rescueSplitResult } from './ai-rescue.js';
import { loadCalibration, preflight as preflightCheck } from './rules.js';
// 整卷导入 → 试卷档案：只在草稿上带一个卷提示，真正建档在入库（proof.approve）时做
import { paperHintOf } from '../standard-paper/archive.js';
export { answerHeadStart, splitAnswerKey, guessAnswerFromSolution, rateToLevel, parseInlineAnswerBlocks };
export { detectSubjectHits, detectSubjectDetailed };
export { evaluateAgainstSource, evaluateQuestions, anchorCheck, anchorNorm } from './evaluate.js';
export { needsRescue, rescueSplitResult, validateCandidate } from './ai-rescue.js';
export { loadCalibration, saveCalibration, calibrateThresholds, DEFAULT_CALIBRATION } from './rules.js';
// 录入规则增强（2026-11-20）：逐题置信度 / 自动规则决策 / 导入前体检 / 跨批次查重
export { confidenceDetail, annotateQuestions, autoDecide, preflight, findDuplicates, similarity, DUP_THRESHOLD } from './rules.js';
import { UNIFIED_IMPORT_OPTIONS } from './route.js';
import { normalizeRetryPages, pageTextMarker } from './retry-pages.js';
import { cropFigureBoxes } from './figure-crops.js';
import { splitPaper, splitByStructure, upgradeTypeByAnswer, shouldKeepDuplicateNos } from './split-rules.js';
// 规则切题已拆到 split-rules.js；保留门面再导出，外部 importer.splitPaper / importer.shouldKeepDuplicateNos 路径不变
export { splitPaper, splitByStructure, upgradeTypeByAnswer, shouldKeepDuplicateNos };

export const id = 'importer';
export const label = '导入';
export const batch = 2;

/* ---------------- 规则 ---------------- */

/** 同一道题被 Word/重复导入拆出多次时，只留第一条 */
export function dedupeDrafts(items = []) {
  const seen = new Set();
  return items.filter((q) => {
    const key = `${String(q.no ?? '')}|${String(q.stem ?? '').replace(/\s+/g, '').replace(/[，。；：、,.!?！？]/g, '').slice(0, 260)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 同题号合并：和 dedupeDrafts「只留第一条」不同，这里把切散的副本拼回一道题。
 * 起因（2022 山东春考实测）：OCR 把第 18 题切成两份——第一份题干完整但选项 0 个，
 * 第二份只有「下列约束条件中，」+ 4 个选项。dedupeDrafts 因题干不同而两份都留，
 * 结果整卷 37 题（应 30）、第 18 题没有选项。
 *
 * 只合并「题号相同且题干明显同源」的副本；真正不同卷的相同题号（题号重启、章节模式）
 * 靠题干不相近保留下来，不改 shouldKeepDuplicateNos 的既有行为。
 */
function paperIndexForQuestion(question, paperBoundaries = []) {
  const lineStart = Number(question?.lineStart);
  if (!Number.isFinite(lineStart)) return 0;
  return paperBoundaries.reduce((index, boundary) => (
    lineStart >= Number(boundary?.firstQuestionLine) ? index + 1 : index
  ), 0);
}

export function mergeDuplicateDrafts(items = [], paperBoundaries = []) {
  const plain = (s) => String(s ?? '').replace(/\s+/g, '').replace(/[，。；：、,.!?！？（）()\[\]【】《》“”‘’]/g, '');
  const union = (a, b) => {
    const out = [];
    for (const x of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
      if (x && !out.some((y) => String(y) === String(x))) out.push(x);
    }
    return out;
  };
  const longer = (a, b) => (String(a ?? '').length >= String(b ?? '').length ? a : b);

  const out = [];
  for (const q of Array.isArray(items) ? items : []) {
    const no = String(q?.no ?? '').trim();
    if (!no) { out.push(q); continue; }
    const cur = plain(q?.stem);
    let at = -1;
    for (let i = 0; i < out.length; i += 1) {
      if (String(out[i]?.no ?? '').trim() !== no) continue;
      // 同一题号只允许在同一套试卷内合并；汇编边界两侧即使题干相似也必须保留。
      if (paperIndexForQuestion(out[i], paperBoundaries) !== paperIndexForQuestion(q, paperBoundaries)) continue;
      const prev = plain(out[i]?.stem);
      if (!cur || !prev) { if (cur === prev) { at = i; break; } continue; }
      const short = cur.length <= prev.length ? cur : prev;
      const long = cur.length <= prev.length ? prev : cur;
      // 短串是长串前缀，或长串含有短串开头 12 字（题号后第一句被截断的副本）
      if (long.startsWith(short) || (short.length >= 12 && long.includes(short.slice(0, 12)))) { at = i; break; }
    }
    if (at < 0) { out.push(q); continue; }
    const prev = out[at];
    out[at] = {
      ...prev,
      stem: longer(prev.stem, q.stem),
      options: union(prev.options, q.options),
      images: union(prev.images, q.images),
      stemImages: union(prev.stemImages, q.stemImages),
      answer: prev.answer || q.answer,
      solution: longer(prev.solution, q.solution),
      analysis: longer(prev.analysis, q.analysis),
      knowledge: prev.knowledge || q.knowledge,
      imagePending: Boolean(prev.imagePending || q.imagePending),
      figureConflict: Boolean(prev.figureConflict || q.figureConflict),
      figureConflictDetails: [...(prev.figureConflictDetails ?? []), ...(q.figureConflictDetails ?? [])],
      sourceText: longer(prev.sourceText, q.sourceText),
    };
  }
  return out;
}


/**
 * 按题号索引矢量图：题干区的图优先。
 * Word 解析版常把同一道题的图画两遍——题干一遍、解析一遍，图注题号相同；
 * 解析图可能多补辅助点（2023 山东春考第27题的 G），串进题干就是错的。
 * 答案区图只在题干区完全没图时兜底，避免明明有干净的题干图还用解析图。
 */
export function figuresByNumber(figures = []) {
  const question = new Map();
  const answer = new Map();
  const put = (map, no, url) => {
    if (!no || !url) return;
    if (!map.has(no)) map.set(no, []);
    if (!map.get(no).includes(url)) map.get(no).push(url);
  };
  for (const f of Array.isArray(figures) ? figures : []) {
    const no = String(f?.no ?? '').replace(/[.．、)）]/g, '').replace(/^0+(?=\d)/, '').trim();
    const url = String(f?.dataUrl ?? '');
    put(f?.section === 'answer' ? answer : question, no, url);
  }
  const out = new Map();
  for (const no of new Set([...question.keys(), ...answer.keys()])) {
    out.set(no, question.get(no)?.length ? question.get(no) : (answer.get(no) ?? []));
  }
  return out;
}


/* ---------------- P1：后台协作切题（规则全量 + AI 定点兜底） ----------------
 * 界面完全无感：预览与真正建草稿共用同一份结果，AI 只在后台低分题上跑一次，
 * 不新增按钮、不弹框、不换模型、不写库。没配云端 AI 就是纯规则。
 */
const assistCache = new Map();
const ASSIST_TTL = 5 * 60 * 1000;
function textKey(s = '') {
  const t = String(s ?? '');
  let h = 2166136261;
  for (let i = 0; i < t.length; i += 1) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${t.length}-${(h >>> 0).toString(36)}`;
}

function reevaluateAfterRescue(result, body) {
  const lines = Array.isArray(result.lines) ? result.lines : [];
  const rawSource = lines.join('\n') || String(body ?? '');
  const sourceOf = (q) => {
    const s = Math.max(0, Number(q.lineStart) || 0);
    const rawEnd = q.lineEnd == null ? NaN : Number(q.lineEnd);
    const e = Math.min(lines.length, (Number.isFinite(rawEnd) ? rawEnd : s) + 1);
    const slice = lines.slice(s, e).join('\n');
    return slice.length >= 12 ? slice : rawSource;
  };
  evaluateQuestions(result.questions, { sourceOf, thresholds: loadCalibration() });
  for (const q of result.questions) {
    q.ownedText = [q.stem, ...(Array.isArray(q.options) ? q.options : []), q.answer, q.solution]
      .filter((x) => x != null && String(x).trim()).join('\n');
  }
  return result;
}

/**
 * @param {string} body 去掉卷末答案区后的正文（splitAnswerKey().body）
 */
export async function splitPaperAssisted(body, opts = {}) {
  const subject = opts.subject ?? 'auto';
  const key = `${subject}|${textKey(body)}|${opts.threshold ?? ''}|${opts.expected ?? ''}`;
  const hit = assistCache.get(key);
  if (hit && Date.now() - hit.at < ASSIST_TTL) return hit.promise;
  const promise = (async () => {
    const result = splitPaper(body, opts);
    const lines = Array.isArray(result.lines) ? result.lines : [];
    const rawSource = lines.join('\n') || String(body ?? '');
    const sourceOf = (q) => {
      const s = Math.max(0, Number(q.lineStart) || 0);
      const rawEnd = q.lineEnd == null ? NaN : Number(q.lineEnd);
      const e = Math.min(lines.length, (Number.isFinite(rawEnd) ? rawEnd : s) + 1);
      const slice = lines.slice(s, e).join('\n');
      return slice.length >= 12 ? slice : rawSource;
    };
    const assisted = await rescueSplitResult(body, result, {
      sourceOf, expected: opts.expected, threshold: opts.threshold,
    });
    return reevaluateAfterRescue(assisted, body);
  })();
  assistCache.set(key, { at: Date.now(), promise });
  if (assistCache.size > 5) assistCache.delete(assistCache.keys().next().value);
  try { return await promise; }
  catch { assistCache.delete(key); return splitPaper(body, opts); }
}

/* ---------------- 语文材料组落库 ---------------- */

/**
 * 语文管线专用：把切题器产出的材料组（G# 临时 id）落成 material 记录，
 * 再把题目上的临时 id 换成真实 id（materialRole/blankNo 切题器已标好）。
 * 与 proof.groupAsMaterial（手动"1 拖 N"）共用同一张 material 表、同一套字段，
 * 校对页/题库页/黑板全部无需感知"这是语文导入建的材料"。
 */
export async function attachMaterialGroups(questions, groups, { tables = [], images = [] } = {}) {
  if (!Array.isArray(groups) || !groups.length) return { created: 0, ids: [] };
  const idMap = new Map();
  const createdIds = [];
  let created = 0;
  try {
    for (const g of groups) {
      const tbls = (g.tableIdxs ?? []).map((i) => tables[i]).filter(Boolean)
        .map((tb) => ({ rows: tb.rows, spans: tb.spans ?? [], cellImages: tb.cellImages ?? [], headerRows: tb.headerRows ?? 0 }));
      const imgs = (g.imageIdxs ?? []).map((i) => images[i]?.dataUrl ?? images[i]).filter(Boolean);
      const nos = g.questionNos ?? [];
      const { id } = await data.put('material', {
        kind: (g.tableIdxs ?? []).length ? 'table' : 'text',
        subKind: g.type,            // modern/literary/classical/poem/applied/info/essay-material（标准 C）
        title: g.title || (nos.length > 1 ? `阅读材料（第 ${nos[0]}–${nos[nos.length - 1]} 题）` : '阅读材料'),
        body: g.text || '',
        author: g.author || '',
        source: g.source || '',
        lead: g.lead || '',
        translation: g.translation || '',
        tables: tbls,
        images: imgs,
      });
      createdIds.push(id);
      idMap.set(g.id, id);
      created += 1;
    }
  } catch (error) {
    // 材料组创建中途失败：把本次已创建的材料记录全部清掉，避免留下孤儿材料。
    const rollbackErrors = [];
    for (const id of createdIds.reverse()) {
      try { await data.hardDelete('material', id); }
      catch (rollbackError) { rollbackErrors.push({ id, message: rollbackError?.message ?? String(rollbackError) }); }
    }
    if (rollbackErrors.length) {
      const wrapped = new Error(`材料组创建失败，且 ${rollbackErrors.length} 条材料记录回滚失败；请检查材料记录`);
      wrapped.code = 'E_MATERIAL_GROUP_ROLLBACK';
      wrapped.cause = error;
      wrapped.rollbackErrors = rollbackErrors;
      wrapped.createdIds = createdIds;
      throw wrapped;
    }
    throw error;
  }
  for (const q of questions ?? []) {
    if (q.materialId && idMap.has(q.materialId)) q.materialId = idMap.get(q.materialId);
  }
  return { created, ids: createdIds };
}

/** 导入失败时清理本次刚存、且没有任何草稿/题目引用的原件；仍被引用则保留。 */
async function cleanupUnreferencedSourceDoc(sourceDocId) {
  if (!sourceDocId) return { removed: false };
  try {
    await data.hardDelete('sourceDoc', sourceDocId);
    return { removed: true };
  } catch (error) {
    if (['E_REFERENCED', 'E_REFERENCED_HIDDEN', 'E_NOT_FOUND', 'E_FORBIDDEN'].includes(error?.code)) {
      return { removed: false, kept: true, code: error.code };
    }
    return { removed: false, error: error?.message ?? String(error) };
  }
}

/* ---------------- 生成草稿 ---------------- */

/** 同一份卷导两遍时，队列会翻倍。addDrafts 跳过重复但会刷新图，这里把话说明白 */
function dupWarning(skipped, refreshed = 0) {
  const tail = refreshed
    ? `；其中 ${refreshed} 条已用这次解析出的图刷新（不用删旧草稿）`
    : '；旧的先确认或删掉，新的才会补进来';
  return `这批有 ${skipped} 题和待校对队列里的旧题一模一样（像是同一份卷导了两遍），没有重复堆积${tail}`;
}

/** 当前待校对总数：导入面板要能说清「这批 30 题，队列里另有 25 条旧的」 */
async function pendingCount() {
  const rows = await data.list('draft', { where: { status: 'pending' }, limit: 5000 })
    .then((r) => r.rows ?? []).catch(() => []);
  return rows.length;
}

/**
 * 切完 → 塞进校对队列（不直接入库）。
 * 这是"AI 拆题"未来的入口：换掉 splitByStructure 即可，上层不用动。
 */
/** P0：科目不猜准就明说，别让整卷带错标签进校对队列（粘贴/Word/PDF 共用） */
function subjectWarnings(text, questions) {
  const out = [];
  const hits = detectSubjectHits(text);
  if (hits.length >= 2) {
    out.push(`这份材料里同时出现 ${hits.map((x) => subjectName(x)).join('、')} 等学科关键词（也可能只是正文用词）；整篇只按一种学科切题，请到「校对」逐题确认`);
  }
  const pending = (questions ?? []).filter((q) => q.subject === UNCLASSIFIED_SUBJECT).length;
  if (pending) out.push(`有 ${pending} 题没能确定学科，已标为「未分类」并保留原判定值，请到「校对」指定`);
  return out;
}

export async function createDrafts(rawText, { source = '粘贴导入', mode = 'rule', images = [], tables = [], figures = [], pageStarts = [], subject = 'auto', splitResult = null, sourceDocId = '', batchId = null } = {}) {
  const s = await auth.session();
  if (!s) throw new Error('请先登录');

  // 字面 HTML 表格（网页粘贴 / OCR 文本里常带 <table>...</table> 源码）→ 结构化表格 + [[TBL:n]]。
  // 必须在切题之前做，否则整串尖括号会泄进题干（2021 山东春考数学第 10 题）。
  // 幂等：没有字面表格就不动文本、不追加表。
  const literal = extractLiteralTables(rawText, tables);
  if (literal.count) {
    tables = [...tables, ...literal.tables];
    rawText = literal.text;
  }

  // 来源页码：pageStarts 是「全文（含答案区）」的页首行号，而切题的 lineStart
  // 基于「摘掉答案区、过滤空行」后的正文，两者基准不同——旧实现直接拿 lineStart
  // 去查 pageStarts，整卷页码会全挤到 1/2 页。这里把页首行号转成 [[PAGE:n]] 标记
  // 注入原文，让页码随题走；splitPaper 已识别该标记并写入 q.page。
  // 从后往前插入，避免前面的插入改变后面页的行号。
  if (Array.isArray(pageStarts) && pageStarts.length) {
    const markLines = String(rawText ?? '').split('\n');
    for (let i = pageStarts.length - 1; i >= 0; i -= 1) {
      const at = Number(pageStarts[i]);
      if (Number.isInteger(at) && at >= 0 && at <= markLines.length) {
        markLines.splice(at, 0, `[[PAGE:${i + 1}]]`);
      }
    }
    rawText = markLines.join('\n');
  }

  // 和导文件一样：先把"参考答案/解析"那一段摘出去，否则答案会被当成题目
  const { body, answers } = splitAnswerKey(rawText);
  // P0/P1：切题出口统一走"规则全量 + 独立评估 + 低分 AI 兜底"。
  // 预览页传进 splitResult 复用同一次结果，避免同一份卷子联网跑两遍。
  const split = splitResult ?? await splitPaperAssisted(body, {
    subject,
    dedupeByNo: !shouldKeepDuplicateNos(body),
    expected: preflightCheck(body).estimate,
  });
  const { title, questions, lines, materialGroups } = split;
  if (!questions.length) throw new Error('没切出题目。检查一下题号（1. 2. 3.）在不在行首');
  const sourceOf = (q) => {
    if (!Array.isArray(lines)) return '';
    const start = Math.max(0, q.lineStart ?? 0);
    // lineEnd 是闭区间行号，slice 上界要 +1，否则原文对照漏掉最后一行
    const end = Math.min(lines.length, (q.lineEnd ?? start) + 1);
    return lines.slice(start, end).join('\n').slice(0, 3000);
  };
  // 同题号合并要在 attachUrlImages 之前：被切散的副本里可能带着选项图和 [[IMG:n]]，
  // 先合并再挂图，图才不会跟着被丢掉（2022 第18题就是这种情况）。
  let uniqueQuestions = attachTables(attachUrlImages(mergeDuplicateDrafts(questions, split.paperBoundaries ?? []).map((q0) => {
    const rawSource = sourceOf(q0);
    // 题末那一行孤立的 [[PAGE:n]] 是「下一页/答案区」的标记，不属于本题。
    // 不剥掉的话末题（如 2022 第30题）会把紧邻的答案页号 9 当成自己的来源页。
    const coreSource = rawSource.replace(/(?:\n\s*\[\[PAGE:\d+\]\])+$/g, '');
    const pageMatch = /\[\[PAGE:(\d+)\]\]/.exec(coreSource);
    // splitPaper 按「题号前最近标记」给出的 q0.page 最准；rawSource 里的标记兜底。
    let page = q0.page ?? (pageMatch ? Number(pageMatch[1]) : null);
    // 跨页：一题的内容可能从第 7 页排到第 8 页，pageEnd 记结束页，
    // 「看原页」才能一次给足两页，不然老师看到半道题会以为漏了。
    const pageAt = (at) => {
      if (!pageStarts.length) return null;
      let p = 1;
      for (let i = 0; i < pageStarts.length; i += 1) if (Math.max(0, at) >= pageStarts[i]) p = i + 1;
      return p;
    };
    if (page == null && pageStarts.length) {
      const at = Math.max(0, q0.lineStart ?? 0);
      for (let i = 0; i < pageStarts.length; i += 1) {
        if (at >= pageStarts[i]) page = i + 1;
      }
    }
    // 结束页：优先看这题的原行里最后出现的 [[PAGE:n]]，没有就按 lineEnd 折算
    const marks = [...coreSource.matchAll(/\[\[PAGE:(\d+)\]\]/g)].map((m) => Number(m[1])).filter((n) => n > 0);
    let pageEnd = marks.length ? Math.max(...marks, page ?? 0) : (page ?? pageAt(q0.lineEnd ?? q0.lineStart ?? 0));
    if (page != null && pageEnd != null && pageEnd > page) {
      // 最多记 3 页：再长就不是「跨页」，是切题把好几页揉进了一道题
      pageEnd = Math.min(pageEnd, page + 2);
    } else {
      pageEnd = page;
    }
    const sourceText = rawSource.replace(/\[\[PAGE:\d+\]\]\n?/g, '').trim();
    const stripPage = (s) => String(s ?? '').replace(/\[\[PAGE:\d+\]\]\s*/g, '');
    return {
      ...q0,
      stem: stripPage(q0.stem),
      options: (q0.options ?? []).map(stripPage),
      sourceText,
      page,
      pageEnd,
    };
  }), images), tables);

  // 没写「（第N题图）」的矢量图：parser 按正文位置留了 [[FIG:n]]，
  // 切完题后归到那一道题。题注图仍走下面的 figuresByNumber，两条路互不重复。
  const positionalFigures = uniqueQuestions.reduce((n, q) => n
    + figureIndexes(q?.stem).length
    + (q?.options ?? []).reduce((m, o) => m + figureIndexes(o).length, 0), 0);
  uniqueQuestions = attachFigureMarkers(uniqueQuestions, images);

  // 矢量几何图按图注题号挂到对应题；同题号有题干图和解析图时只用题干图
  const figuresByNo = figuresByNumber(figures);
  let figureConflicts = 0;
  const unassignedFigures = figures.filter((f) => f?.unassigned);
  const conflictNos = new Set(unassignedFigures.flatMap((f) => f.candidateNos ?? []).map(String));
  for (const q of uniqueQuestions) {
    const no = String(q?.no ?? '');
    const details = unassignedFigures.filter((f) => (f.candidateNos ?? []).map(String).includes(no))
      .map((f) => ({ page: f.page ?? null, bbox: Array.isArray(f.bbox) ? f.bbox.slice(0, 4) : null, reason: f.reason || 'ambiguous-layout-owner', candidateNos: [...(f.candidateNos ?? [])] }));
    if (details.length) { q.figureConflict = true; q.figureConflictDetails = details; }
  }
  if (figuresByNo.size) {
    for (const q of uniqueQuestions) {
      const add = figuresByNo.get(String(q?.no ?? '').trim());
      if (add?.length) {
        // 同一题既有题注图、又有按位置挂的图：两路都留，但要留痕让老师核对归属。
        if ((q.stemImages ?? []).length) { figureConflicts += 1; q.figureConflict = true; }
        q.images = [...new Set([...(q.images ?? []), ...add])];
        // 校对页只认 stemImages：只塞 images 会被当成孤儿图，老师还是「看不到图」。
        q.stemImages = [...new Set([...(q.stemImages ?? []), ...add])];
      }
    }
  }

  // 章节表可能还没建；没有也不影响导入。
  // P0：只取本卷学科的章节，别把数学章节挂到英语/语文题上（chapter 行带 subject）。
  const draftSubject = questions[0]?.subject || 'math';
  const chapters = await import('../bank/chapter.js')
    .then((m) => m.list({ subject: draftSubject }))
    .catch(() => []);
  const paperMeta = inferAll(`${title}\n${String(body).slice(0, 3000)}`, chapters);

  // 语文管线：材料组落库（G# → 真实 materialId），与手动"1 拖 N"共用 material 表。
  // 材料组中途失败会自行回滚并抛错，不能再 catch 成「created: 0」继续导入。
  const matAttach = materialGroups?.length
    ? await attachMaterialGroups(uniqueQuestions, materialGroups, { images, tables })
    : { created: 0, ids: [] };

  let answered = 0;
  // 整卷提示：有卷名（或来源文件名）且 ≥2 题才算整卷；单题、无卷名一律不进归档
  const paperHint = paperHintOf({ title, source, count: uniqueQuestions.length });
  // 先按最终形态建好草稿，再做「渲染回读」——回读必须看真正要显示的那段文本，
  // 不能看半成品（autoWrapMath / normalizeQuestion 之后有些公式才成形）。
  const built = uniqueQuestions.map((q0) => {
    const key = q0.no ? answers[q0.no] : null;
    if (key?.answer) answered++;
    return buildDraft(q0, {
      source,
      title,
      paperMeta,
      chapters,
      answerKey: key,
      paper: paperHint,
      extra: { difficulty: rateToLevel(key?.rate), ...(sourceDocId ? { sourceDocId } : {}), ...(batchId ? { batchId } : {}) },
    });
  });
  const mathCheck = verifyQuestions(built, { render: browserKatexRenderer() });
  if (mathCheck.checked) {
    mathCheck.perQuestion.forEach((n, i) => { if (n > 0 && built[i]) built[i].mathFailed = n; });
  }
  // 公式疑点统一出口：四种公式形态里认不出的，最终都落在「〔公式〕占位」或
  // 「KaTeX 渲染失败」两种信号上。收口到同一个 formulaPending 标记，
  // 只报一条提示，不再让老师去四处翻不同的失败文案；原图/占位照旧保留。
  let formulaPending = 0;
  built.forEach((q, i) => {
    if (uniqueQuestions[i]?.figureConflict) q.figureConflict = true;
    const placeholder = /〔公式〕/.test(String(q?.stem ?? '') + (q?.options ?? []).join(' '));
    if (Number(q?.mathFailed) > 0 || placeholder) { q.formulaPending = true; formulaPending += 1; }
  });
  const duplicatesRemoved = Math.max(0, (questions?.length ?? 0) - uniqueQuestions.length);
  const qualityReport = buildQualityReport({
    questions: built,
    sourceText: rawText,
    rawQuestions: questions,
    images,
    duplicatesRemoved,
    math: mathCheck,
    coverage: uncoveredText(lines, uniqueQuestions),
    sourceLines: lines,
  });
  let added;
  try {
    added = await proof.addDrafts(built);
  } catch (error) {
    // 草稿写入失败时，本次刚创建的材料组也一起回滚，避免留下无草稿引用的孤儿材料。
    const rollbackErrors = [];
    for (const materialId of matAttach.ids ?? []) {
      try { await data.hardDelete('material', materialId); }
      catch (rollbackError) {
        if (!['E_REFERENCED', 'E_REFERENCED_HIDDEN', 'E_NOT_FOUND', 'E_FORBIDDEN'].includes(rollbackError?.code)) {
          rollbackErrors.push({ id: materialId, message: rollbackError?.message ?? String(rollbackError) });
        }
      }
    }
    const sourceCleanup = await cleanupUnreferencedSourceDoc(sourceDocId);
    if (sourceCleanup.error) rollbackErrors.push({ id: sourceDocId, message: sourceCleanup.error });
    if (rollbackErrors.length) {
      const wrapped = new Error(`草稿创建失败，且 ${rollbackErrors.length} 项回滚未完成；请检查材料记录、原件与草稿`);
      wrapped.code = 'E_IMPORT_ROLLBACK';
      wrapped.cause = error;
      wrapped.rollbackErrors = rollbackErrors;
      throw wrapped;
    }
    throw error;
  }

  // 跨页题：上一页末尾没写完、下一页接着写 → 合成一道。
  // 放在导入这里做，是因为「半道题」必须导入时就消失，不能等老师自己发现；
  // 合并带撤销快照，合错了校对页一点就还原。
  // 自动合并遇到数据库/权限/存储故障不能伪装成普通跳过：保留题目 ID、失败阶段和原因。
  let crossPage = { merged: [], suggestions: 0, skipped: 0, failed: [], summary: '' };
  try {
    crossPage = await proof.autoMergeCrossPage();
  } catch (error) {
    crossPage = {
      merged: [], suggestions: 0, skipped: 0,
      failed: [{ aId: '', bId: '', aNo: '', bNo: '', stage: error?.stage || 'auto-merge', code: error?.code || '', reason: error?.message ?? String(error) }],
      summary: `跨页自动合并失败：${error?.message ?? error}（原题均已保留，请到校对页手动核对）`,
    };
  }

  // 体检报告（文字导入也用同一套）
  const warnings = [];
  if (Array.isArray(split.paperBoundaries) && split.paperBoundaries.length) {
    warnings.push(`检测到 ${split.paperBoundaries.length} 处疑似多套试卷分界；当前导入会保留全部题目在同一批次，请先分卷核对，不要直接整批入库`);
  }
  if (positionalFigures) warnings.push(`有 ${positionalFigures} 张图没写题注，已按正文位置挂到所在题，请在校对时核对`);
  if (unassignedFigures.length) warnings.push(`有 ${unassignedFigures.length} 张图片无法唯一归属，未挂到任何题目；候选题 ${[...conflictNos].join('、') || '未识别'} 已标记人工确认，请通过原页证据核对`);
  if (figureConflicts) warnings.push(`有 ${figureConflicts} 题同时有题注图和按位置挂的图，两路都保留了，请核对归属`);
  if (formulaPending) warnings.push(`有 ${formulaPending} 题公式没认出（留了占位或渲染失败），原图已保留，请在校对时核对`);
  if (added.skipped) warnings.push(dupWarning(added.skipped, added.refreshed));
  else if (added.refreshed) warnings.push(`同题号的旧草稿有 ${added.refreshed} 条已用这次解析出的图刷新`);
  if (crossPage.summary) warnings.push(crossPage.summary);
  if (Array.isArray(crossPage.failed) && crossPage.failed.length) {
    const detail = crossPage.failed.slice(0, 5)
      .map((x) => `${x.aId || '?'}↔${x.bId || '?'}（${x.stage}: ${x.reason}）`).join('；');
    warnings.push(`跨页自动合并有 ${crossPage.failed.length} 处未完成，原题保留未丢失：${detail}${crossPage.failed.length > 5 ? ' 等' : ''}`);
  }
  if (matAttach.created) warnings.push(`已建 ${matAttach.created} 个阅读材料组，同组题目在校对页共享材料`);
  {
    const placeholders = uniqueQuestions.filter((q) => (q.options ?? []).some((o) => /原卷公式\/图形/.test(o))).length;
    if (placeholders) warnings.push(`有 ${placeholders} 题选项是占位（原卷公式/图形），需要回原卷补`);
  }
  {
    const nos = questions.map((q) => Number(q.no)).filter((n) => Number.isFinite(n) && n > 0);
    if (nos.length) {
      const max = Math.max(...nos);
      const missing = [];
      for (let i = 1; i <= max; i++) if (!nos.includes(i)) missing.push(i);
      if (missing.length) warnings.push(`缺题号 ${missing.join('、')}`);
      const disorder = [];
      for (let i = 1; i < nos.length; i++) if (nos[i] < nos[i - 1]) disorder.push(nos[i]);
      if (disorder.length) warnings.push(`题号顺序乱了（${disorder.slice(0, 6).join('、')}）`);
    }
    if (!questions.some((q) => q.answer)) warnings.push('没读到参考答案，需要手动补');
  }

  // 逐题可信度：队列按原卷题号走，这里只通报「有几道要重点核对」。
  {
    const low = uniqueQuestions.filter((q) => (q.confidence ?? 100) < 70).length;
    if (low) warnings.push(`有 ${low} 道可信度偏低，校对时重点核对`);
  }

  // P0：科目不猜准就明说，别让整卷带错标签进校对队列
  warnings.push(...subjectWarnings(rawText, uniqueQuestions));

  // A5：把切题体检结果带出去，质量分与导入结果页都要用
  const splitStats = collectSplitStats(uniqueQuestions, rawText);
  // 第 0 批：渲染回读失败 / 图没挂上 也进体检报告（六指标卡里同样能看到）
  warnings.push(...reportWarnings(qualityReport));
  // P2 反馈闭环：导入完成后后台回流一次阈值（节流在 feedback 模块里，异常吞掉）。
  import('../proof/feedback.js').then((m) => m.maybeRecalibrate?.()).catch(() => {});
  return {
    title, parsed: uniqueQuestions.length, created: added.created, skipped: added.skipped, refreshed: added.refreshed ?? 0,
    pending: await pendingCount(), answers: answered, mode, warnings, splitStats,
    qualityReport,
    crossPage,
    mathCheck: { checked: mathCheck.checked, total: mathCheck.total, ok: mathCheck.ok, rate: mathCheck.rate },
    mathNote: readbackLine(mathCheck),
  };
}

export function describe() {
  return { id, label, batch, implemented: true };
}

/* ---------------- 原文档存档 ---------------- */

function toBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

/**
 * 把导入的文件本身存一份，作为「原文凭证」。
 * - kind：docx / pdf / image / md / other，校对页据此决定「看原页」能不能用（Word 没页面图）；
 * - maxBytes：默认 0 表示不设固定体积上限（PDF 原件按原样保存，避免「说有上限实际没限制」的误述）；
 * - 保存失败必须抛出明确错误，不能静默返回空字符串让后续草稿失去原件关联。
 */
async function sha256Bytes(bytes) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return ''; }
}

export async function saveSourceDoc(fileName, bytes, { kind = 'docx', maxBytes = 0 } = {}) {
  if (!(bytes instanceof Uint8Array)) {
    const error = new Error('原始文件内容无效，未能建立原件凭证');
    error.code = 'E_SOURCE_INVALID';
    throw error;
  }
  if (maxBytes && bytes.length > maxBytes) {
    const error = new Error(`原始文件大小 ${bytes.length} 字节，超过保存上限 ${maxBytes} 字节；请压缩或分卷后再导入`);
    error.code = 'E_SOURCE_TOO_LARGE';
    throw error;
  }
  try {
    const dataUrl = `data:application/octet-stream;base64,${toBase64(bytes)}`;
    const sha256 = await sha256Bytes(bytes);
    const res = await data.put('sourceDoc', {
      name: fileName || '原文档',
      kind,
      dataUrl,
      sha256,
      size: bytes.length,
      importedAt: Date.now(),
    });
    if (!res?.id) throw new Error('数据层未返回原件记录编号');
    return res.id;
  } catch (error) {
    const wrapped = new Error(`原始文件保存失败，未能建立原件凭证：${error?.message ?? error}`);
    wrapped.code = 'E_SOURCE_SAVE_FAILED';
    wrapped.cause = error;
    throw wrapped;
  }
}

/** 图片导入的原文凭证：图本身就是「原页」，直接存下来，校对时能一眼回到原样；失败必须明确抛出。 */
export async function saveSourceImage(dataUrl, name = '原图', { maxBytes = 8 * 1024 * 1024 } = {}) {
  const src = String(dataUrl ?? '');
  if (!/^data:image\//.test(src)) {
    const error = new Error('原始图片格式无效，未能建立原件凭证');
    error.code = 'E_SOURCE_INVALID';
    throw error;
  }
  const size = Math.round(src.length * 0.75);
  if (maxBytes && size > maxBytes) {
    const error = new Error(`原始图片约 ${size} 字节，超过保存上限 ${maxBytes} 字节；请压缩后再试`);
    error.code = 'E_SOURCE_TOO_LARGE';
    throw error;
  }
  try {
    const res = await data.put('sourceDoc', {
      name, kind: 'image', dataUrl: src, size, importedAt: Date.now(),
    });
    if (!res?.id) throw new Error('数据层未返回原件记录编号');
    return res.id;
  } catch (error) {
    const wrapped = new Error(`原始图片保存失败，未能建立原件凭证：${error?.message ?? error}`);
    wrapped.code = 'E_SOURCE_SAVE_FAILED';
    wrapped.cause = error;
    throw wrapped;
  }
}

/* ---------------- 文件导入（docx） ---------------- */

/**
 * 直接导 Word：解析 → 切题 → 草稿，图片跟着走。
 * 图片暂时以 dataURL 存在草稿里（后面接对象存储再换成 key）。
 */
/**
 * 只解析、不建草稿：给"整卷转题卡"这类工具用。
 * @returns {{ text:string, title:string, images:string[] }}
 */
export async function importDocxPreview(bytes) {
  const { parseDocx } = await import('../parser/index.js');
  const parsed = await parseDocx(bytes);
  const sp = splitPaper(parsed.text, { dedupeByNo: !shouldKeepDuplicateNos(parsed.text) });
  return {
    text: parsed.text,
    title: sp.title || '',
    images: (parsed.images ?? []).filter((x) => x.kind !== 'formula' && x.kind !== 'figure').map((x) => x.dataUrl)
      .concat((parsed.figures ?? []).map((f) => f.dataUrl)),
  };
}

export async function importDocx(bytes, { source = 'Word 导入', fileName = '', batchId = null, subject = 'auto' } = {}) {
  const batch = batchId ?? ('b_' + Date.now());
  const sourceDocId = await saveSourceDoc(fileName || source, bytes, { kind: 'docx' });
  const { openSource } = await import('./source.js');
  const parsedDoc = (await openSource(fileName || 'import.docx', bytes)).doc;
  const { images, tables = [], figures = [] } = parsedDoc;
  const formulaCount = parsedDoc.formulaCount ?? 0;
  // 矢量几何图按图注题号索引；同题号有题干图和解析图时只用题干图
  const figuresByNo = figuresByNumber(figures);

  // 先把"参考答案"之后的段落摘出去，再去切题——否则答案会变成题目
  const { body, answers } = splitAnswerKey(parsedDoc.text);
  const answerCount = Object.keys(answers).length;
  // 单独的答案文档（含「参考答案与知识点总结」，也含没有标题、整篇就是答案表的）：
  // 不生成草稿。保留答案映射交给界面选目标试卷后再写，不能跨试卷只按题号自动回填。
  const asAnswerKey = async (answerTitle) => {
    return {
      kind: 'answer-key',
      title: answerTitle ?? '',
      parsed: 0,
      created: 0,
      answers: answerCount,
      answerKey: answers,
      warnings: ['答案尚未写入；先选择对应试卷，再确认题号匹配结果。'],
    };
  };
  if (!body.trim()) {
    // 整篇都是答案表（「（卷 A）」开头的答案页）时分不出正文，先认答案再报错
    if (answerCount >= 3) return asAnswerKey(String(parsedDoc.text.split('\n')[0] ?? '').trim().slice(0, 40));
    throw new Error('这个 Word 里没读到文字（可能整页都是图片）');
  }

  const split = await splitPaperAssisted(body, {
    subject,
    dedupeByNo: !shouldKeepDuplicateNos(body),
    expected: preflightCheck(body).estimate,
  });
  const { title, questions, lines, materialGroups } = split;
  const realQuestions = questions.filter((q) => String(q.no ?? '').trim());
  if (!realQuestions.length && answerCount >= 3) return asAnswerKey(title);
  if (!questions.length) throw new Error('没切出题目：检查题号是不是在行首');
  if (globalThis.__DBG_TB) {
      }

  // 每道题带上"它在原文里的那几行"——校对时拿来当对照标准
  const sourceLinesOf = (q) => {
    if (!Array.isArray(lines)) return '';
    const start = Math.max(0, q.lineStart ?? 0);
    const rawEnd = q.lineEnd == null ? NaN : Number(q.lineEnd);
    const end = Math.min(lines.length, Number.isFinite(rawEnd) ? rawEnd + 1 : start + 1);
    return lines.slice(start, end).join('\n').slice(0, 3000);
  };

  // 有的卷子把答案放在表格里（题号/答案 两行）。这种表要用来补答案，不能当题目内容。
  const tableAnswers = {};
  for (const tb of tables) {
    const rows = tb.rows || [];
    // 标准「题号 / 答案」两行表
    for (let i = 0; i < rows.length - 1; i++) {
      const head = rows[i];
      const body = rows[i + 1];
      if (!/题号/.test(head.join('')) || !/答案/.test(body.join(''))) continue;
      for (let c = 0; c < head.length; c++) {
        const no = String(head[c] ?? '').trim();
        const ans = String(body[c] ?? '').trim();
        if (/^\d+$/.test(no) && ans) tableAnswers[no] = ans;
      }
    }
    // 无表头的 1..10 / A..D 交替行
    for (let i = 0; i < rows.length - 1; i++) {
      const nos = rows[i].map((x) => String(x ?? '').trim());
      const ans = rows[i + 1].map((x) => String(x ?? '').trim());
      if (nos.length < 5 || nos.length !== ans.length) continue;
      if (!nos.every((x) => /^\d{1,3}$/.test(x)) || !ans.every((x) => /^[A-H]$/.test(x))) continue;
      nos.forEach((no, j) => { tableAnswers[no] = ans[j]; });
    }
  }
  let answered = 0;

  // 公式图不再自动 OCR：统一保留原图，老师需要时手动处理。
  const formulaOcrMap = new Map();   // 图片下标 -> latex（空：全部保留原图）

  // 给每道题分配「〔公式〕」对应的 formula 图片下标（文档顺序配对）。
  // 解析器保证：每登记一个 formula 图片就 push 一个〔公式〕，二者在文档里 1:1 同序。
  const formulaImgOrder = images.map((x, i) => (x?.kind === 'formula' ? i : -1)).filter((i) => i >= 0);
  // 准确率优先：公式图自动识别成 LaTeX；失败才保留原图（formulaImages 回退）。
  // 只处理公式图，不碰普通题图；最多 20 张，避免一份卷子把模型额度打空。
  let formulaAutoCount = 0;
  let formulaAutoFailed = 0;
  {
    const ai = await import('../ai/index.js').catch(() => null);
    if (ai?.formulaImage) {
      for (const i of formulaImgOrder.slice(0, 20)) {
        const img = images[i];
        if (!img?.dataUrl || img.mime === 'image/svg+xml') continue;
        try {
          const r = await ai.formulaImage(img.dataUrl);
          if (r?.latex) { formulaOcrMap.set(i, r.latex); formulaAutoCount += 1; }
          else formulaAutoFailed += 1;
        } catch { formulaAutoFailed += 1; }
      }
    }
  }
  const perQFormulaImg = [];
  {
    let mi = 0;
    for (const q of questions) {
      const cnt = (String(q.stem ?? '').match(/〔公式〕/g) || []).length;
      perQFormulaImg.push(formulaImgOrder.slice(mi, mi + cnt));
      mi += cnt;
    }
  }

  // 记下每道题按题注挂到的图，等无题注图按位置挂完，用来认「同一题两路图」的冲突。
  const captionImgsByNo = new Map();
  let withImages = await Promise.all(questions.map((q, qi) => {
    // 图片可能出现在题干里，也可能出现在选项里（"A．[[IMG:1]]"）。
    const idxs = [...new Set(imageIndexes(q))];
    const applyOcr = (s) => replaceImageMarkersWithLatex(s, formulaOcrMap);
    // 题干：先换 [[IMG:n]]（含 formula 类），再用 replaceFormulaMarkers 处理〔公式〕占位——
    // OCR 成功则换成 $latex$、失败则保留原图（formulaImages 回退）。
    const { stem: stemRaw, formulaImages } = replaceFormulaMarkers(
      applyOcr(String(q.stem ?? '')),
      perQFormulaImg[qi] || [],
      formulaOcrMap,
      images,
    );
    const optionsRaw = (q.options ?? []).map(applyOcr);

    // 表格：不留在题干文字里，收进 q.tables（答案表直接用掉，不展示）
    const tblMarks = [...String(q.stem).matchAll(/\[\[TBL:(\d+)\]\]/g)].map((m) => Number(m[1]));
    const qTables = [];
    for (const ti of tblMarks) {
      const tb = tables[ti];
      if (!tb || tb.mergedInto != null) continue;   // 跨页续表已并进主表，别挂空壳
      const flat = tb.rows.map((r) => r.join('|')).join('\n');
      if (/答案/.test(flat)) continue;          // 答案表：答案已取走，不展示
      qTables.push({ rows: tb.rows, spans: tb.spans ?? [], cellImages: tb.cellImages ?? [], headerRows: tb.headerRows ?? 0 });
    }

    const stripImg = (s) => stripTableMarkers(stripImageMarkers(s));
    const stem = stripImg(stemRaw).replace(/\n{2,}/g, '\n');
    // 选项只有图时，剥掉占位符会剩下 "A．" 这种空壳 → 换成 "A．（见图）"，别把字母也弄丢
    const onlyLetter = (s) => /^[A-H]\s*[.．、:：)）]?\s*$/.test(s);
    const options = optionsRaw.map((o) => {
      const text = stripImg(o);
      if (text && !onlyLetter(text)) return text;
      const letter = (text.match(/^([A-H])/) ?? [])[1];
      return letter ? `${letter}．（见图）` : '（见图）';
    });
    const marksOf = (s) => [...new Set([...String(s ?? '').matchAll(/\[\[IMG:(\d+)\]\]/g)].map((m) => Number(m[1])))];
    const srcOf = (i) => (images[i]?.kind === 'formula' || images[i]?.mime === 'image/svg+xml' ? null : images[i]?.dataUrl);
    const figsForQ = figuresByNo.get(String(q.no ?? '').trim()) ?? [];
    if (figsForQ.length) captionImgsByNo.set(String(q.no ?? '').trim(), new Set(figsForQ));
    const stemImages = [...marksOf(q.stem).map(srcOf).filter(Boolean), ...figsForQ];
    const sourceLines = sourceLinesOf(q);
    const pageMarks = [...sourceLines.matchAll(/\[\[PAGE:(\d+)\]\]/g)].map((m) => Number(m[1])).filter((n) => n > 0);
    const pageEnd = pageMarks.length ? Math.max(...pageMarks) : (q.page ?? null);
    const optionImages = (q.options ?? []).map((o) => marksOf(o).map(srcOf).filter(Boolean));

    const key = q.no ? answers[q.no] : null;
    if (key?.answer) answered++;
    const answer = q.answer || key?.answer || tableAnswers[String(q.no ?? '')] || guessAnswerFromSolution(q.solution || key?.solution || key?.analysis || '');
    // 答案驱动的多选纠正：choice 但答案为 2+ 字母（AB/ACD）即升级 multi——最强信号，
    // 覆盖题干/分组都不写"多选"的卷子。
    const type = upgradeTypeByAnswer(q.type, answer);

    // 解析（答案区）以前是唯一没做占位符清洗的字段：题干/选项都走了 applyOcr+stripImg，
    // solution 却直接原样带过来，于是校对页出现「根据双曲线[[IMG:3]]渐近线」这类漏码。
    // 这里和题干/选项走同一套：能 OCR 成公式就换 $latex$，剩下的占位符剥掉。
    const solutionRaw = q.solution || key?.solution || key?.analysis || '';
    const solution = stripImg(applyOcr(solutionRaw));

    return {
      ...q,
      type,
      stem,
      options,
      tables: qTables,
      images: [...idxs.filter((i) => !formulaOcrMap.has(i) && images[i]?.kind !== 'formula' && images[i]?.mime !== 'image/svg+xml').map((i) => images[i]?.dataUrl).filter(Boolean), ...figsForQ],
      stemImages,
      optionImages,
      formulaImages,
      answer,
      solution,
      difficulty: rateToLevel(key?.rate),
      tags: key?.knowledge ? key.knowledge.split(/[、,，]/).map((x) => x.trim()).filter(Boolean) : [],
      imagePending: idxs.some((i) => {
        const image = images[i];
        if (!image || image.kind === 'formula') return false;
        const url = String(image.dataUrl ?? '');
        return !url || (image.mime === 'image/svg+xml' && !url.includes('name=tiku-figure'));
      }),
      sourceText: sourceLines,
      pageEnd,
    };
  }));

  // 没题注的矢量图：parser 留的 [[FIG:n]] 在这里按切好的题号归位。
  // 必须在 mergeDuplicateDrafts 之前做，图才跟着那道题一起合并/去重。
  const positionalFigures = withImages.reduce((n, q) => n
    + figureIndexes(q?.stem).length
    + (q?.options ?? []).reduce((m, o) => m + figureIndexes(o).length, 0), 0);
  withImages = attachFigureMarkers(withImages, images);

  // 体检报告（和 splitPaper 里一致的判断）
  const warnings = [];
  if (formulaAutoCount) warnings.push(`已自动识别 ${formulaAutoCount} 张公式图，仍需在校对页确认`);
  if (formulaAutoFailed) warnings.push(`有 ${formulaAutoFailed} 张公式图未识别，已保留原图`);
  if (positionalFigures) warnings.push(`有 ${positionalFigures} 张图没写题注，已按正文位置挂到所在题，请在校对时核对`);
  {
    // 同一题既有题注图、又有按位置挂的图：两路都留，只报一条提示让老师核对归属。
    let conflicts = 0;
    for (const q of withImages) {
      const captioned = captionImgsByNo.get(String(q?.no ?? '').trim());
      if (captioned?.size && (q.stemImages ?? []).some((u) => !captioned.has(u))) {
        conflicts += 1;
        q.figureConflict = true;
      }
    }
    if (conflicts) warnings.push(`有 ${conflicts} 题同时有题注图和按位置挂的图，两路都保留了，请核对归属`);
  }
  {
    const wmfFigures = images.filter((x) => x?.kind !== 'formula'
      && x?.mime === 'image/svg+xml'
      && !String(x?.dataUrl ?? '').includes('name=tiku-figure')).length;
    if (wmfFigures) warnings.push(`有 ${wmfFigures} 张 WMF/EMF 老式图浏览器显示不了，请在 Word 里另存为 PNG 后重新导入`);
  }
  // 语文管线：材料组落库（G# → 真实 materialId），与手动"1 拖 N"共用 material 表
  const matAttach = materialGroups?.length
    ? await attachMaterialGroups(withImages, materialGroups, { tables, images })
    : { created: 0, ids: [] };
  if (matAttach.created) warnings.push(`已建 ${matAttach.created} 个阅读材料组，同组题目在校对页共享材料`);
  {
    const nos = questions.map((q) => Number(q.no)).filter((n) => Number.isFinite(n) && n > 0);
    if (nos.length) {
      const max = Math.max(...nos);
      const missing = [];
      for (let i = 1; i <= max; i++) if (!nos.includes(i)) missing.push(i);
      if (missing.length) warnings.push(`缺题号 ${missing.join('、')}`);
      const disorder = [];
      for (let i = 1; i < nos.length; i++) if (nos[i] < nos[i - 1]) disorder.push(nos[i]);
      if (disorder.length) warnings.push(`题号顺序乱了（${disorder.slice(0, 6).join('、')}）`);
    }
    if (!answers || !Object.keys(answers).length) warnings.push('没读到参考答案，需要手动补');
  }
  if (parsedDoc.brokenRelationships?.length) {
    const first = parsedDoc.brokenRelationships[0];
    warnings.unshift(`Word 中有 ${parsedDoc.brokenRelationships.length} 处图片/公式引用断链（${first.rid}，第 ${first.para + 1} 段附近），相关媒体未能读取；请在 Word 原件中核对`);
  }
    // 公式是「画」出来的（2023 山东春考数学这种）：文字层里一个公式都没有，
  // 不改规则能变好——必须请老师另存 PDF 再导。这条放在最前面，别被别的提示淹没。
  if (parsedDoc.formulaSignal?.graphOnly) {
    warnings.unshift(vectorFormulaLine(parsedDoc.formulaSignal));
  }
  // P0：Word 走的是自己的 warnings 组装，也要把科目提示带出来
  warnings.push(...subjectWarnings(parsedDoc.text, withImages));

  const mergedQuestions = mergeDuplicateDrafts(withImages);
  const built = mergedQuestions.map((q0) => {
    // ① 先收拾格式（全角、空格、隐藏字符）② 再把纯文字公式包成 $...$
    // ③ 最后算"可信度"：分低的题在校对页排前面，老师先看可疑的
    // R8：语文/英语都不做数学化包裹（英语学科 supportsLatex:false，且正文常有 $ 美元符号）。
    // 与 buildDraft 的判断保持一致，否则英语题会先在这里被 autoWrapMath 包一次。
    const zh = q0.subject === 'chinese' || q0.subject === 'english';
    const base = normalizeQuestion({
      ...q0,
      ...(zh ? {} : {
        stem: autoWrapMath(q0.stem),
        options: (q0.options ?? []).map((x) => autoWrapMath(x)),
        answer: autoWrapMath(q0.answer ?? ''),
        solution: autoWrapMath(q0.solution ?? ''),
      }),
    });
    const q = base;
    return buildDraft(q, {
      source,
      title,
      // 阶段 1：Word 整卷导入也用卷首文字推断真题三标签（年份/春夏考/地区）
      paperMeta: inferAll(`${title}\n${String(parsedDoc.text ?? '').slice(0, 3000)}`, []),
      chapters: [],
      paper: paperHintOf({ title, source: `${source} · ${fileName || ''}`, count: withImages.length }),
      extra: { sourceDocId, batchId: batch },
    });
  });
  // 第 0 批：渲染回读——识别出来的 LaTeX 到底能不能渲染，算过才算数（见 readback.js）
  const mathCheck = verifyQuestions(built, { render: browserKatexRenderer() });
  if (mathCheck.checked) {
    mathCheck.perQuestion.forEach((n, i) => { if (n > 0 && built[i]) built[i].mathFailed = n; });
  }
  // 公式疑点统一出口（Word 路径）：占位和渲染失败都收口成一条提示。
  {
    let pending = 0;
    built.forEach((q, i) => {
      const hasFormulaIssue = Number(q?.mathFailed) > 0 || (q?.formulaImages ?? []).length > 0
        || /〔公式〕/.test(String(q?.stem ?? '') + (q?.options ?? []).join(' '));
      q.formulaPending = Boolean(hasFormulaIssue);
      q.imagePending = Boolean(q.imagePending || mergedQuestions[i]?.imagePending);
      q.figureConflict = Boolean(q.figureConflict || mergedQuestions[i]?.figureConflict);
      if (hasFormulaIssue) pending += 1;
      const reasons = [];
      if (hasFormulaIssue) reasons.push('公式仍是图片/占位或渲染失败，需对照原卷');
      if (q.imagePending) reasons.push('题目图片无法显示或未完整挂载');
      if (q.figureConflict) reasons.push('题目存在多路图片归属冲突');
      if (reasons.length) {
        q.confidence = Math.min(Number.isFinite(Number(q.confidence)) ? Number(q.confidence) : 100, 59);
        q.confidenceWhy = [...new Set([...(q.confidenceWhy ?? []), ...reasons])];
      }
    });
    if (pending) warnings.push(`有 ${pending} 题公式没认出（留了占位或渲染失败），原图已保留，请在校对时核对`);
  }
  const qualityReport = buildQualityReport({
    questions: built,
    sourceText: parsedDoc.text,
    rawQuestions: questions,
    images,
    duplicatesRemoved: Math.max(0, withImages.length - built.length),
    math: mathCheck,
    // 第 1 批（替代 LibreOffice 渲页面图）：对象对账 + 文字覆盖，抓「根本没读出来」的东西
    objectAudit: parsedDoc.audit ?? null,
    coverage: uncoveredText(lines, questions),
    sourceLines: lines,
  });
  warnings.push(...reportWarnings(qualityReport));
  let added;
  try {
    added = await proof.addDrafts(built);
  } catch (error) {
    const rollbackErrors = [];
    for (const materialId of matAttach.ids ?? []) {
      try { await data.hardDelete('material', materialId); }
      catch (rollbackError) {
        if (!['E_REFERENCED', 'E_REFERENCED_HIDDEN', 'E_NOT_FOUND', 'E_FORBIDDEN'].includes(rollbackError?.code)) {
          rollbackErrors.push({ id: materialId, message: rollbackError?.message ?? String(rollbackError) });
        }
      }
    }
    if (rollbackErrors.length) {
      const wrapped = new Error(`Word 草稿创建失败，且 ${rollbackErrors.length} 条材料记录回滚未完成；请检查材料记录与草稿`);
      wrapped.code = 'E_MATERIAL_GROUP_ROLLBACK';
      wrapped.cause = error;
      wrapped.rollbackErrors = rollbackErrors;
      throw wrapped;
    }
    throw error;
  }
  if (added.skipped) warnings.push(dupWarning(added.skipped, added.refreshed));
  else if (added.refreshed) warnings.push(`同题号的旧草稿有 ${added.refreshed} 条已用这次解析出的图刷新`);

  const docxDoc = makeDocument({
    sourceType: 'docx',
    title,
    text: parsedDoc.text,
    pages: 1,
    images,
    tables,
    formulas: formulaCount,
  });
  const splitStats = collectSplitStats(withImages, parsedDoc.text);
  return {
    title,
    batchId: batch,
    warnings,
    quality: withSplitQuality(docxDoc.quality, splitStats),
    splitStats,
    qualityReport,
    mathCheck: { checked: mathCheck.checked, total: mathCheck.total, ok: mathCheck.ok, rate: mathCheck.rate },
    mathNote: readbackLine(mathCheck),
    parsed: withImages.length,
    created: added.created,
    skipped: added.skipped,
    refreshed: added.refreshed ?? 0,
    pending: await pendingCount(),
    answers: answered,
    formulas: formulaCount,
    formulasDecoded: parsedDoc.formulaDecoded ?? 0,
    formulasFailed: parsedDoc.formulaFailed ?? 0,
    images: images.filter((x) => x.kind !== 'formula').length,
    withImage: withImages.filter((q) => (q.images ?? []).length).length,
  };
}
/* ---------------- 统一入口：按文件类型分派 ---------------- */

/**
 * 导入一个文件。目前支持：
 *   .docx  → 文字 + 公式 + 图片
 *   .doc   → 只有文字（老格式，公式/图片取不出，会提示另存为 docx）
 */
/**
 * Excel / CSV 题库导入：零成本、不需要 AI。
 * 学校已有的电子题库，直接进题库。
 * @param {Uint8Array|string} input 文件字节（xlsx）或文本（csv）
 * @param {{fileName?:string, skipHeader?:number}} opts
 */
export async function importSheet(input, {
  fileName = '题库.xlsx', skipHeader = null, sheetName = '',
  mapping: manualMapping = null, encoding = 'utf-8', delimiter = null,
} = {}) {
  const mod = await import('./xlsx.js');
  const isCsv = /\.(csv|txt|tsv)$/i.test(fileName);
  let rows;
  let sheetNameUsed = '';
  if (isCsv) {
    const text = typeof input === 'string' ? input : mod.decodeBytes(input, encoding);
    rows = mod.parseCsv(text, { delimiter });
  } else {
    const r = await mod.parseXlsx(input, { sheetName });
    rows = r.rows;
    sheetNameUsed = r.sheetName;
  }
  if (!rows.length) throw new Error('这个表格是空的');

  const auto = mod.mapColumns(rows);
  const mapping = manualMapping ?? auto.mapping;
  if (mapping.stem == null) throw new Error('没找到"题干"那一列——请手动指一下，或把列名写成：题号 / 题干 / A / B / C / D / 答案');

  const skip = skipHeader ?? auto.headerRow;
  const questions = mod.rowsToQuestions(rows, mapping, { skipHeader: skip });
  if (!questions.length) throw new Error('没读到题目：检查一下第一行是不是列名，或手动指一下题干列');

  // Excel 里如果有「章节」列：按节名 / 章名 / 完整路径去对上（对不上就留空，不瞎猜）
  let chapterRows = [];
  try { chapterRows = await (await import('../bank/chapter.js')).list(); } catch { /* 没有章节表也不影响导入 */ }
  const chapterByKey = new Map();
  for (const c of chapterRows) {
    if (c.path) chapterByKey.set(c.path, c);
    if (c.section) chapterByKey.set(String(c.section), c);
    if (c.chapter) chapterByKey.set(String(c.chapter), c);
  }
  let chapterMatched = 0;
  let chapterUnmatched = 0;

  const prepared = questions.map((q) => {
    const raw = String(q.chapter ?? '').trim();
    const hit = raw ? chapterByKey.get(raw) : null;
    if (hit) chapterMatched++;
    else if (raw) chapterUnmatched++;
    return normalizeQuestion({
      ...q,
      stem: autoWrapMath(q.stem),
      options: (q.options ?? []).map((x) => autoWrapMath(x)),
      answer: autoWrapMath(q.answer ?? ''),
      solution: autoWrapMath(q.solution ?? ''),
      chapterId: hit?.id ?? '',
      chapterPath: hit?.path ?? '',
      source: q.source || `Excel 导入 · ${fileName}`,
    });
  });

  const added = await proof.addDrafts(prepared);
  return {
    kind: 'sheet',
    sheetName: sheetNameUsed,
    parsed: prepared.length,
    created: added.created,
    skipped: added.skipped,
    createdIds: added.ids ?? [],
    answers: prepared.filter((q) => q.answer).length,
    chapterMatched,
    chapterUnmatched,
    mapping,
    skippedHeader: skip,
  };
}

/**
 * 图片/扫描件导入：整页识别成文字，再走同一套切题。
 * @param {string} dataUrl 图片（拍照/截图/扫描）
 * @param {{source?:string, onProgress?:(msg:string)=>void}} opts
 */
export async function importImage(dataUrl, { source = '图片识别', onProgress, enhance = false, allowManual = true, subject = 'auto', fileName = '' } = {}) {
  const { ocrPageSmart } = await import('./route.js');
  // 先留一份原文凭证（原图），再去做增强/识别——凭证必须是老师给的那张原样
  const sourceDocId = await saveSourceImage(dataUrl, fileName || '图片导入原图');
  if (enhance) {
    const { enhanceForOcr } = await import('../ocr/preprocess.js');
    dataUrl = await enhanceForOcr(dataUrl);
  }
  onProgress?.('正在识别图片里的文字…');
  const routed = await ocrPageSmart(dataUrl, { onProgress });
  const text = String(routed.text ?? '').trim();
  if (text.length < 20) {
    if (allowManual) {
      return {
        kind: 'image-manual', manual: true, image: dataUrl, chars: 0, questions: 0,
        sourceDocId, sourceFileName: fileName || source, page: 1, sourcePage: 1,
        warnings: [
          `没有自动识别出文字${routed.error ? `（${routed.error}）` : ''}`,
          '已保留原图原件凭证，可存为待录入草稿，由老师手动补录。',
        ],
      };
    }
    await cleanupUnreferencedSourceDoc(sourceDocId);
    const error = new Error(routed.error || '这张图里没认出文字。拍清楚一点，或者换一张试试');
    error.sourceDocId = sourceDocId;
    throw error;
  }
  // 识别结果里带 GLM-OCR 给出的图形框（page/bbox），回原页裁图按题号挂上去。
  // 以前只把文字送进切题，图框在 cleanMd 时被剥掉，所以「认出文字但一张图都没有」。
  const figures = await cropFigureBoxes(dataUrl, routed.figures);
  const assignedFigures = figures.filter((f) => !f.unassigned);
  const unassignedFigures = figures.filter((f) => f.unassigned);
  if (assignedFigures.length) onProgress?.(`识别到 ${assignedFigures.length} 处可归属图形，正在按题号裁图…`);
  if (unassignedFigures.length) onProgress?.(`另有 ${unassignedFigures.length} 张图无法唯一归属，将保留原页并要求人工确认…`);
  onProgress?.('识别完成，正在切题…');
  // pageStarts [0]：整张图就是一页，草稿带上 page=1，校对页「看原页」才有页码可比
  const out = await createDrafts(text, { source, subject, pageStarts: [0], sourceDocId, figures });
  if (assignedFigures.length) out.warnings = [...(out.warnings ?? []), `已把识别到的 ${assignedFigures.length} 处图形按题号裁进题目`];
  const doc = makeDocument({ sourceType: 'image', text, pages: 1, hasTextLayer: false });
  return { kind: 'image', engine: routed.engine, chars: text.length, blocks: routed.blocks, figures: assignedFigures.length, unassignedFigures: unassignedFigures.length, quality: withSplitQuality(doc.quality, out.splitStats), ...out };
}

/** Uint8Array → base64（浏览器里没有 Buffer） */
function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * PDF 当图片识别：每页画成图 → 视觉模型读文字 → 切题。
 * 适合"公式多、分栏多"的 PDF（文字层抽出来是碎块的那种）。
 */
// A7：填 0（全部页）时给一个软上限，避免 133 页扫描书一次跑 9 小时且不可中断。
const SOFT_PAGE_CAP = 20;

export async function importPdfAsImages(bytes, {
  source = 'PDF 图片识别', maxPages = 8, onProgress, enhance = false, subject = 'auto',
  allowManual = true, fileName = '',
} = {}) {
  const { renderPdfPages } = await import('../parser/pdf.js');
  const wantedAll = !(Number(maxPages) > 0);
  const effectiveMax = wantedAll ? SOFT_PAGE_CAP : Number(maxPages);
  const { ocrImageBlocks } = await import('../ocr/blocks.js');
  const { enhanceForOcr } = await import('../ocr/preprocess.js');
  const { recognizePage } = await import('./recognize.js');
  const ocr = async (block) => {
    const page = await recognizePage(block, { onProgress });
    if (!page.ok) throw new Error(page.error || '这一页没识别出文字');
    return { text: page.text };
  };

  const pages = await renderPdfPages(bytes, {
    scale: 2,
    maxPages: effectiveMax,
    onPage: (i, total) => onProgress?.(`正在把 PDF 画成图片：${i}/${total}`),
  });
  // 原文凭证：PDF 按原样存一份（不设固定体积上限；存储失败会明确报错并阻止继续生成无原件草稿）
  const sourceDocId = await saveSourceDoc(fileName || source, bytes, { kind: 'pdf', maxBytes: 0 });
  const totalPages = pages.totalPages ?? pages.length;
  const truncated = pages.length < totalPages;
  const softCapped = wantedAll && truncated;
  if (softCapped) onProgress?.(`这份 PDF 共 ${totalPages} 页，一次最多自动识别 ${SOFT_PAGE_CAP} 页；剩下的请用「批量导入」分批做`);
  const texts = [];
  const pageStarts = [];
  const failedPages = [];
  let blockCount = 0;
  for (let i = 0; i < pages.length; i++) {
    onProgress?.(`正在识别第 ${i + 1}/${pages.length} 页（每页 10~40 秒）`);
    pageStarts.push(texts.reduce((n, t) => n + String(t).split('\n').length + 1, 0));
    try {
      const pageImage = enhance ? await enhanceForOcr(pages[i]) : pages[i];
      const r = await ocrImageBlocks(pageImage, {
        ocr,
        onProgress: (msg) => onProgress?.(`第 ${i + 1}/${pages.length} 页：${msg}`),
      });
      if (r?.text) { texts.push(r.text); blockCount += r.blocks; }
      else failedPages.push({ page: i + 1, reason: '这一页没识别出文字', image: pages[i] });
    } catch (e) {
      failedPages.push({ page: i + 1, reason: humanError(e, '这一页识别失败'), image: pages[i] });
    }
  }
  const text = texts.join('\n\n');
  if (text.trim().length < 20) {
    if (allowManual) {
      return {
        kind: 'pdf-image-manual', manual: true, image: pages[0] ?? '',
        sourceDocId, sourceFileName: fileName || source, page: 1, sourcePage: 1,
        pages: pages.length, totalPages, chars: text.length, questions: 0,
        failedPages,
        warnings: [
          '没有自动识别出可用文字，已保留 PDF 原件凭证和第 1 页原图。',
          '可存为待录入草稿，由老师手动补录；原 PDF 仍可按页回看。',
        ],
      };
    }
    await cleanupUnreferencedSourceDoc(sourceDocId);
    const e = new Error('没认出文字：PDF 可能是空白的，或者云端识别没返回内容');
    e.failedPages = failedPages;
    e.sourceDocId = sourceDocId;
    throw e;
  }
  onProgress?.('识别完成，正在切题…');

  const out = await createDrafts(text, { source, pageStarts, subject, sourceDocId });
  if (truncated) {
    const why = softCapped
      ? `一次最多自动识别 ${SOFT_PAGE_CAP} 页（防止百页扫描书跑几个小时）；原 PDF 共 ${totalPages} 页，本次只做了前 ${pages.length} 页。剩下的请用「批量导入」分批做，已完成的文件会自动跳过`
      : `只识别了前 ${pages.length} 页，原 PDF 共 ${totalPages} 页；要后面的页请把“最多页数”调大`;
    out.warnings = [...(out.warnings ?? []), why];
  }
  const doc = makeDocument({ sourceType: 'pdf-image', text, pages: pages.length, hasTextLayer: false });
  return { kind: 'pdf-image', pages: pages.length, totalPages, truncated, chars: text.length, blocks: blockCount, quality: withSplitQuality(doc.quality, out.splitStats), failedPages, ...out };
}

/**
 * 只重导失败页：输入失败页的图片 dataURL（不重新读整份 PDF），识别后 createDrafts。
 * 返回与 importPdfAsImages 同形状，调用方只用 created/failedPages。
 */
export async function importPageImages(images, { source = '失败页重导', subject = 'auto', onProgress } = {}) {
  const list = normalizeRetryPages(images);
  if (!list.length) throw new Error('没有可重导的失败页图片');
  const { ocrImageBlocks } = await import('../ocr/blocks.js');
  const { recognizePage } = await import('./recognize.js');
  const ocr = async (block) => {
    const page = await recognizePage(block, { onProgress });
    if (!page.ok) throw new Error(page.error || '这一页没识别出文字');
    return { text: page.text };
  };
  const texts = [];
  const pageStarts = [];
  const failedPages = [];
  for (let i = 0; i < list.length; i += 1) {
    onProgress?.(`正在重导第 ${i + 1}/${list.length} 页（每页 10~40 秒）`);
    pageStarts.push(texts.reduce((n, t) => n + String(t).split('\n').length + 1, 0));
    try {
      const r = await ocrImageBlocks(list[i].image, {
        ocr,
        onProgress: (msg) => onProgress?.(`第 ${i + 1}/${list.length} 页：${msg}`),
      });
      if (r?.text) texts.push(pageTextMarker(list[i].page, r.text));
      else failedPages.push({ page: list[i].page, reason: '这一页还是没识别出文字', image: list[i].image });
    } catch (e) {
      failedPages.push({ page: list[i].page, reason: humanError(e, '这一页识别失败'), image: list[i].image });
    }
  }
  const text = texts.join('\n\n');
  if (text.trim().length < 10) {
    const e = new Error('失败页还是没有识别出可用文字');
    e.failedPages = failedPages;
    throw e;
  }
  const batchId = `retry_${Date.now()}`;
  const out = await createDrafts(text, { source, subject, pageStarts, batchId });
  return { kind: 'image-retry', pages: list.length, chars: text.length, failedPages, ...out };
}

export async function importFile(fileName, bytes, opts = {}) {
  const o = { ...UNIFIED_IMPORT_OPTIONS, ...opts };
  const { pdfTables, ocrBadPages, pdfVectors, enhance, pdfForms, manualFallback } = o;
  const name = String(fileName ?? '').toLowerCase();
  // A2：老师在页面上选的学科优先。没选（auto）时把 'auto' 原样传下去，
  // 让 splitPaper 用**整卷正文**判定科目（比只看文件名准；文件名常是「试卷A.docx」）。
  // 以前这里写死 detectSubject(fileName)，且页面默认 math，英语卷会被静默存成数学题。
  const chosen = () => (o.subject && o.subject !== 'auto' ? o.subject : 'auto');
  // JSON 题卡：别的 AI / 老师直接给结构化题目，本机建草稿，不走 OCR 也不计费。
  if (name.endsWith('.json')) {
    const { importJson } = await import('./json.js');
    return await importJson(String(fileName ?? ''), bytes, {
      subject: o.subject,
      pageImages: o.pageImages,
      cropper: o.cropper,
      fetchImage: o.fetchImage,
    });
  }
  // Markdown 题卷：纯文本容器，走和 .doc 一样的本机切题路径，不花钱。
  // 公式 $...$ 提库原生认；内嵌图转 [[IMG:n]] 挂到题上；外链图不抓、如实警告。
  if (name.endsWith('.md') || name.endsWith('.markdown')) {
    const { parseMarkdown, markdownWarnings } = await import('./md.js');
    const parsed = parseMarkdown(bytes);
    if (!parsed.text.trim()) throw new Error('这个 .md 里没读到文字');
    const sourceDocId = await saveSourceDoc(String(fileName || 'Markdown'), bytes, { kind: 'md', maxBytes: 0 });
    const r = await createDrafts(parsed.text, {
      source: `Markdown 导入 · ${fileName}`, images: parsed.images, subject: chosen(), sourceDocId,
    });
    const mdDoc = makeDocument({ sourceType: 'md', text: parsed.text, pages: 1, images: parsed.images, hasTextLayer: true });
    const warnings = [...markdownWarnings(parsed.stats, parsed.external), ...(r.warnings ?? [])];
    return { kind: 'md', ...r, warnings, mdStats: parsed.stats, quality: withSplitQuality(mdDoc.quality, r.splitStats) };
  }
  if (name.endsWith('.docx')) {
    return { kind: 'docx', ...(await importDocx(bytes, { source: `Word 导入 · ${fileName}`, subject: chosen() })) };
  }
  if (name.endsWith('.doc') || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) {
    const { parseDoc } = await import('../parser/doc.js');
    const { text } = parseDoc(bytes);
    if (!text.trim()) throw new Error('这个 .doc 里没读到文字，请用 Word 另存为 .docx 再导入');
    const sourceDocId = await saveSourceDoc(String(fileName || 'Word 文档'), bytes, { kind: 'doc', maxBytes: 0 });
    const r = await createDrafts(text, { source: `Word 导入 · ${fileName}`, subject: chosen(), sourceDocId });
    const docDoc = makeDocument({ sourceType: 'doc', text, pages: 1, hasTextLayer: true });
    return { kind: 'doc', legacy: true, ...r, quality: withSplitQuality(docDoc.quality, r.splitStats) };
  }
  if (name.endsWith('.pdf') || (bytes[0] === 0x25 && bytes[1] === 0x50)) {
    const { openSource } = await import('./source.js');
    const src = await openSource(fileName, bytes, { pdfTables, pdfVectors, pdfForms });
    const r = src.doc;
    // 原文凭证：PDF 按原样留一份（不设固定体积上限），校对页「看原页」靠它按页渲染
    const sourceDocId = await saveSourceDoc(String(fileName || 'PDF'), bytes, { kind: 'pdf', maxBytes: 0 });
    if (!r.hasText) {
      if (!manualFallback) {
        const e = new Error('这个 PDF 没有文字层（多半是扫描件）。可以转成图片识别，或者用 Word 版。');
        e.code = 'E_PDF_NO_TEXT';
        throw e;
      }
      const { renderPdfPage } = await import('../parser/pdf.js');
      const image = await renderPdfPage(bytes, 1).catch(() => '');
      return {
        kind: 'pdf-manual', manual: true, image, pages: r.pages, questions: 0,
        sourceDocId, sourceFileName: fileName || 'PDF', page: 1, sourcePage: 1,
        warnings: ['这个 PDF 没有文字层，已保留 PDF 原件凭证和第 1 页原图；可存为待录入草稿，由老师手动补录。'],
      };
    }
    const outPdf = await (async () => {
      let text = r.text;
      let pageTexts = r.pageTexts ?? [text];
      let pageStarts = r.pageStarts ?? [];
      if (ocrBadPages && pageTexts.length) {
        const { renderPdfPage } = await import('../parser/pdf.js');
        const { ocrPageSmart } = await import('./route.js');
        let ocrCount = 0;
        for (let i = 0; i < pageTexts.length; i += 1) {
          const q = scoreText(pageTexts[i], { pages: 1 });
          if (q.level !== 'poor') continue;
          try {
            const img = await renderPdfPage(bytes, i + 1);
            const rr = await ocrPageSmart(img, { onProgress: (m) => opts.onProgress?.(`第 ${i + 1} 页：${m}`) });
            if (rr.text && rr.text.trim().length > 10) { pageTexts[i] = rr.text; ocrCount += 1; }
          } catch { /* 单页 OCR 失败保留文字层，不算丢页 */ }
        }
        if (ocrCount) {
          text = pageTexts.join('\n\n');
          pageStarts = [];
          let offset = 0;
          for (const pt of pageTexts) { pageStarts.push(offset); offset += pt.split('\n').length; }
        }
      }
      const out = await createDrafts(text, { source: `PDF 导入 · ${fileName}`, images: r.images ?? [], tables: r.tables ?? [], pageStarts, subject: chosen(), sourceDocId });
      const pdfDoc = makeDocument({ sourceType: 'pdf', text, pages: r.pages, images: r.images ?? [], tables: r.tableImages ?? [] });
      return { out, quality: withSplitQuality(pdfDoc.quality, out.splitStats) };
    })();
    return { kind: 'pdf', pages: r.pages, ...outPdf.out, tables: r.tables?.length ?? 0, tableImages: r.tableImages ?? [], quality: outPdf.quality };
  }
  if (/\.(png|jpg|jpeg|webp|bmp)$/.test(name)) {
    const mime = name.endsWith('.png') ? 'image/png' : name.endsWith('.webp') ? 'image/webp' : name.endsWith('.bmp') ? 'image/bmp' : 'image/jpeg';
    return await importImage('data:' + mime + ';base64,' + bytesToBase64(bytes), {
      source: `图片导入 · ${fileName}`, enhance, allowManual: manualFallback, subject: o.subject || 'auto', fileName,
    });
  }
  throw new Error('暂不支持这种文件格式，请选择 .docx / .doc / .pdf / .md / 图片（png/jpg）');
}

/**
 * P0-3 导入可观测：包在 importFile / importPdfAsImages 外面，
 * 给每次导入记一份 run 账本——页数、成功/失败页、耗时、花费、草稿数。
 * 不静默丢页：任何失败页都带 page + reason + 原图（能重试）。
 * 纯包装，不改原导入函数的返回形状（新字段 run 追加，老字段照旧）。
 */
export async function runImport(fileName, bytes, opts = {}) {
  const started = Date.now();
  const { asImage = false, pdfPages = 0, ...rest } = opts;
  let r;
  if (asImage) {
    r = await importPdfAsImages(bytes, {
      source: `PDF 图片识别 · ${fileName}`,
      fileName: String(fileName || ''),
      maxPages: pdfPages || 0,
      enhance: true,
      layout: 'auto',
      ...rest,
    });
  } else {
    r = await importFile(fileName, bytes, rest);
  }
  const durationMs = Date.now() - started;
  const failedPages = Array.isArray(r.failedPages) ? r.failedPages : [];
  const totalPages = Number(r.totalPages ?? r.pages ?? 0) || (failedPages.length ? failedPages.length : 0);
  const okPages = Math.max(0, totalPages - failedPages.length);
  // 计费口径和预检页一致：整页识图按 ¥0.001/页；本机解析（Word/PDF文字层/MD）不花钱。
  const billable = asImage ? okPages : 0;
  const run = {
    file: String(fileName ?? ''),
    pages: totalPages,
    okPages,
    failedPages: failedPages.map((f) => ({ page: f.page ?? null, reason: f.reason || '识别失败', image: f.image ?? '' })),
    created: Number(r.created) || 0,
    warnings: Array.isArray(r.warnings) ? r.warnings : [],
    durationMs,
    costCNY: Number((billable * 0.001).toFixed(4)),
    kind: r.kind ?? '',
  };
  return { ...r, run };
}
