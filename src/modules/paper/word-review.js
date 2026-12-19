// 讲评页「按图切题」按钮的 Word 分支：按题号把 Word 切成一道道题，直接生成讲评卷。
// 与 PDF/图片的「按图切」（从页图按坐标裁像素）是两条链路：Word 没有页图，
// 走的是"按题号切文字 + 公式 + 原图快照"，题干/公式/表格都能在讲评页渲染。
// 铁律：这里只出草稿候选（草稿进校对队列），绝不写正式题库；不入 OCR、不联网。
import * as importer from '../importer/index.js';
import * as proof from '../proof/index.js';

/**
 * Word 字节 → 讲评卷 items。
 * 复用导入页那套按题号切题（importDocx），再按本次 batchId 把草稿取回——
 * 只认这一批，绝把校对队列里别的草稿混进讲评卷。
 * @returns {{ items: Array, title: string, batchId: string, warnings: string[], parsed: number }}
 */
export async function wordToReviewItems(bytes, { fileName = '', subject = 'auto' } = {}) {
  const imported = await importer.importDocx(bytes, {
    source: '讲评按题号切题',
    fileName,
    subject,
  });
  const batchId = imported.batchId;
  if (!batchId) throw new Error('这次切题没能拿到批次标记');

  const drafts = (await proof.list({ status: 'pending' }))
    .filter((d) => d.batchId === batchId)
    .sort((a, b) => (Number(a.no) || 0) - (Number(b.no) || 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
  if (!drafts.length) throw new Error('这份 Word 没按题号切出题目（检查题号是不是在行首）');

  const items = drafts.map((d, i) => {
    const qid = `review_word_${batchId}_${i}`;
    // 草稿没有 parts（入库时才生成），这里现造一个只供讲评显示：答案/解析/分值都从草稿读。
    // 图可能在题干、选项、表格单元格里；前两类要并进 images 才能在讲评页显示。
    // 表格图走 tables[].cellImages，由卷面渲染器自己画，不在这里重复塞。
    const images = [...new Set([
      ...(d.images ?? []),
      ...(d.stemImages ?? []),
      ...(d.optionImages ?? []).flat(),
    ])].filter(Boolean);
    return {
      questionId: qid,
      score: Number(d.score) > 0 ? Number(d.score) : 5,
      order: i + 1,
      question: {
        id: qid,
        kind: 'text',
        stem: d.stem ?? '',
        options: d.options ?? [],
        tables: d.tables ?? [],
        images,
        parts: [{ answer: d.answer ?? '', solution: d.solution ?? '', score: Number(d.score) > 0 ? Number(d.score) : 5 }],
      },
    };
  });

  return {
    items,
    title: imported.title || String(fileName || '').replace(/\.[^.]+$/, '') || 'Word 讲评卷',
    batchId,
    warnings: imported.warnings ?? [],
    parsed: items.length,
  };
}
