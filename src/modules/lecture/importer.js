// 讲义初加工：文字层 Word 按“章 / 编号知识点 / 注意 / 总结 / 例题 / 表格 / 图片”切成讲义块。
// 纯规则，不接模型；图片/表格素材处理与题目录入共用 importer/assets.js。
import { openSource } from '../importer/source.js';
import { refineImageBlocks, splitAssetMarkers } from '../importer/assets.js';

const CHAPTER = /^第\s*([一二三四五六七八九十百\d]+)\s*章\s*(.*)$/;
const SECTION = /^第\s*([一二三四五六七八九十百\d]+)\s*节\s*(.*)$/;
const NUMBERED = /^\s*(\d{1,2})\s*[.．、]\s*(.+)$/;
const TIP = /^【注意】|^注意\s*[:：]?/;
const SUMMARY = /^总结\s*[:：]?/;
const EXAMPLE = /^例\s*\d*|^例题/;

const clean = (s) => String(s ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

export async function parseLectureFile(fileName, bytes, { title = '', pdfTables = true } = {}) {
  const src = await openSource(fileName, bytes, { pdfTables });
  return splitLectureSource(src, { title: title || String(fileName ?? '').replace(/\.[^.]+$/, '') });
}

async function splitLectureSource(doc, { title = '' } = {}) {
  const raw = String(doc.text ?? '').replace(/\r/g, '').split('\n').map(clean);
  const freq = new Map();
  for (const line of raw) if (line && line.length < 60) freq.set(line, (freq.get(line) ?? 0) + 1);
  const isNoise = (s) => /免费咨询|加微信|VX[:：]|第\s*\d+\s*页|共\s*\d+\s*页/.test(s)
    || (s.length < 30 && (freq.get(s) ?? 0) >= 3 && /春考数学总复习|数学总复习/.test(s));

  const lines = raw.filter((s) => {
    if (!s) return false;
    if (isNoise(s)) return false;
    return true;
  });

  let blocks = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    const text = current.text.map(clean).filter(Boolean).join('\n').trim();
    if (text) {
      delete current.text;
      blocks.push({ ...current, text });
    }
    current = null;
  };
  const push = (b) => { flush(); blocks.push(b); };

  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i];
    // 先把表格/图片占位符拿出来，保持它们原来的前后位置
    const { text: rawText, images: imageHits, tables: tableHits } = splitAssetMarkers(line);
    line = clean(rawText);
    for (const idx of imageHits) {
      const im = doc.images?.[idx];
      const dataUrl = typeof im === 'string' ? im : im?.dataUrl;
      if (dataUrl) push({ type: 'image', dataUrl, caption: typeof im === 'string' ? '' : (im.name ?? '') });
    }
    for (const idx of tableHits) {
      const tb = doc.tables?.[idx];
      if (tb?.rows?.length) push({ type: 'table', rows: tb.rows, spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows });
    }
    if (!line) continue;

    const chapter = CHAPTER.exec(line);
    if (chapter) {
      let name = clean(chapter[2]);
      if (!name && lines[i + 1] && !CHAPTER.test(lines[i + 1]) && !SECTION.test(lines[i + 1]) && !NUMBERED.test(lines[i + 1]) && lines[i + 1].length <= 50) {
        name = lines[i + 1]; i += 1;
      }
      push({ type: 'heading', text: `第${chapter[1]}章${name ? ` ${name}` : ''}` });
      continue;
    }

    const section = SECTION.exec(line);
    if (section) {
      let name = clean(section[2]);
      if (!name && lines[i + 1] && lines[i + 1].length <= 50 && !NUMBERED.test(lines[i + 1])) { name = lines[i + 1]; i += 1; }
      push({ type: 'heading', text: `第${section[1]}节${name ? ` ${name}` : ''}` });
      continue;
    }

    if (TIP.test(line)) {
      flush();
      current = { type: 'tip', text: [clean(line.replace(TIP, ''))] };
      continue;
    }
    if (SUMMARY.test(line)) {
      flush();
      current = { type: 'summary', text: [clean(line.replace(SUMMARY, ''))] };
      continue;
    }
    if (EXAMPLE.test(line)) {
      push({ type: 'material', title: '例题', text: line });
      continue;
    }

    const n = NUMBERED.exec(line);
    if (n) {
      const body = clean(n[2]);
      const cut = body.search(/[：:]/);
      const titleText = cut > 0 ? body.slice(0, cut).trim() : body;
      const rest = cut > 0 ? body.slice(cut + 1).trim() : '';
      flush();
      current = { type: 'knowledge', title: `${n[1]}. ${titleText}`, text: rest ? [rest] : [] };
      continue;
    }

    if (!current) current = { type: 'text', text: [] };
    current.text.push(line);
  }
  flush();

  const docTitle = clean(title || lines[0] || '导入讲义');
  if (blocks[0]?.type === 'text' && blocks[0].text.trim() === docTitle) blocks.shift();
  blocks = await refineImageBlocks(blocks);

  const stats = {
    chapters: blocks.filter((b) => b.type === 'heading' && /^第.+章/.test(b.text)).length,
    sections: blocks.filter((b) => b.type === 'heading' && /^第.+节/.test(b.text)).length,
    knowledge: blocks.filter((b) => b.type === 'knowledge').length,
    tips: blocks.filter((b) => b.type === 'tip').length,
    summaries: blocks.filter((b) => b.type === 'summary').length,
    examples: blocks.filter((b) => b.type === 'material' && b.title === '例题').length,
    tables: blocks.filter((b) => b.type === 'table').length,
    images: blocks.filter((b) => b.type === 'image').length,
    total: blocks.length,
  };
  const warnings = [];
  if (!stats.chapters) warnings.push('没识别到“第X章”，可能不是讲义结构');
  if (!stats.knowledge) warnings.push('没识别到“1. 知识点”这种编号内容');
  if (stats.total > 400) warnings.push('切出的块太多，建议先在预览里删掉无关段落');
  if (stats.tables && !stats.knowledge) warnings.push('表格较多但知识卡较少，可能需要手动归位');

  return {
    title: clean(title || lines[0] || '导入讲义'),
    blocks,
    stats,
    warnings,
  };
}
