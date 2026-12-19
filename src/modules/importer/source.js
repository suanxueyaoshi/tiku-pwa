// 统一文档来源：题目录入和讲义导入共用“文件 → 解析结果”。
import { parseDocx } from '../parser/index.js';
import { parsePdf } from '../parser/pdf.js';
import { makeDocument } from './document.js';
import { scoreText } from './quality.js';

export async function openSource(fileName, bytes, { pdfTables = false, pdfVectors = false, pdfForms = false } = {}) {
  const name = String(fileName ?? '').toLowerCase();
  const isPdf = name.endsWith('.pdf') || (bytes?.[0] === 0x25 && bytes?.[1] === 0x50);
  const isDocx = name.endsWith('.docx') || (bytes?.[0] === 0x50 && bytes?.[1] === 0x4b);
  if (!isPdf && !isDocx) throw Object.assign(new Error('只支持 .docx / .pdf 文字层文件'), { code: 'E_TYPE' });

  if (isPdf) {
    const doc = await parsePdf(bytes, { tables: pdfTables, vectors: pdfVectors, forms: pdfForms });
    const quality = makeDocument({ sourceType: 'pdf', text: doc.text, pages: doc.pages, images: doc.images ?? [], tables: doc.tableImages ?? [] }).quality;
    return {
      kind: 'pdf', doc, text: doc.text, images: doc.images ?? [], tables: doc.tables ?? [],
      tableImages: doc.tableImages ?? [], pageStarts: doc.pageStarts ?? [], pages: doc.pages,
      hasText: doc.hasText, quality,
    };
  }

  const doc = await parseDocx(bytes);
  const quality = makeDocument({ sourceType: 'docx', text: doc.text, pages: 1, images: doc.images ?? [], tables: doc.tables ?? [] }).quality;
  return {
    kind: 'docx', doc, text: doc.text, images: doc.images ?? [], tables: doc.tables ?? [],
    pageStarts: [], pages: 1, hasText: doc.text.trim().length > 0, quality,
  };
}

