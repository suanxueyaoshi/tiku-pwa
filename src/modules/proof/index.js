// 校对 proof · 批 2
// 职责：AI/规则切出来的题先进这里（草稿），老师逐题确认才进题库。
// 铁律：**草稿不算题**——题库里只有"确认过"的；草稿可以随便改、随手扔。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as bank from '../bank/index.js';
import { matchAnswers } from '../importer/answers.js';
import { inferAll } from '../importer/meta.js';
import { buildProvenance } from '../importer/provenance.js';
import { normalizeAudio } from '../importer/audio.js';
import { diffEdit, appendChangeLog, maybeRecalibrate, reasonEntry, isReason } from './feedback.js';
import { findCrossPagePairs, partitionPairs, describePairs } from './cross-page.js';
import { sortByPaperOrder } from './nav.js';
import { firstPassStats } from './first-pass.js';
import { UNCLASSIFIED_SUBJECT } from '../subject/index.js';
import { mergeOptionImages, normalizeOptionImages } from '../render/image-list.js';
import { mergeSourceMapping, splitSourceMapping, sourceMappingForApproval } from './source-mapping.js';

export const id = 'proof';
export const label = '校对';
export const batch = 2;

function fail(code, message, extra = {}) {
  const e = new Error(message);
  e.code = code;
  Object.assign(e, extra);
  return e;
}

// 记录审批时的题目内容版本。若入库中断后老师又改过草稿，不能把旧题误认成新内容。
function approvalDraftFingerprint(d = {}) {
  const fields = [
    'stem', 'type', 'options', 'answer', 'solution', 'score',
    'images', 'stemImages', 'optionImages', 'formulaImages', 'formulaLatex',
    'regions', 'tables', 'figureConflict', 'figureConflictDetails',
    'formulaPending', 'imagePending', 'mathFailed', 'confidence', 'confidenceWhy',
    'diagramHint', 'stage', 'version', 'rulesVersion', 'change_log',
    'materialId', 'materialRole', 'part', 'blankNo', 'sourceText',
    'sourceDocId', 'sourceFileName', 'sourceFile', 'source_file', 'sourceCrop', 'sourceCropPage',
    'sourceCropVersion', 'sourcePage', 'sourcePages', 'sourceMappingStatus',
    'bbox', 'page', 'pageEnd', 'batchId', 'paper', 'subject', 'subjectRaw',
    'no', 'group', 'year', 'examType', 'region', 'grade', 'source',
    'chapterId', 'chapterPath', 'conceptIds', 'conceptSource',
    'difficulty', 'tags', 'flagged', 'flagNote',
    'answers', 'explanations', 'audio',
  ];
  const raw = JSON.stringify(fields.map((key) => [key, d[key] ?? null]));
  // 两路 32 位校验值，避免把整段题目/图片数据重复存进题库。
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
  }
  a = Math.imul(a ^ (a >>> 16), 0x85ebca6b);
  b = Math.imul(b ^ (b >>> 13), 0xc2b2ae35);
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  return s;
}

/* ---------------- 草稿 ---------------- */

/**
 * 查重键：题号 + 归一化题干。
 * 只用来认「同一道题被导了两遍」这种完全一样的情况（同一份卷导两次、PDF/Word 各导一次），
 * 题干改过就不算重复——老师改过的题不能被静默吞掉。
 * 没题号的草稿（图片待录、材料）不参与查重，返回空串。
 */
export function draftKey(d = {}) {
  const no = String(d.no ?? '').trim();
  if (!no) return '';
  const stem = String(d.stem ?? '').replace(/\s+/g, '').replace(/[，。；：、,.!?！？]/g, '').slice(0, 260);
  return stem ? `${no}|${stem}` : '';
}

/**
 * 图能不能自动刷新：重导同一道题时，只刷新系统自己切出来的图。
 * 老师改过题干/标记过问题/手动合并过的，别动——那是人的劳动成果。
 */
function canRefreshFigures(d = {}) {
  const logged = Array.isArray(d.change_log) && d.change_log.some((x) => x?.source === 'teacher');
  return !logged && !(Array.isArray(d.mergedFrom) && d.mergedFrom.length) && !String(d.flagNote ?? '').trim();
}

/** 重导同题时只换图相关字段，题干/答案/选项一概不碰。 */
const figurePatchOf = (it, old = {}) => {
  const identityOf = (row) => String(row.sourceDocId || row.source_file || '').trim();
  const nextSource = identityOf(it);
  const oldSource = identityOf(old);
  // 只有能证明来自同一份原件，才允许沿用旧的人工定位和切图。
  // 来源不同或身份缺失时，旧切图/页码/确认状态不能套到新文件上。
  const sameSource = Boolean(nextSource && oldSource && nextSource === oldSource);
  // 同一原卷且老师已经人工确认过位置：重新导入不得用新的自动定位覆盖老师确认的页码/切图/版面。
  const preserveConfirmed = sameSource && old.sourceMappingStatus === 'teacher-confirmed';
  const hasNewCrop = typeof it.sourceCrop === 'string' && it.sourceCrop.startsWith('data:');
  const incomingPages = Array.isArray(it.sourcePages)
    ? it.sourcePages.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  const incomingRegions = Array.isArray(it.regions) ? it.regions : [];
  const oldRegions = Array.isArray(old.regions) ? old.regions : [];
  return {
    id: old.id,
    images: it.images ?? [],
    stemImages: it.stemImages ?? [],
    figureConflict: Boolean(it.figureConflict),
    figureConflictDetails: it.figureConflictDetails ?? [],
    optionImages: normalizeOptionImages(it.optionImages ?? old.optionImages ?? []),
    formulaImages: it.formulaImages ?? [],
    formulaLatex: it.formulaLatex ?? [],
    regions: preserveConfirmed
      ? (oldRegions.length ? oldRegions : incomingRegions)
      : (incomingRegions.length ? incomingRegions : (sameSource ? oldRegions : [])),
    tables: it.tables ?? [],
    page: preserveConfirmed ? (old.page ?? null) : (it.page ?? (sameSource ? old.page : null)),
    pageEnd: preserveConfirmed
      ? (old.pageEnd ?? old.page ?? null)
      : (it.pageEnd ?? (sameSource ? old.pageEnd : null) ?? it.page ?? (sameSource ? old.page : null)),
    // 同一原件可沿用定位；无法证明同源则必须清空旧定位，重新让老师核对。
    sourceCrop: preserveConfirmed
      ? (old.sourceCrop ?? '')
      : (hasNewCrop ? it.sourceCrop : (sameSource ? (old.sourceCrop ?? '') : '')),
    sourceCropPage: preserveConfirmed
      ? (old.sourceCropPage ?? null)
      : (hasNewCrop
        ? (it.sourceCropPage ?? it.page ?? null)
        : (sameSource ? (old.sourceCropPage ?? null) : null)),
    sourceCropVersion: preserveConfirmed
      ? (old.sourceCropVersion ?? null)
      : (hasNewCrop
        ? (it.sourceCropVersion ?? null)
        : (sameSource ? (old.sourceCropVersion ?? null) : null)),
    sourcePage: preserveConfirmed
      ? (old.sourcePage ?? null)
      : (Number(it.sourcePage) > 0 ? Number(it.sourcePage) : (sameSource ? (old.sourcePage ?? null) : null)),
    sourcePages: preserveConfirmed
      ? (Array.isArray(old.sourcePages) ? old.sourcePages : [])
      : (incomingPages.length
        ? incomingPages
        : (sameSource && Array.isArray(old.sourcePages) ? old.sourcePages : [])),
    sourceMappingStatus: preserveConfirmed
      ? 'teacher-confirmed'
      : (it.sourceMappingStatus || (sameSource ? old.sourceMappingStatus : 'pending')),
    bbox: preserveConfirmed
      ? (old.bbox ?? null)
      : (it.bbox ?? (sameSource ? (old.bbox ?? null) : null)),
    sourceFileName: it.sourceFileName ?? it.source_file ?? (sameSource ? (old.sourceFileName ?? '') : ''),
    // 归到本批：否则刚刷新过的题又会被「清掉更早导入的」当成旧批删掉。
    batchId: it.batchId ?? old.batchId ?? null,
    sourceDocId: it.sourceDocId || (sameSource ? (old.sourceDocId ?? '') : ''),
    source_file: it.source_file || it.sourceDocId || (sameSource ? (old.source_file ?? '') : ''),
  };
};

