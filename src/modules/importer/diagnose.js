// 导入前诊断：只读元数据，不入库、不改识别；给老师一个“这份卷会怎么走”的预期。
// 纯函数，Node 可测；PDF 的 pdfMode 来自 probePdfMode（文字层/页数）。
export const DIAGNOSIS_VERSION = 2;

const IMAGE_EXT = /\.(png|jpe?g|webp|bmp)$/i;
const WORD_EXT = /\.(docx?|doc)$/i;
const MD_EXT = /\.(md|markdown)$/i;

export function diagnoseInput({ fileName = '', size = 0, pdfMode = null } = {}) {
  const name = String(fileName || '');
  const isPdf = /\.pdf$/i.test(name);
  const isImage = IMAGE_EXT.test(name);
  const isWord = WORD_EXT.test(name);
  const isMd = MD_EXT.test(name);
  const pages = Math.max(1, Number(pdfMode?.pages) || (isImage ? 1 : 0));
  const asImage = Boolean(pdfMode?.asImage);
  const type = isPdf ? (asImage ? 'scan' : 'pdf-text') : isImage ? 'image' : isWord ? 'word' : isMd ? 'md' : 'unknown';
  const label = type === 'scan' ? '扫描件' : type === 'pdf-text' ? '文字版 PDF' : type === 'image' ? '图片' : type === 'word' ? 'Word' : type === 'md' ? 'Markdown' : '未知文件';
  const route = type === 'scan' ? '整页识别' : type === 'pdf-text' ? '本地抽文字' : type === 'image' ? '单页识别' : type === 'word' ? '本地解析' : type === 'md' ? '本地解析' : '先校验文件';
  const risks = [];
  if (type === 'md') risks.push('MD 是纯文字：公式保留原文，图片若是外链抓不到、要手动补');
  if (type === 'scan') risks.push('扫描件：公式、表格、双栏可能需要人工复核');
  if (type === 'image') risks.push('图片：倾斜/手写/模糊会影响切题，建议先看原图');
  if (isPdf && Number(pdfMode?.pages) > 20) risks.push(`共 ${pdfMode.pages} 页，建议先试前 3 页`);
  if (isPdf && pdfMode?.level === 'poor') risks.push('PDF 文字层质量差，可能改走整页识别');
  if (!isPdf && !isImage && !isWord && !isMd) risks.push('暂不支持的文件类型');
  return {
    version: DIAGNOSIS_VERSION,
    type, label, route, pages,
    sizeMB: Number((Number(size) / 1024 / 1024).toFixed(1)),
    asImage,
    reason: String(pdfMode?.reason || ''),
    risks,
  };
}

export function diagnosisLine(d = {}) {
  return [d.label, d.pages ? `${d.pages} 页` : '', d.route, ...(d.risks || [])].filter(Boolean).join(' · ');
}
