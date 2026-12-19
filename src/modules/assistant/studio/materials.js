// AI 工作台 · ④ 材料直接变题：一段文字 / PDF / 图片 → 题目草稿（进「待校对」）
// 走的是产品既有录题管线（splitPaper + createDrafts / importFile），不另造一套切题器。
// 铁律：原卷自带的答案可回填；AI 不替老师写答案，缺答案的题留空、标待校对。
import * as importer from '../../importer/index.js';

/** 预览：只切题不入库，让老师先看看切得对不对（纯函数包装）。 */
export function previewText(rawText, { subject = 'auto' } = {}) {
  const text = String(rawText ?? '').trim();
  if (text.length < 8) return { questions: [], warnings: ['文字太短，先粘贴一段带题号的题目（1. 2. 3.）'] };
  const r = importer.splitPaper(text, { subject });
  return {
    title: r.title ?? '',
    questions: (r.questions ?? []).map((q, i) => ({
      no: q.no ?? i + 1,
      stem: String(q.stem ?? '').slice(0, 160),
      type: q.type ?? '',
      hasAnswer: Boolean(q.answer || q.solution),
    })),
    subject: r.subject ?? subject,
    warnings: r.warnings ?? [],
  };
}

/** 一段文字 → 题目草稿（写 draft store，去「待校对」逐题确认后才会进题库）。 */
export async function fromText(rawText, { subject = 'auto', source = 'AI 工作台 · 粘贴材料' } = {}) {
  const text = String(rawText ?? '').trim();
  if (text.length < 8) { const e = new Error('先粘贴一段带题号的题目'); e.code = 'E_EMPTY'; throw e; }
  const r = await importer.createDrafts(text, { source, subject, mode: 'rule' });
  return {
    title: r.title ?? '',
    created: r.created ?? 0,
    parsed: r.parsed ?? (r.questions ?? []).length,
    answered: r.answers ?? 0,
    warnings: r.warnings ?? [],
    kind: 'text',
    note: '已进「待校对」：逐题确认后才会入库；没读到答案的题答案留空，需要老师补。',
  };
}

/** 文件 → 题目草稿：docx / doc / 有文字层 pdf / 图片都走产品既有总入口。 */
export async function fromFile(fileName, bytes, { subject = 'auto', onProgress = null } = {}) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  const opts = {
    subject,
    manualFallback: true,     // 扫描 PDF 保留原图，交给老师手动补录，不静默吞掉
    ocrBadPages: true,        // 文字层质量差的页自动转 OCR
    ...(onProgress ? { onProgress } : {}),
  };
  const r = await importer.importFile(fileName, u8, opts);
  const created = Number(r.created ?? r.questions ?? 0) || 0;
  const warnings = [...(r.warnings ?? [])];
  if (r.kind === 'pdf-manual' || r.manual) warnings.push('这是扫描件，没读到文字层：已留原图，请改用图片识别或手动补录。');
  return {
    title: r.title ?? String(fileName ?? '材料'),
    created,
    parsed: Number(r.parsed ?? r.questions ?? 0) || 0,
    answered: Number(r.answered ?? r.answers ?? 0) || 0,
    kind: r.kind ?? 'file',
    warnings,
    note: '已进「待校对」：逐题确认后才会入库；AI 不会替你写答案。',
  };
}

/** 给界面用的格式说明（大白话） */
export const FILE_HINT = '支持 .docx / .doc / .pdf（有文字层）/ .md / 图片 png、jpg；扫描版 PDF 会保留原图让老师手动补录，MD 里的外链图抓不到会提示补图。';
export const TEXT_HINT = '直接粘贴一段卷子文字，题号写在行首（1. 2. 3.）。卷末有「参考答案」会自动对回去；没有的答案留空。';
