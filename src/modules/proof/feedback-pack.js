// 错例包：只把老师真正改过的草稿导出为 JSON，不上传、不改真值。
// 供 tools/eval/feedback-import 转成候选集；字段名保持稳定，后续加版本号。
export const FEEDBACK_FORMAT = 'tiku-feedback-v1';

function safeArr(v) { return Array.isArray(v) ? v : []; }
function firstChange(d, field) {
  return safeArr(d.change_log).find((x) => x && x.field === field) ?? null;
}

export function buildFeedbackPack(drafts = [], { exportedAt = new Date().toISOString(), appVersion = '' } = {}) {
  const changed = safeArr(drafts).filter((d) => safeArr(d.change_log).length > 0);
  return {
    format: FEEDBACK_FORMAT,
    exportedAt,
    appVersion,
    count: changed.length,
    cases: changed.map((d) => ({
      id: d.id,
      no: String(d.no ?? ''),
      sourceFile: String(d.sourceFileName || d.source_file || d.sourceDocId || ''),
      page: Number(d.page ?? d.sourceCropPage ?? 0) || null,
      bbox: Array.isArray(d.bbox) ? d.bbox.slice(0, 4) : null,
      sourceText: String(d.sourceText ?? ''),
      ocrModel: String(d.ocrModel || d.ocr_model || ''),
      rulesVersion: String(d.rulesVersion || ''),
      changeLog: safeArr(d.change_log).map((x) => ({
        field: String(x.field || ''),
        before: x.before ?? '',
        after: x.after ?? '',
        reason: String(x.reason || x.code || ''),
        at: x.at ?? null,
        by: x.by ?? '',
      })),
      // 便于人工快速看「这条为什么进包」，不替代原文。
      firstChange: firstChange(d, 'stem') || firstChange(d, 'answer') || firstChange(d, 'optionsText') || firstChange(d, 'type') || null,
    })),
  };
}

export function feedbackPackText(pack) {
  return JSON.stringify(pack, null, 2);
}
