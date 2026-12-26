// 入库审批闸门（P0-1 / P1-1）
// ---------------------------------------------------------------------------
// 铁律：草稿 → 题库不是「人看过了」就算，是「证据够了 + 人确认了」才算。
//   · 硬阻断（blocker）：连原件凭证都没有，无法回指 → 一律不许入库。
//   · 软提醒（warning）：有可疑但证据还在 → 允许，但要老师二次确认；
//                        强行入库必须写原因，并留下 audit 记录。
//
// 关于「缺 sourceCrop 就硬拦」的取舍（2026-12-10）：
//   草稿的 sourceCrop 是**校对页按需现切**的（ensureSourceCrop），导入时多数为空。
//   文字层 PDF 有 sourceDocId（原件在库、可回指），图片有 data:image 原图。
//   若按字面「缺 sourceCrop 就拦」，会把所有正常导入全拦死——那不是闸门，是断路。
//   所以硬阻断只认「连原件凭证都没有」：sourceDocId / sourceCrop / data:image 全无。
//   有原件但缺预切图 → 软提醒「入库后仍可从原文件回指」，不误伤。
// ---------------------------------------------------------------------------
import { integrityIssues } from './integrity.js';
import { auditDraft } from './audit.js';
import { fieldConfidence } from './confidence.js';
import { THRESHOLDS as T } from '../parser/thresholds.js';
import { sourceMappingOf } from './source-mapping.js';

export const APPROVAL_VERSION = 1;

const SOURCE_KINDS = ['pdf', 'image', 'docx', 'md', 'json', 'paste'];
const str = (v) => String(v ?? '').trim();
const hasDataImage = (d) => [d?.sourceCrop, ...(Array.isArray(d?.images) ? d.images : [])]
  .some((x) => typeof x === 'string' && x.startsWith('data:image/'));

/** 从草稿推断来源类型。老数据没有 sourceKind 字段时从 source 描述兜底。 */
export function sourceKindOf(d = {}) {
  const explicit = str(d.sourceKind);
  if (SOURCE_KINDS.includes(explicit)) return explicit;
  const src = str(d.source || d.sourceFileName || d.kind);
  if (/PDF\s*图片|扫描/.test(src)) return 'image';
  if (/PDF/.test(src)) return 'pdf';
  if (/图片|拍照/.test(src)) return 'image';
  if (/Word|docx|\.doc/i.test(src)) return 'docx';
  if (/Markdown|\.md/i.test(src)) return 'md';
  if (/JSON|题卡|OCR/i.test(src)) return 'json';
  return 'paste';
}

/** 拼装 P1-1 的 sourceRef 结构（纯函数，不写库） */
export function sourceRefOf(d = {}) {
  const bbox = Array.isArray(d.bbox) ? d.bbox : null;
  const sourceDocId = str(d.sourceDocId);
  const sourceCrop = str(d.sourceCrop);
  const kind = sourceKindOf(d);
  // complete 只认「原页凭证」本身；bbox 常为空（OCR 没给就不能瞎编），
  // 所以 bbox 缺失不判 complete=false——否则文字层 PDF 全线被误伤。
  const complete = Boolean(sourceDocId || sourceCrop || hasDataImage(d));
  return {
    sourceDocId,
    sourceKind: kind,
    page: d.page ?? null,
    pageEnd: d.pageEnd ?? d.page ?? null,
    bbox,
    sourceCrop,
    hasOriginalImage: hasDataImage(d),
    complete,
  };
}

const blocker = (code, msg) => ({ code, msg, level: 'blocker' });
const warning = (code, msg) => ({ code, msg, level: 'warning' });

/**
 * 评估一道草稿能不能入库。
 * @returns {{sourceKind:string, sourceRef:object, sourceOk:boolean,
 *            blockers:Array, warnings:Array, riskScore:number,
 *            needsConfirm:boolean, approval:object}}
 */