export async function addDrafts(items) {
  const s = await me();
  let created = 0;
  let skipped = 0;
  let refreshed = 0;
  const made = [];
  const refreshBackups = [];
  // 跨批次查重（2026-11-24）：以前同一份卷导两遍会原样再塞一份，
  // 队列从 30 变成 60，老师以为切题切坏了。这里只跳过「题号+题干完全一样」的，
  // 宁可漏杀也不误杀——改过一个字的题照常进来。
  // 2026-11-25 补：跳过 ≠ 什么都不做。解析器修好后重导同一份卷，
  // 必须把旧草稿里那批错的图换掉，否则用户「重新导入一遍」看到的还是旧图。
  const pendingRows = await data.list('draft', { where: { status: 'pending' }, limit: 5000 })
    .then((r) => r.rows ?? []).catch(() => []);
  const seenKeys = new Map();
  for (const row of pendingRows) {
    const k = draftKey(row);
    if (k && !seenKeys.has(k)) seenKeys.set(k, row);
  }
  try {
  for (const it of items) {
    if (!it?.stem?.trim()) continue;
    const key = draftKey(it);
    const old = key ? seenKeys.get(key) : null;
    if (old) {
      if (canRefreshFigures(old)) {
        const patch = figurePatchOf(it, old);
        refreshBackups.push({ id: old.id, patch: Object.fromEntries(
          Object.keys(patch).filter((k) => k !== 'id').map((k) => [k, old[k]]),
        ) });
        await data.put('draft', patch);
        refreshed += 1;
      } else {
        skipped += 1;
      }
      continue;
    }
    if (key) seenKeys.set(key, null);
    const put = await data.put('draft', {
      no: it.no ?? null,
      group: it.group ?? '',
      stem: it.stem.trim(),
      options: it.options ?? [],
      answer: it.answer ?? '',
      solution: it.solution ?? '',
      type: it.type ?? 'fill',
      difficulty: it.difficulty ?? 'medium',
      score: Number(it.score) || 5,
      tags: it.tags ?? [],
      images: it.images ?? [],
      stemImages: it.stemImages ?? [],
      optionImages: normalizeOptionImages(it.optionImages ?? []),
      formulaImages: it.formulaImages ?? [],   // 公式图片（可一键识别成 LaTeX）
      formulaLatex: it.formulaLatex ?? [],     // 扫描时 PP 返回的公式 LaTeX（备份）
      regions: it.regions ?? [],             // 扫描件里的表格/图形/公式区域图
      tables: it.tables ?? [],
      sourceText: it.sourceText ?? '',
      page: it.page ?? null,
      pageEnd: it.pageEnd ?? it.page ?? null,   // 跨页题的结束页（「看原页」要一次给足）
      sourceCrop: it.sourceCrop ?? '',          // 原页物理切图（呈现轨，不用图覆盖文字）
      sourceCropPage: it.sourceCropPage ?? it.page ?? null,
      sourceCropVersion: it.sourceCropVersion ?? null,   // 切图规则版本：新版排除了卷首说明抢题号
      sourcePage: it.sourcePage ?? null,
      sourcePages: Array.isArray(it.sourcePages) ? it.sourcePages.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [],
      sourceMappingStatus: it.sourceMappingStatus ?? '',
      sourceFileName: it.sourceFileName ?? '',
      subject: it.subject ?? '',
      subjectRaw: it.subjectRaw ?? '',
      // 语文管线（2026-11-09 标准 C）：材料组挂靠字段，与 groupAsMaterial 手动建的材料同构
      materialId: it.materialId ?? null,
      materialRole: it.materialRole ?? null,
      blankNo: it.blankNo ?? null,
      part: it.part ?? '',
      batchId: it.batchId ?? null,
      sourceDocId: it.sourceDocId ?? '',
      confidence: it.confidence ?? null,   // 导入时的可信度（低分排前面让老师先看）
      ...(Array.isArray(it.confidenceWhy) && it.confidenceWhy.length ? { confidenceWhy: [...it.confidenceWhy] } : {}),
      ...(it.formulaPending ? { formulaPending: true } : {}),
      ...(it.imagePending ? { imagePending: true } : {}),
      ...(it.figureConflict ? { figureConflict: true } : {}),
      ...(Array.isArray(it.figureConflictDetails) && it.figureConflictDetails.length ? { figureConflictDetails: it.figureConflictDetails } : {}),
      // 第 0 批：导入时渲染回读失败的公式数（0 / 没有这个字段都表示没发现问题）
      ...(Number(it.mathFailed) > 0 ? { mathFailed: Number(it.mathFailed) } : {}),
      source: it.source ?? '',
      chapterId: it.chapterId ?? '',
      chapterPath: it.chapterPath ?? '',
      // P1-④：导入时就带溯源 + 空的纠错日志，后面每次 update 往里追加
      ...buildProvenance(it),
      // P1-⑦：听力音频链接（URL 白名单在 audio.js 里统一把关）
      ...(it.audio ? { audio: normalizeAudio(it.audio) } : {}),
      // 整卷导入：卷提示（建档在入库时做，草稿只带这个标记）
      ...(it.paper?.key ? { paper: it.paper } : {}),
      flagged: false,                      // 老师手动标记"这题有问题"（与自动检查区分）
      flagNote: '',
      status: 'pending',
      createdBy: s.user.id,
    });
    made.push(put.id);
    // 同一批里万一出现完全相同的两题，第二遍也要走刷新而不是再塞一条。
    if (key) seenKeys.set(key, { id: put.id, ...it, source_file: it.sourceDocId ?? '' });
    created++;
  }
  } catch (e) {
    // 导入到一半失败：尽力撤销本批新草稿，并恢复被刷新过的旧草稿。
    // 回滚失败不能静默吞掉，否则老师会以为整批完全撤销，实际却可能留下半批数据。
    const rollbackErrors = [];
    const removedIds = [];
    const restoredIds = [];
    for (const draftId of made) {
      try {
        await data.hardDelete('draft', draftId);
        removedIds.push(draftId);
      } catch (rollbackError) {
        rollbackErrors.push({ action: 'remove-created-draft', id: draftId, message: rollbackError?.message ?? String(rollbackError) });
      }
    }
    for (const b of refreshBackups) {
      try {
        await data.put('draft', { id: b.id, ...b.patch });
        restoredIds.push(b.id);
      } catch (rollbackError) {
        rollbackErrors.push({ action: 'restore-refreshed-draft', id: b.id, message: rollbackError?.message ?? String(rollbackError) });
      }
    }
    if (rollbackErrors.length) {
      throw fail(
        'E_IMPORT_ROLLBACK',
        `导入过程中发生错误，系统尝试撤销本批改动，但有 ${rollbackErrors.length} 项没有成功恢复。请先不要重复导入，并检查这批草稿。`,
        { cause: e, rollbackErrors, removedIds, restoredIds, createdIds: made, refreshedIds: refreshBackups.map((b) => b.id) },
      );
    }
    throw e;
  }
  return { created, skipped, refreshed, ids: made };
}

