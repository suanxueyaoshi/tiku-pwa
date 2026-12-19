// 统一文档中间层：Word / PDF / 图片先变成同一种结构，再切题。
// 现在只做“规范化 + 保留来源”，不强行重写已有切题器。
import { scoreText } from './quality.js';

export function makeDocument({
  sourceType = 'unknown',
  title = '',
  text = '',
  pages = 1,
  images = [],
  tables = [],
  formulas = 0,
  answers = {},
  warnings = [],
  hasTextLayer = true,
} = {}) {
  const lines = String(text ?? '').split(/\r?\n/);
  const blocks = [];
  let lineNo = 0;
  for (const line of lines) {
    lineNo += 1;
    const t = line.trim();
    if (!t) continue;
    if (/^\[\[TBL:\d+\]\]/.test(t)) {
      blocks.push({ type: 'table', text: t, page: 1, line: lineNo });
      continue;
    }
    blocks.push({ type: 'paragraph', text: t, page: 1, line: lineNo });
  }
  return {
    sourceType,
    title,
    text: String(text ?? ''),
    pages,
    images,
    tables,
    formulas,
    answers,
    warnings: [...warnings],
    blocks,
    quality: scoreText(text, { pages, images: images.length, tables: tables.length, formulas, hasTextLayer }),
  };
}

export function documentStats(doc) {
  return {
    sourceType: doc?.sourceType,
    pages: doc?.pages ?? 1,
    blocks: doc?.blocks?.length ?? 0,
    images: doc?.images?.length ?? 0,
    tables: doc?.tables?.length ?? 0,
    formulas: doc?.formulas ?? 0,
    quality: doc?.quality?.score ?? 0,
    level: doc?.quality?.level ?? 'unknown',
  };
}