export function evaluateApproval(d = {}, { lowConfidence = T.review.lowConfidence ?? 70 } = {}) {
  const ref = sourceRefOf(d);
  const mapping = sourceMappingOf(d);
  const blockers = [];
  const warnings = [];
  const text = `${d.stem ?? ''}${(d.options ?? []).join('')}${d.answer ?? ''}${d.solution ?? ''}`;

  // ---- 硬阻断：只有「连原件都没有」才拦 ----
  if ((ref.sourceKind === 'pdf' || ref.sourceKind === 'image') && !ref.complete) {
    blockers.push(blocker('SOURCE_MISSING', '这道题来自 PDF/图片，但没有原页证据（原件文件、原页切图、原图都没有），不能入库'));
  }

  // ---- 软提醒 ----
  // 原件存在不等于题目位置已经确认；自动切图也不能冒充老师核对。
  if (mapping.state === 'pending') {
    warnings.push(warning('SOURCE_LOCATION_PENDING', '原始文件已保存，但这道题对应的原卷页码/位置尚未由老师确认'));
  } else if (mapping.state === 'automatic') {
    warnings.push(warning('SOURCE_LOCATION_REVIEW', '系统已自动找到原卷位置，但尚未由老师确认；请核对题目与原页是否一一对应'));
  }

  if ((ref.sourceKind === 'pdf' || ref.sourceKind === 'image') && ref.complete && !ref.sourceCrop && !ref.hasOriginalImage) {
    warnings.push(warning('SOURCE_INCOMPLETE', '原件在库里可回指，但这题没有预切的原页图；入库后可在题库里点「看原页」核对'));
  }
  const issues = integrityIssues(d);
  for (const it of issues) {
    const code = it.code === 'cross' ? 'CROSS_QUESTION'
      : it.code === 'tail' ? 'BROKEN_TAIL'
        : it.code === 'formula' ? 'FORMULA_UNCLOSED'
          : it.code === 'repeat' ? 'DUP_PARAGRAPH'
            : it.code === 'empty' ? 'EMPTY_STEM' : 'INTEGRITY';
    warnings.push(warning(code, it.msg));
  }
  if (Number(d.mathFailed) > 0) {
    warnings.push(warning('MATH_FAILED', `有 ${d.mathFailed} 处公式渲染不出来，请对着原页核一下`));
  }
  if (d.formulaPending && !(Number(d.mathFailed) > 0)) {
    warnings.push(warning('FORMULA_IMAGE_PENDING', '原卷公式仍以图片或占位保留，入库前请对照原页核实'));
  }
  if (d.imagePending) {
    warnings.push(warning('IMAGE_PENDING', '原卷题图未完整显示或挂载，入库前请对照原页核实'));
  }
  if (d.figureConflict) {
    const detail = Array.isArray(d.figureConflictDetails) ? d.figureConflictDetails[0] : null;
    const candidates = detail?.candidateNos?.length ? `（候选题 ${detail.candidateNos.join('、')}）` : '';
    const page = Number(detail?.page) > 0 ? `，原页第 ${detail.page} 页` : '';
    warnings.push(warning('IMAGE_CONFLICT', `题图归属不唯一${candidates}${page}；图片没有挂到任何候选题，请打开原页人工确认`));
  }
  // 将明确的公式、图片、解析错位升级为入库确认；
  // 「原文数字漂移」目前会把题号/分值也算作缺失数字，只保留在校对提示，不单独拦入库。
  const auditedMessages = new Set(warnings.map((w) => w.msg));
  for (const issue of auditDraft(d)) {
    const contentRisk = ['formula', 'image', 'solution'].includes(issue.cat);
    if (contentRisk && !auditedMessages.has(issue.msg)) {
      warnings.push(warning('CONTENT_AUDIT', issue.msg));
      auditedMessages.add(issue.msg);
    }
  }
  // 低可信度必须进入人工确认闸门，不能只用于排序。
  // 机器置信度缺失时，不把「答案尚未导入」当作识别失败；仅按题干和选项结构评估。
  // 选择题缺选项仍会显著降分；答案缺失由 auditDraft 的独立提醒处理。
  const hasSuppliedConfidence = d.confidence !== undefined && d.confidence !== null && d.confidence !== ''
    && Number.isFinite(Number(d.confidence));
  const suppliedConfidence = hasSuppliedConfidence ? Number(d.confidence) : null;
  const fields = fieldConfidence(d);
  // 选择题没有任何选项属于结构性缺失，不能依赖加权分数（完整题干会把分数抬到阈值边界）。
  const missingChoiceOptions = ['choice', 'multi'].includes(String(d.type || '').toLowerCase())
    && (!Array.isArray(d.options) || d.options.filter((x) => String(x ?? '').trim()).length === 0);
  if (missingChoiceOptions) {
    warnings.push(warning('CHOICE_OPTIONS_MISSING', '选择题没有识别到任何选项；请对照原卷补齐选项后再入库'));
  }
  const measuredConfidence = Math.round(fields.stem * 0.625 + fields.options * 0.375);
  const effectiveConfidence = suppliedConfidence == null
    ? measuredConfidence
    : Math.min(suppliedConfidence, measuredConfidence);
  const lowConf = effectiveConfidence < lowConfidence;
  if (lowConf) {
    warnings.push(warning('LOW_CONFIDENCE', `综合可信度 ${Math.round(effectiveConfidence)}，低于 ${lowConfidence}；请对照原卷检查题干、选项和答案后再入库`));
  }
  const noNumber = !str(d.no);

  // ---- 风险分：校对台「异常优先」用同一套分，保证闸门和排序口径一致 ----
  const has = (...codes) => warnings.some((w) => w.code === codes[0] || codes.slice(1).includes(w.code));
  let riskScore = blockers.length * 100
    + (has('FORMULA_UNCLOSED') ? 30 : 0)
    + (has('CROSS_QUESTION', 'BROKEN_TAIL', 'DUP_PARAGRAPH') ? 25 : 0)
    + (has('SOURCE_INCOMPLETE') ? 40 : 0)
    + (has('FORMULA_IMAGE_PENDING', 'IMAGE_PENDING', 'IMAGE_CONFLICT') ? 35 : 0)
    + (lowConf ? 20 : 0)
    + (missingChoiceOptions ? 25 : 0)
    + (d.flagged ? 15 : 0);
  if (noNumber) riskScore += 5;   // 缺题号只影响排序，不拦入库

  const approval = {
    version: APPROVAL_VERSION,
    sourceKind: ref.sourceKind,
    sourceOk: ref.complete,
    sourceMappingState: mapping.state,
    blockers: blockers.map((x) => x.code),
    warnings: warnings.map((x) => x.code),
    forced: false,
    reason: '',
    checkedAt: Date.now(),
  };
  return {
    sourceKind: ref.sourceKind,
    sourceRef: ref,
    sourceOk: ref.complete,
    blockers,
    warnings,
    riskScore,
    // 机器不能自动放行：硬阻断要补证据，软提醒要二次确认，都算需要人介入。
    needsConfirm: blockers.length > 0 || warnings.length > 0,
    approval,
  };
}

/** 只取风险分（校对台排序用），不跑完整评估 */
export function riskScoreOf(d = {}) {
  return evaluateApproval(d).riskScore;
}

/** 老师强制入库时补齐 approval：必须给原因，否则不许强制 */
export function forcedApproval(base, reason = '') {
  const why = str(reason);
  if (!why) throw Object.assign(new Error('强制入库必须填写原因'), { code: 'E_REASON_REQUIRED' });
  return {
    ...(base ?? {}),
    version: APPROVAL_VERSION,
    forced: true,
    reason: why.slice(0, 400),
    checkedAt: Date.now(),
  };
}