export async function list({ status = 'pending', limit = 500, strict = false } = {}) {
  await me();
  const { rows, total } = await data.list('draft', { limit });
  if (strict && rows.length < total) {
    throw fail('E_LIST_TRUNCATED', `草稿记录共 ${total} 条，本次只读取 ${rows.length} 条；为避免漏审，请提高读取上限后重试`, { total, returned: rows.length });
  }
  return rows
    .filter((d) => (status === 'all' ? true : d.status === status))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

export async function stats() {
  const all = await list({ status: 'all' });
  return {
    pending: all.filter((d) => d.status === 'pending').length,
    approved: all.filter((d) => d.status === 'approved').length,
    rejected: all.filter((d) => d.status === 'rejected').length,
    archivePending: all.filter((d) => d?.archivePending?.key).length,
    firstPass: firstPassStats(all),
  };
}

export async function get(id) {
  return data.get('draft', id);
}

export async function update(id, patch, { source = 'teacher' } = {}) {
  const d = await get(id);
  if (d.status !== 'pending') throw fail('E_CONFLICT', '这条已经处理过了');
  // P1-③ 纠错回流：把「老师从什么改成什么」记进 change_log，
  // 入库时随题目一起带走，日后能统计哪个字段最该修规则。
  // 只记录，不改老师的输入；空 patch / 值没变都不产生日志。
  // source 默认 teacher；机器重认（如 crop-ocr）传自己的来源，不冒充老师改动。
  let next = patch ?? {};
  try {
    const s = await auth.session().catch(() => null);
    const entries = diffEdit(d, next, { by: s?.user?.id ?? '', source });
    if (entries.length) {
      next = { ...next, change_log: appendChangeLog(d.change_log, entries) };
      // 给老师最近的核心字段修改留可回滚快照；长文本/选项保留完整值，最多 20 步。
      // 机器重认等非人工写入不进入这条撤销栈，避免误撤销系统修复。
      const fields = ['stem', 'options', 'answer', 'solution'];
      const changed = entries.filter((entry) => fields.includes(entry.field));
      if (source === 'teacher' && changed.length) {
        const copy = (value) => value == null ? value : JSON.parse(JSON.stringify(value));
        const before = {};
        const after = {};
        for (const entry of changed) {
          before[entry.field] = copy(d[entry.field]);
          after[entry.field] = copy(next[entry.field]);
        }
        const stack = Array.isArray(d.editUndo) ? d.editUndo : [];
        next.editUndo = [...stack, { at: Date.now(), before, after }].slice(-20);
      }
    }
  } catch { /* 记日志失败绝不影响保存 */ }
  await data.put('draft', { id, ...next });
  return { ok: true };
}

/** 撤销最近一次人工核心字段修改；若之后被其他流程改写则拒绝覆盖。 */
export async function undoLastEdit(id) {
  const d = await get(id);
  if (!d) throw fail('E_NOT_FOUND', '找不到草稿');
  if (d.status !== 'pending') throw fail('E_CONFLICT', '只能撤销待校对草稿的修改');
  const stack = Array.isArray(d.editUndo) ? d.editUndo : [];
  const last = stack.at(-1);
  if (!last?.before || !last?.after) throw fail('E_NOT_FOUND', '没有可撤销的修改');
  const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  for (const field of Object.keys(last.after)) {
    if (!sameValue(d[field], last.after[field])) {
      throw fail('E_CONFLICT', '这道题之后又被其他操作改过，请重新检查后再修改');
    }
  }
  const restore = last.before;
  let changeLog = d.change_log;
  try {
    const s = await auth.session().catch(() => null);
    changeLog = appendChangeLog(d.change_log, diffEdit(d, restore, {
      by: s?.user?.id ?? '', source: 'rollback',
    }));
  } catch { /* 留痕失败不影响恢复 */ }
  await data.put('draft', {
    id,
    ...restore,
    editUndo: stack.slice(0, -1),
    change_log: changeLog,
  });
  return { ok: true, fields: Object.keys(restore) };
}

// 合并快照用：恢复时要把这些字段原样写回去（系统字段不动）
const SYS_FIELDS = new Set(['id', 'rev', 'v', 'createdAt', 'updatedAt', 'ownerId', 'visibility', 'license', 'deleted', 'deletedAt']);
const snapshotOf = (d) => Object.fromEntries(
  Object.entries(d ?? {}).filter(([k]) => !SYS_FIELDS.has(k)),
);

/**
 * 把 nextId 合并到 prevId 后面；用于跨页题/误切两半。
 * 合并必须可撤销：把两条的合并前状态各存一份进 mergedFrom，
 * 老师发现合错了就 unmergeDraft 还原（错合并的代价比漏合并大得多）。
 */
export async function mergeDrafts(prevId, nextId, { reason = '' } = {}) {
  const a = await get(prevId);
  const b = await get(nextId);
  if (!a || !b) throw fail('E_NOT_FOUND', '找不到要合并的草稿', { stage: 'load-draft' });
  if (a.status !== 'pending' || b.status !== 'pending') throw fail('E_CONFLICT', '只能合并待校对的草稿', { stage: 'validate-status' });
  if (prevId === nextId) throw fail('E_VALIDATION', '不能把一道题合并到自己', { stage: 'validate-status' });

  // 当前数据模型一道题只能回指一份原件：不能证明同源时必须阻止合并，
  // 而不是合并后只保留其中一份原件凭证、让另一份静默丢失。
  const sourceA = String(a.sourceDocId || a.source_file || '').trim();
  const sourceB = String(b.sourceDocId || b.source_file || '').trim();
  const sameSource = Boolean(sourceA && sourceB && sourceA === sourceB);
  // 仅凭页码数字不能证明原件归属（老数据/纯文本也可能有页码）：
  // 必须存在原件编号、切图或版面框/区域这类真正的原件凭证，才按「跨原件」拦截。
  const proofLike = (d) => Boolean(
    String(d?.sourceDocId || d?.source_file || '').trim()
    || (typeof d?.sourceCrop === 'string' && d.sourceCrop.startsWith('data:'))
    || (Array.isArray(d?.regions) && d.regions.length)
    || Array.isArray(d?.bbox),
  );
  if ((sourceA && sourceB && sourceA !== sourceB) || (!sameSource && proofLike(a) && proofLike(b))) {
    throw fail(
      'E_CROSS_SOURCE_MERGE',
      '这两道题的原件凭证不同，或无法证明来自同一份原始文件；当前只支持同一份原卷内跨页合并，请先核对原件，避免合并后丢失其中一份原件追溯。',
      { stage: 'validate-source', fromSource: sourceA, toSource: sourceB },
    );
  }

  const join = (x, y) => [String(x ?? '').trim(), String(y ?? '').trim()].filter(Boolean).join('\n');
  const sourceMapping = mergeSourceMapping(a, b);
  const primary = sourceA ? a : b;
  const pageSpan = (sameSource ? [a.page, a.pageEnd, b.page, b.pageEnd] : [primary.page, primary.pageEnd])
    .map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const mergedPatch = {
    id: prevId,
    stem: join(a.stem, b.stem),
    options: [...(a.options ?? []), ...(b.options ?? [])],
    answer: a.answer || b.answer || '',
    solution: join(a.solution, b.solution),
    sourceText: join(a.sourceText, b.sourceText),
    ...sourceMapping,
    images: [...(a.images ?? []), ...(b.images ?? [])],
    // 跨页合并必须把「挂位图」也并过来：只并 images 会让后一页 (b) 的图
    // 只剩在超集里、没有题干/选项归属，校对页只能把它们当孤儿图丢到底部 → 老师看到的「图乱」。
    stemImages: [...(a.stemImages ?? []), ...(b.stemImages ?? [])],
    optionImages: mergeOptionImages(a.optionImages, b.optionImages),
    formulaImages: [...(a.formulaImages ?? []), ...(b.formulaImages ?? [])],
    // 公式 LaTeX 备份、识别风险证据和表格也要随跨页合并保留，不能只并公式图。
    formulaLatex: [...(a.formulaLatex ?? []), ...(b.formulaLatex ?? [])],
    figureConflict: Boolean(a.figureConflict || b.figureConflict),
    figureConflictDetails: [...(a.figureConflictDetails ?? []), ...(b.figureConflictDetails ?? [])],
    formulaPending: Boolean(a.formulaPending || b.formulaPending),
    imagePending: Boolean(a.imagePending || b.imagePending),
    mathFailed: (Number(a.mathFailed) || 0) + (Number(b.mathFailed) || 0),
    confidenceWhy: [...new Set([...(a.confidenceWhy ?? []), ...(b.confidenceWhy ?? [])])],
    ...(a.audio || b.audio ? { audio: a.audio || b.audio } : {}),
    tables: [...(a.tables ?? []), ...(b.tables ?? [])],
    page: pageSpan.length ? Math.min(...pageSpan) : null,
    pageEnd: pageSpan.length ? Math.max(...pageSpan) : null,
    confidence: Math.min(Number(a.confidence ?? 100) || 100, Number(b.confidence ?? 100) || 100),
    flagNote: reason ? `已合并第 ${b.page ?? '?'} 页的续写：${reason}` : (a.flagNote ?? ''),
    mergedFrom: [...(a.mergedFrom ?? []), {
      id: nextId,
      reason,
      at: Date.now(),
      before: snapshotOf({ ...a, mergedFrom: a.mergedFrom ?? [] }),   // 合并前的 a
      other: snapshotOf({ ...b, mergedInto: null }),                  // 合并前的 b
    }],
  };
  const rejectedPatch = { id: nextId, status: 'rejected', rejectReason: '已合并到上一题', mergedInto: prevId };
  const restorePatch = (original, written) => {
    const patch = { id: original.id };
    for (const key of Object.keys(written)) patch[key] = original[key];
    return patch;
  };
  let firstWritten = false;
  try {
    await data.put('draft', mergedPatch);
    firstWritten = true;
    await data.put('draft', rejectedPatch);
  } catch (error) {
    if (error && typeof error === 'object' && !error.stage) error.stage = firstWritten ? 'write-target-draft' : 'write-merged-draft';
    const rollbackErrors = [];
    if (firstWritten) {
      try { await data.put('draft', restorePatch(a, mergedPatch)); }
      catch (rollbackError) { rollbackErrors.push({ action: 'restore-merged-draft', id: prevId, message: rollbackError?.message ?? String(rollbackError) }); }
    }
    try {
      const currentB = await data.get('draft', nextId).catch(() => null);
      if (currentB && currentB.status === 'rejected' && currentB.mergedInto === prevId) {
        await data.put('draft', restorePatch(b, rejectedPatch));
      }
    } catch (rollbackError) {
      rollbackErrors.push({ action: 'restore-target-draft', id: nextId, message: rollbackError?.message ?? String(rollbackError) });
    }
    if (rollbackErrors.length) {
      throw fail('E_MERGE_ROLLBACK', `合并失败，且自动恢复有 ${rollbackErrors.length} 项失败；请先检查这两道草稿再重复操作`, {
        cause: error, rollbackErrors, aId: prevId, bId: nextId, stage: error?.stage ?? 'merge',
      });
    }
    throw error;
  }
  return { ok: true, id: prevId };
}

/** 撤销最近一次合并：把 prevId 恢复成合并前，把 nextId 放回待校对。 */
export async function unmergeDraft(id) {
  const a = await get(id);
  if (!a) throw fail('E_NOT_FOUND', '找不到草稿');
  const stack = a.mergedFrom ?? [];
  if (!stack.length) throw fail('E_NOT_FOUND', '这条不是合并来的');
  const last = stack[stack.length - 1];
  const rest = stack.slice(0, -1);
  await data.put('draft', {
    id,
    ...(last.before ?? {}),
    mergedFrom: rest,
    flagNote: rest.length ? (last.before?.flagNote ?? '') : '',
  });
  if (last.id) {
    await data.put('draft', {
      id: last.id,
      ...(last.other ?? {}),
      status: 'pending',
      mergedInto: null,
      rejectReason: '',
    });
  }
  return { ok: true, restored: last.id ?? null };
}

/** 把一张题图从一道待校对草稿移到相邻另一道；第二步失败必须把原题图片恢复，不能图丢了。 */
export async function moveDraftImage(fromId, index, toId) {
  const from = await get(fromId);
  const to = await get(toId);
  if (!from || !to) throw fail('E_NOT_FOUND', '找不到要移动图片的草稿');
  if (fromId === toId) throw fail('E_VALIDATION', '不能把图片移到同一道题');
  if (from.status !== 'pending' || to.status !== 'pending') throw fail('E_CONFLICT', '只能移动待校对草稿的题图');
  const i = Number(index);
  const sourceImages = Array.isArray(from.images) ? from.images : [];
  const src = Number.isInteger(i) && i >= 0 ? sourceImages[i] : null;
  if (!src) throw fail('E_NOT_FOUND', '找不到要移动的这张题图');
  const fromImages = sourceImages.filter((_, n) => n !== i);
  const toImages = [...(Array.isArray(to.images) ? to.images : []), src];
  let fromWritten = false;
  try {
    await data.put('draft', { id: fromId, images: fromImages });
    fromWritten = true;
    await data.put('draft', { id: toId, images: toImages });
  } catch (error) {
    if (error && typeof error === 'object' && !error.stage) error.stage = fromWritten ? 'write-target-draft' : 'write-source-draft';
    const rollbackErrors = [];
    if (fromWritten) {
      try { await data.put('draft', { id: fromId, images: sourceImages }); }
      catch (rollbackError) {
        rollbackErrors.push({ action: 'restore-source-images', id: fromId, message: rollbackError?.message ?? String(rollbackError) });
      }
    }
    try {
      const currentTo = await get(toId).catch(() => null);
      if (currentTo && JSON.stringify(currentTo.images ?? []) === JSON.stringify(toImages)) {
        await data.put('draft', { id: toId, images: to.images ?? [] });
      }
    } catch (rollbackError) {
      rollbackErrors.push({ action: 'restore-target-images', id: toId, message: rollbackError?.message ?? String(rollbackError) });
    }
    if (rollbackErrors.length) {
      throw fail('E_IMAGE_MOVE_ROLLBACK', `移动题图失败，且原题图片自动恢复有 ${rollbackErrors.length} 项未完成；请不要继续编辑这两道题，先核对图片`, {
        cause: error, rollbackErrors, fromId, toId, index: i,
      });
    }
    throw error;
  }
  return { ok: true, fromId, toId, image: src };
}

/** 这条合并了几次（界面用：>0 才显示「撤销合并」） */

/** 把一条草稿按 stem 的行拆成两道；第 atLine 行（0 开始）起归第二题。 */
export async function splitDraft(id, atLine) {
  const d = await get(id);
  if (!d) throw fail('E_NOT_FOUND', '找不到草稿');
  if (d.status !== 'pending') throw fail('E_CONFLICT', '只能拆分待校对的草稿');
  const lines = String(d.stem ?? '').split(/\r?\n/);
  const at = Number(atLine);
  if (!Number.isInteger(at) || at <= 0 || at >= lines.length) throw fail('E_VALIDATION', '拆分位置不对');
  const first = lines.slice(0, at).join('\n').trim();
  const second = lines.slice(at).join('\n').trim();
  if (!first || !second) throw fail('E_VALIDATION', '拆出来的两段不能有空题');
  await data.put('draft', { id, stem: first, confidence: 70, ...splitSourceMapping() });
  const created = await data.put('draft', {
    no: d.no ? `${d.no}-2` : null,
    group: d.group ?? '',
    stem: second,
    options: [],
    answer: '',
    solution: '',
    type: d.type ?? 'fill',
    difficulty: d.difficulty ?? 'medium',
    score: d.score ?? 5,
    tags: d.tags ?? [],
    images: [],
    formulaImages: [],
    tables: [],
    sourceText: d.sourceText ?? '',
    page: d.page ?? null,
    subject: d.subject ?? '',
    subjectRaw: d.subjectRaw ?? '',
    source: d.source ?? '',
    sourceDocId: d.sourceDocId ?? '',
    source_file: d.source_file ?? '',
    ...splitSourceMapping(),
    sourceFileName: d.sourceFileName ?? '',
    chapterId: d.chapterId ?? '',
    chapterPath: d.chapterPath ?? '',
    confidence: 60,
    flagged: true,
    flagNote: '由拆分生成，请检查题号/选项',
    status: 'pending',
    createdBy: d.createdBy,
  });
  return { ok: true, id: created.id };
}

/**
 * 找出可能跨页的两条草稿。
 * 列表必须按原卷顺序（sortByPaperOrder）——「相邻」只在原卷顺序里有意义，
 * 按可信度排会把不相邻的两道题凑成一对。
 */
export async function crossPageCandidates() {
  const all = sortByPaperOrder(await list({ status: 'pending' }));
  return findCrossPagePairs(all);
}

/**
 * 跨页题自动合并。
 * @param {'auto'|'all'} only  auto = 只合并证据充分的（默认）；all = 连「疑似」一起合
 * @returns {{merged:Array, suggestions:number, skipped:number}}
 */
export async function autoMergeCrossPage({ only = 'auto' } = {}) {
  const pairs = await crossPageCandidates();
  const { auto, suggest } = partitionPairs(pairs);
  const targets = only === 'all' ? [...auto, ...suggest] : auto;
  const merged = [];
  const failed = [];
  const skippedItems = [];
  let skipped = 0;
  for (const p of targets) {
    try {
      await mergeDrafts(p.a.id, p.b.id, { reason: p.reason });
      merged.push({ id: p.a.id, no: p.a.no ?? '', page: p.a.page ?? null, reason: p.reason });
    } catch (error) {
      const info = {
        aId: p.a?.id ?? '',
        bId: p.b?.id ?? '',
        aNo: p.a?.no ?? '',
        bNo: p.b?.no ?? '',
        stage: error?.stage || 'merge',
        code: error?.code ?? '',
        reason: error?.message ?? String(error),
      };
      // 业务冲突（已被处理/不存在/跨原件不允许）可以跳过；数据库、权限、存储故障不能伪装成普通跳过。
      if (['E_CONFLICT', 'E_NOT_FOUND', 'E_CROSS_SOURCE_MERGE', 'E_VALIDATION'].includes(error?.code)) {
        skipped += 1;
        skippedItems.push(info);
      } else {
        failed.push(info);
      }
    }
  }
  const failedSummary = failed.length
    ? `；另有 ${failed.length} 处跨页自动合并失败（原题已保留，未丢失）`
    : '';
  return {
    merged,
    suggestions: suggest.length,
    skipped,
    skippedItems,
    failed,
    summary: `${describePairs(pairs)}${failedSummary}`,
  };
}

/**
 * 标记 / 取消标记"这题有问题"。
 * 与自动检查（audit）分开存：自动检查只是建议，老师标记才是待办。
 */
export async function setFlag(id, { on = true, note = '', reason = '' } = {}) {
  const d = await get(id);
  if (!d) throw fail('E_NOT_FOUND', '这条草稿不存在');
  if (d.status !== 'pending') throw fail('E_CONFLICT', '这条已经处理过了');
  const flagged = !!on;
  const code = flagged && isReason(reason) ? reason : '';
  const put = {
    id,
    flagged,
    flagNote: flagged ? String(note ?? '').trim() : '',
    flagReason: flagged ? code : '',
    flaggedAt: flagged ? Date.now() : null,
  };
  // 方案第 2 层：原因码同时进 change_log，才能被 summarizeReasons 汇总成「哪条规则该改」。
  // 取消标记不写日志（取消不是一次修正，只是把待办撤掉）。
  const entry = code ? reasonEntry(code, { by: '', note: put.flagNote }) : null;
  if (entry) put.change_log = appendChangeLog(d.change_log, [entry]);
  await data.put('draft', put);
  return { ok: true, flagged, reason: code };
}

/**
 * 只导入答案：按题号把答案写回草稿（可选：连已入库的一起更新）。
 * - 默认只动"待校对"，不会碰题库
 * - 已入库的只更新**最近一次导入的那一批**，避免改到别的卷子
 */
export async function applyAnswers(pairs, { updateApproved = false } = {}) {
  await me();

  const m = matchAnswers(pairs, await list({ status: 'pending' }));
  let pendingMatched = 0;
  const failed = [];
  for (const hit of m.matched) {
    try {
      await data.put('draft', { id: hit.draft.id, answer: hit.answer });
      pendingMatched++;
    } catch (error) {
      failed.push({
        target: 'pending', id: hit.draft.id, no: hit.no ?? hit.draft.no ?? '',
        stage: 'write-pending-draft', code: error?.code ?? '',
        reason: error?.message ?? String(error),
      });
    }
  }

  let approvedMatched = 0;
  let approvedSkipped = 0;
  let approvedBatch = null;
  let approvedAmbiguous = [];
  let approvedUnmatched = [];

  if (updateApproved) {
    const all = await list({ status: 'all' });
    const approved = all.filter((d) => d.status === 'approved' && d.questionId);
    // 只认最近一次入库的批次：同一份卷子的答案才对得上
    const latest = approved.slice().sort((a, b) => (b.approvedAt ?? 0) - (a.approvedAt ?? 0))[0];
    approvedBatch = latest?.batchId ?? null;
    const pool = approved.filter((d) => (d.batchId ?? null) === (approvedBatch ?? null));
    const am = matchAnswers(pairs, pool);
    approvedAmbiguous = am.ambiguous;
    approvedUnmatched = am.unmatched;
    for (const hit of am.matched) {
      let stage = 'read-question';
      try {
        const q = await bank.get(hit.draft.questionId);
        const parts = Array.isArray(q?.parts) ? q.parts.map((p) => ({ ...p })) : [];
        if (!q || !parts.length) { approvedSkipped++; continue; }
        parts[0] = { ...parts[0], answer: hit.answer };
        stage = 'write-approved-question';
        await bank.save({ ...q, parts }, { force: true });
        approvedMatched++;
      } catch (error) {
        failed.push({
          target: 'approved', id: hit.draft.questionId, draftId: hit.draft.id,
          no: hit.no ?? hit.draft.no ?? '', stage, code: error?.code ?? '',
          reason: error?.message ?? String(error),
        });
      }
    }
  }

  return {
    total: m.total,
    pendingMatched,
    unmatched: m.unmatched,
    ambiguous: m.ambiguous,
    approvedMatched,
    approvedSkipped,
    approvedAmbiguous,
    approvedUnmatched,
    approvedBatch,
    failed,
  };
}

async function attachPendingArchive(draftId, questionId, info) {
  const reg = await import('../standard-paper/registry.js');
  try {
    const archiveId = await reg.attachQuestion({
      key: info.key, title: info.title, subject: info.subject, year: info.year,
    }, questionId);
    await data.put('draft', { id: draftId, archivePending: null, archiveId: archiveId || null, archiveAttachedAt: Date.now() });
    return { ok: true, archiveId };
  } catch (error) {
    const pending = {
      ...info,
      attempts: Number(info.attempts || 0) + 1,
      lastError: String(error?.message ?? error).slice(0, 300),
      failedAt: Date.now(),
      stage: error?.stage || 'attach-archive',
    };
    let stateSaved = true;
    try { await data.put('draft', { id: draftId, archivePending: pending }); }
    catch (saveError) { stateSaved = false; pending.stateSaveError = String(saveError?.message ?? saveError); }
    return { ok: false, archivePending: pending, error, stateSaved };
  }
}

/**
 * 完成已保存题目的审批收尾：先把草稿标为已入库并记下归档待补状态，再补审计和整卷归档。
 * 若草稿状态写入失败，下次可凭 question.proofDraftId 找回同一题；
 * 若整卷归档失败，题目和草稿仍保留明确的 archivePending 待补状态，可幂等重试。
 */
async function finishApprovedDraft({
  draftId, questionId, finalApproval, merged, check = null, recovered = false,
  indexPending = false, indexError = '',
}) {
  const archiveKey = String(merged?.paper?.key ?? '').trim();
  const archiveInfo = archiveKey ? {
    key: archiveKey,
    title: String(merged.paper?.title ?? archiveKey),
    subject: merged.subject ?? '',
    year: merged.year ?? '',
    questionId,
    at: Date.now(),
    attempts: 0,
  } : null;
  await data.put('draft', {
    id: draftId, status: 'approved', questionId, approvedAt: Date.now(), approval: finalApproval,
    ...(archiveInfo ? { archivePending: archiveInfo } : { archivePending: null }),
  });
  if (finalApproval.forced) {
    try {
      const s = await auth.session().catch(() => null);
      await data.put('audit', {
        at: Date.now(),
        actorId: s?.user?.id ?? null,
        actorName: s?.user?.name ?? '',
        action: 'approve.forced',
        targetType: 'question',
        targetId: questionId,
        before: null,
        after: { sourceKind: finalApproval.sourceKind, warnings: finalApproval.warnings },
        reason: finalApproval.reason,
      });
    } catch { /* 审计写失败不影响已入库的题 */ }
  }
  let archivePending = null;
  if (archiveInfo) {
    const attached = await attachPendingArchive(draftId, questionId, archiveInfo);
    if (!attached.ok) archivePending = attached.archivePending;
  }
  maybeRecalibrate().catch(() => {});
  return {
    ok: true, questionId, check, recovered,
    ...(archivePending ? { archivePending } : {}),
    ...(indexPending ? { indexPending: true, indexError } : {}),
  };
}

/** 扫描并重试整卷归档挂接待补记录（幂等）；供刷新页面/重试按钮调用。 */
export async function retryPendingArchives() {
  await me();
  const { rows } = await data.list('draft', { limit: 100000 });
  const pendingRows = rows.filter((d) => d && d.archivePending?.key && d.questionId);
  let repaired = 0;
  const failed = [];
  for (const d of pendingRows) {
    if (d.status !== 'approved') {
      failed.push({ draftId: d.id, questionId: d.questionId, stage: 'check-status', reason: '草稿不是已入库状态，未自动归档' });
      continue;
    }
    const q = await data.get('question', d.questionId).catch(() => null);
    if (!q) {
      failed.push({ draftId: d.id, questionId: d.questionId, stage: 'check-question', reason: '找不到对应正式题目，未自动归档' });
      continue;
    }
    const attached = await attachPendingArchive(d.id, d.questionId, d.archivePending);
    if (attached.ok) repaired += 1;
    else failed.push({ draftId: d.id, questionId: d.questionId, stage: attached.archivePending?.stage || 'attach-archive', reason: attached.archivePending?.lastError || '归档挂接失败' });
  }
  return { scanned: pendingRows.length, repaired, failed };
}

export async function approve(id, patch = {}, { force = false, approval = null } = {}) {
  const d = await get(id);
  if (d.status !== 'pending') throw fail('E_CONFLICT', '这条已经处理过了');

  const merged = { ...d, ...patch };
  if (!merged.stem?.trim()) throw fail('E_VALIDATION', '题干不能为空');

  // 上次若已通过审批并写入正式题，只是草稿状态保存失败，直接完成恢复。
  // 这一步在审批提示之前执行，老师无需对同一题重复确认；唯一索引负责防并发重复。
  const priorQuestions = await data.byIndex('question', 'proofDraftId', id, 2);
  if (priorQuestions.length > 1) {
    throw fail('E_APPROVAL_DUPLICATE', '这条草稿关联了多道正式题，已停止自动处理，请先核对题库');
  }
  if (priorQuestions.length === 1) {
    const prior = priorQuestions[0];
    if (prior.ownerId !== d.ownerId || !prior.approval || !prior.proofDraftFingerprint) {
      throw fail('E_APPROVAL_CONFLICT', '找到同一草稿标记，但题目归属、审批记录或内容校验信息不完整；为避免误操作，已停止处理');
    }
    if (prior.proofDraftFingerprint !== approvalDraftFingerprint(merged)) {
      throw fail('E_APPROVAL_CONFLICT', '上次入库中断后，这道草稿又被修改过。系统已保留原题且不会重复入库，请先核对正式题与当前草稿内容');
    }
    return finishApprovedDraft({
      draftId: id, questionId: prior.id,
      finalApproval: prior.approval,
      merged, check: null, recovered: true,
    });
  }

  // P0-1：入库闸门。硬阻断（无原页证据）直接拒；软提醒要界面二次确认，
  // 确认后由界面回传 approval（forced + reason），模块这里只核验不代替老师决定。
  const approvalFingerprint = approvalDraftFingerprint(merged);
  const { evaluateApproval, forcedApproval } = await import('./approval.js');
  const verdict = evaluateApproval(merged);
  if (verdict.blockers.length) {
    throw fail('E_APPROVAL_BLOCKED', verdict.blockers.map((x) => x.msg).join('；'), {
      approval: verdict.approval, blockers: verdict.blockers,
    });
  }
  let finalApproval = verdict.approval;
  if (verdict.warnings.length) {
    // 回执：界面必须拿下面这份 approval 原样去问老师，再原样传回来 + confirmed/forced/reason。
    // 用「题 id + 题干前 80 字」做指纹，防止拿另一道题的确认回执来绕过闸门。
    const fingerprint = `${id}|${String(merged.stem ?? '').slice(0, 80)}`;
    verdict.approval.fingerprint = fingerprint;
    if (!approval || approval.fingerprint !== fingerprint || !approval.confirmed) {
      throw fail('E_APPROVAL_CONFIRM', verdict.warnings.map((x) => x.msg).join('；'), {
        approval: verdict.approval, warnings: verdict.warnings,
      });
    }
    finalApproval = {
      ...verdict.approval,
      forced: Boolean(approval.forced),
      reason: String(approval.reason ?? '').slice(0, 400),
      confirmedAt: Date.now(),
    };
    // 强制入库必须填原因：模块侧再核一次，界面传空也拦得住。
    if (finalApproval.forced) forcedApproval(finalApproval, finalApproval.reason);
  }

  // 导入时没带元数据；入库前按题干里的明确信息补一次。
  // P0：章节/知识点都按本题学科取，别把数学章节、数学知识点挂到英语/语文题上。
  try {
    const chapters = await import('../bank/chapter.js').then((m) => m.list({ subject: merged.subject || 'math' })).catch(() => []);
    const m = inferAll(`${merged.stem ?? ''} ${merged.group ?? ''} ${merged.source ?? ''}`, chapters);
    if (!merged.grade && m.grade) merged.grade = m.grade;
    if ((!merged.source || /导入|图片|粘贴|Word|PDF/.test(merged.source)) && m.source) merged.source = m.source;
    if (!merged.chapterPath && m.chapterPath) {
      merged.chapterId = m.chapterId;
      merged.chapterPath = m.chapterPath;
    }
  } catch { /* 元数据推断失败不影响入库 */ }

  // 几乎一样：不直接入库，交给界面确认；确认后 force=true 再进来
  if (!force) {
    const check = await bank.similarityCheck({ id, stem: merged.stem, options: merged.options, subject: merged.subject }).catch(() => null);
    if (check?.level === 'duplicate') {
      throw fail('E_DUPLICATE_CONFIRM', `和已有题几乎一样（${check.matches[0]?.score ?? 0}%）`, { check });
    }
  }

  // 自动标知识点：入库时就猜一次（只认"名字完全对上"的高置信度，标完记 conceptSource='auto'）
  // P0：只在本学科的知识点库里找，且非数学题不跑这套数学话题词表（英语题曾因此挂上「数列」）。
  let autoConcept = { ids: [], source: '' };
  try {
    const conceptMod = await import('../concept/index.js');
    const { suggestForQuestion } = await import('../concept/auto-tag.js');
    const subject = merged.subject || 'math';
    // 未分类/老数据的知识点记在 math 下，按 math 库找才不会漏标
    const concepts = await conceptMod.list({ subject: subject === 'unclassified' ? 'math' : subject });
    const s = suggestForQuestion({ stem: merged.stem, options: merged.options, parts: [{ answer: merged.answer }] }, concepts, subject);
    const best = s[0];
    if (best && best.score >= 3) autoConcept = { ids: [best.conceptId], source: 'auto' };
  } catch { /* 标的失败不影响入库 */ }

  const res = await bank.save({
    proofDraftId: id, // 幂等标记：同一草稿重试时找回已写入的题，不再生成第二道。
    proofDraftFingerprint: approvalFingerprint,
    approval: finalApproval,
    type: merged.type,
    stem: merged.stem,
    options: merged.options ?? [],
    parts: [{ no: '', stem: '', answer: merged.answer ?? '', solution: merged.solution ?? '', score: Number(merged.score) || 5 }],
    images: merged.images ?? [],
    // 题目内容的附属部分必须随草稿一起入库，不能只保存题干文字和普通图片。
    // 否则公式图、题干图、选项图、版面区域图及图片归属冲突证据会在确认时丢失。
    stemImages: merged.stemImages ?? [],
    optionImages: normalizeOptionImages(merged.optionImages ?? []),
    formulaImages: merged.formulaImages ?? [],
    formulaLatex: merged.formulaLatex ?? [],
    regions: merged.regions ?? [],
    figureConflict: Boolean(merged.figureConflict),
    figureConflictDetails: merged.figureConflictDetails ?? [],
    formulaPending: Boolean(merged.formulaPending),
    imagePending: Boolean(merged.imagePending),
    mathFailed: Number(merged.mathFailed) || 0,
    confidence: merged.confidence ?? null,
    confidenceWhy: merged.confidenceWhy ?? [],
    tables: merged.tables ?? [],
    materialRole: merged.materialRole ?? null,
    part: merged.part ?? '',
    sourceText: merged.sourceText ?? '',
    // 双轨入库：原页切图 + 来源锚点随题落库；文字轨照旧负责搜索/组卷/判分。
    // 原件来源字段独立组装并测试，确保确认入库后仍能回到原始文件。
    ...sourceMappingForApproval(merged),
    page: merged.page ?? null,
    pageEnd: merged.pageEnd ?? merged.page ?? null,
    difficulty: merged.difficulty ?? 'medium',
    tags: merged.tags ?? [],
    no: merged.no ?? null,                     // 原始题号（导出/排序用）
    group: merged.group ?? '',                 // 原卷分组（一、单选题 / 二、解答题）
    // P0：草稿没写科目就诚实标「未分类」，绝不默认塞成数学
    subject: merged.subject || UNCLASSIFIED_SUBJECT,
    subjectRaw: merged.subjectRaw ?? '',
    grade: merged.grade ?? '',                 // 年级（规矩 D68）
    source: merged.source ?? '',               // 来源：真题/模拟/自编…
    // 真题三标签（2026-11-17）：OCR 入库白名单，漏这里标签就丢了
    year: merged.year ?? '',
    examType: merged.examType ?? '',
    region: merged.region ?? '',
    chapterId: merged.chapterId ?? '',         // 教材章节（最细那一节）
    chapterPath: merged.chapterPath ?? '',     // 教材章节整串（显示/筛选用）
    materialId: merged.materialId ?? null,     // 材料题：小题挂在同一篇材料下
    batchId: merged.batchId ?? null,           // 导入批次（可整批撤回）
    blankNo: merged.blankNo ?? null,
    conceptIds: (merged.conceptIds ?? []).length ? merged.conceptIds : autoConcept.ids,
    conceptSource: (merged.conceptIds ?? []).length ? (merged.conceptSource ?? 'manual') : autoConcept.source,
    // P1-④/⑤：校对时记下的纠错日志、溯源信息、答案变体一并带进题库，别在入库这一步丢掉
    ...buildProvenance(merged),
    ...(Array.isArray(merged.answers) ? { answers: merged.answers } : {}),
    ...(Array.isArray(merged.explanations) ? { explanations: merged.explanations } : {}),
    ...(merged.audio ? { audio: normalizeAudio(merged.audio) } : {}),
  }, { force });

  return finishApprovedDraft({
    draftId: id, questionId: res.id, finalApproval, merged, check: res.check,
    indexPending: Boolean(res.indexPending), indexError: res.indexError ?? '',
  });
}

export async function dedupePending() {
  const rows = await list({ status: 'pending' });
  const isAnswerLike = (d) => {
    const s = String(d.stem ?? '');
    return /【(难度|知识点|分析|详解|答案)】/.test(s)
      || (/^\s*[A-H]\s*(?:\n|$)/.test(s) && !(d.options ?? []).length);
  };
  const score = (d) => (isAnswerLike(d) ? -1000 : 0) + (d.options ?? []).length * 10 + Math.min(String(d.stem ?? '').length, 500);
  const groups = new Map();
  for (const d of rows) {
    const no = String(d.no ?? '').trim();
    const key = no ? `no:${no}` : `id:${d.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  let removed = 0;
  let kept = 0;
  for (const group of groups.values()) {
    group.sort((a, b) => score(b) - score(a));
    const exact = new Set();
    const hasQuestion = group.some((d) => !isAnswerLike(d));
    for (const d of group) {
      const key = draftKey(d) || `id:${d.id}`;
      const duplicate = exact.has(key) || (hasQuestion && isAnswerLike(d));
      if (duplicate) {
        await data.put('draft', { id: d.id, status: 'rejected', rejectReason: '重复草稿，自动合并', rejectedAt: Date.now() });
        removed++;
      } else {
        exact.add(key);
        kept++;
      }
    }
  }
  return { removed, kept };
}

export async function applyAnswerKey(answers = {}, options = {}) {
  const allRows = await list({ status: 'pending' });
  const scoped = Object.prototype.hasOwnProperty.call(options, 'batchId');
  const rows = scoped
    ? allRows.filter((d) => String(d.batchId ?? '') === String(options.batchId ?? ''))
    : allRows;
  const byNo = new Map();
  for (const d of rows) {
    const no = String(d.no ?? '');
    if (!no) continue;
    if (!byNo.has(no)) byNo.set(no, []);
    byNo.get(no).push(d);
  }
  let filled = 0;
  const failed = [];
  const ambiguous = new Set();
  const unmatched = [];
  for (const no of Object.keys(answers ?? {})) {
    if (!byNo.has(String(no))) unmatched.push(String(no));
  }
  for (const d of rows) {
    const no = String(d.no ?? '');
    const hits = byNo.get(no) ?? [];
    if (hits.length > 1) {
      if (answers[no]?.answer) ambiguous.add(no);
      continue;
    }
    const a = answers[no];
    if (!a?.answer) continue;
    try {
      const cur = await get(d.id);
      if (!cur) continue;
      const patch = {};
      if (!String(cur.answer ?? '').trim()) patch.answer = a.answer;
      if (!String(cur.solution ?? '').trim() && a.solution) patch.solution = a.solution;
      if (!Object.keys(patch).length) continue;
      await data.put('draft', { id: d.id, ...patch });
      filled++;
    } catch (error) {
      failed.push({
        id: d.id, no, stage: 'write-draft', code: error?.code ?? '',
        reason: error?.message ?? String(error),
      });
    }
  }
  return { filled, total: rows.length, ambiguous: [...ambiguous], unmatched, failed };
}

/** 删除草稿后清理不再是任何草稿/正式题目引用的材料记录；仍被引用的材料保留，不误删。 */
async function cleanupMaterials(ids = []) {
  const unique = [...new Set((ids ?? []).filter(Boolean).map(String))];
  const removed = [];
  const kept = [];
  const errors = [];
  for (const materialId of unique) {
    try {
      await data.hardDelete('material', materialId);
      removed.push(materialId);
    } catch (error) {
      if (['E_REFERENCED', 'E_REFERENCED_HIDDEN', 'E_NOT_FOUND', 'E_FORBIDDEN'].includes(error?.code)) {
        kept.push({ id: materialId, code: error.code });
      } else {
        errors.push({ id: materialId, message: error?.message ?? String(error) });
      }
    }
  }
  return { removed, kept, errors };
}

/** 撤销整批导入：只硬删本次新建、且仍是 pending 的草稿，已确认的不动；顺手清理无引用材料记录。 */
export async function removeDrafts(ids = []) {
  await me();
  let removed = 0;
  const materialIds = [];
  for (const id of ids) {
    const d = await get(id).catch(() => null);
    if (d && d.status === 'pending') {
      if (d.materialId) materialIds.push(d.materialId);
      await data.hardDelete('draft', id);
      removed++;
    }
  }
  const materials = materialIds.length ? await cleanupMaterials(materialIds) : { removed: [], kept: [], errors: [] };
  return {
    removed,
    materialsRemoved: materials.removed.length,
    materialsKept: materials.kept,
    ...(materials.errors.length ? { materialErrors: materials.errors } : {}),
  };
}

export async function reject(id, reason = '') {
  const d = await get(id);
  if (d.status !== 'pending') return { ok: true };
  await data.put('draft', { id, status: 'rejected', rejectReason: reason, rejectedAt: Date.now() });
  return { ok: true };
}

/** 清掉已处理的草稿（保留历史会越攒越多）；正式题目仍引用的材料记录不能被误删。 */
export async function clearDone() {
  const rows = await list({ status: 'all', limit: 100000 });
  const done = rows.filter((d) => d.status !== 'pending');
  const materialIds = [...new Set(done.map((d) => d.materialId).filter(Boolean))];
  let n = 0;
  for (const d of done) { await data.hardDelete('draft', d.id); n++; }
  const materials = materialIds.length ? await cleanupMaterials(materialIds) : { removed: [], kept: [], errors: [] };
  return {
    cleared: n,
    materialsRemoved: materials.removed.length,
    materialsKept: materials.kept,
    ...(materials.errors.length ? { materialErrors: materials.errors } : {}),
  };
}

export function describe() {
  return { id, label, batch, implemented: true };
}

/* ---------------- 材料题（1 拖 N） ---------------- */

/**
 * 把"当前这道 + 后面 N-1 道"合并成一道材料题。
 * body 是材料正文（默认取当前题的题干）；小题自己保留题干。
 */
export async function groupAsMaterial(draftId, { count = 3, body = '', title = '', kind = 'text' } = {}) {
  const me = await auth.session();
  if (!me) throw fail('E_AUTH', '请先登录');

  const all = await list({ status: 'pending' });
  const start = all.findIndex((d) => d.id === draftId);
  if (start < 0) throw fail('E_NOT_FOUND', '找不到这条草稿');

  const n = Math.max(1, Math.min(Number(count) || 1, all.length - start));
  const group = all.slice(start, start + n);

  const materialText = String(body || group[0].stem || '').trim();
  if (!materialText) throw fail('E_VALIDATION', '材料正文不能为空');

  const snapshots = group.map((d) => ({ ...d }));
  const { id: materialId } = await data.put('material', {
    kind,                                  // text | image | table
    title: title || '',
    body: materialText,
    subKind: '',                           // cloze | reading | ...
  });

  try {
    for (let i = 0; i < group.length; i++) {
      const d = group[i];
      await data.put('draft', {
        id: d.id,
        materialId,
        materialRole: i === 0 ? 'lead' : 'child',
        blankNo: i + 1,
      });
    }
  } catch (error) {
    // 材料关系必须整组成功：任一小题写入失败，就恢复整组草稿并清掉刚建的材料。
    const rollbackErrors = [];
    for (const snapshot of snapshots) {
      try {
        await data.put('draft', {
          ...snapshot,
          // data.put 会把旧记录与新对象合并；快照里原本不存在的字段不会自动删除。
          // 因此必须显式清空本次分组新增的材料关联，才能真正恢复到分组前状态。
          materialId: snapshot.materialId ?? null,
          materialRole: snapshot.materialRole ?? null,
          blankNo: snapshot.blankNo ?? null,
        });
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    try {
      await data.hardDelete('material', materialId);
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError);
    }
    if (rollbackErrors.length) {
      throw fail('E_MATERIAL_GROUP_ROLLBACK',
        '材料题关联过程中发生错误，自动恢复也未能全部完成；请先检查这组草稿，暂不要重复操作',
        { cause: error, rollbackErrors });
    }
    throw error;
  }

  return { materialId, count: group.length };
}

/** 拆开：把材料题还原成普通题 */
export async function ungroupMaterial(draftId) {
  const d = await get(draftId);
  if (!d.materialId) return { ok: true, changed: 0 };
  const all = await list({ status: 'all' });
  const same = all.filter((x) => x.materialId === d.materialId);
  for (const x of same) {
    await data.put('draft', { id: x.id, materialId: null, materialRole: null, blankNo: null });
  }
  return { ok: true, changed: same.length };
}

/** 取材料（题库/校对显示用） */
export async function materialOf(materialId) {
  if (!materialId) return null;
  return data.get('material', materialId).catch(() => null);
}
