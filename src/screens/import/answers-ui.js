// 答案页解析（从 import.js 拆出，纯函数好测）
import * as importer from '../../modules/importer/index.js';
import { parseAnswerText } from '../../modules/importer/answers.js';

function answerConfidence(answer, { ocr = false } = {}) {
  const s = String(answer ?? '').trim();
  let c = ocr ? 85 : 96;
  if (!s) c = 0;
  else if (s.length > 60) c -= 18;
  else if (s.length > 30) c -= 8;
  if (/[�□?？]/.test(s)) c -= 20;
  if (!/[0-9A-Ha-h\u4e00-\u9fa5]/.test(s)) c -= 20;
  return Math.max(0, Math.min(100, c));
}

function answerRow(no, answer, { page = null, ocr = false } = {}) {
  return { no: String(no), answer: String(answer ?? '').trim(), page, confidence: answerConfidence(answer, { ocr }) };
}

/**
 * OCR 出来的答案页文本 → [{no, answer}]。
 * 关键：必须用 splitAnswerKey（强解析器），它支持一行四组区间
 *   「1-5 ADCBC 6-10 ADBCB 11-15 CBABC 16-20 ADBDA」
 * 老 parseAnswerText 的区间正则是 ^...$ 整行匹配，多一组就返回 0 条 —— 2022 山东春考真题
 * 的答案页正是这种格式，之前扫描件导入答案一条都读不到。
 * splitAnswerKey 万一没认出来（比如纯口语化写法），再退回 parseAnswerText 兜底。
 */
export async function parseOcrAnswerText(text) {
  const raw = String(text ?? '');
  const { splitAnswerKey } = await import('../../modules/importer/answer-split.js');
  const { parseAnswerText } = await import('../../modules/importer/answers.js');
  const { answers } = splitAnswerKey(raw);
  const pairs = Object.entries(answers ?? {})
    .map(([no, rec]) => ({ no: String(no), answer: String(rec?.answer ?? rec ?? '').trim() }))
    // 题号 0 几乎都是解答里的小数（「0.01」被抓成第 0 题），丢掉比错填好。
    .filter((x) => x.answer && Number(x.no) >= 1);
  if (pairs.length) return pairs;
  return parseAnswerText(raw).pairs.filter((x) => Number(x.no) >= 1);
}

export async function answerDataFromPdf(bytes) {
  const { parsePdf } = await import('../../modules/parser/pdf.js');
  const p = await parsePdf(bytes);
  const map = new Map();
  const add = (no, answer) => {
    const n = String(no ?? '').replace(/[^\d]/g, '');
    const a = String(answer ?? '').trim();
    if (n && a) map.set(n, answerRow(n, a, { ocr: false }));
  };
  for (const [no, rec] of Object.entries(importer.splitAnswerKey(p.text).answers ?? {})) add(no, rec.answer);
  const lines = String(p.text).split(/\r?\n/).map((x) => x.trim());
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const rangeRe = /(\d{1,3})\s*[-—~～至]\s*(\d{1,3})\s*[:：]?\s*([A-H][A-H\s,，]*)?/g;
    for (const range of line.matchAll(rangeRe)) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      let raw = (range[3] ?? '').replace(/[\s,，]/g, '');
      if (!raw) raw = (lines[i + 1] ?? '').match(/^[A-H][A-H\s,，]{1,80}$/)?.[0]?.replace(/[\s,，]/g, '') ?? '';
      if (to >= from && to - from < 60 && raw.length) {
        raw.split('').forEach((ch, k) => { if (from + k <= to) add(from + k, ch); });
      }
    }
    const fill = /^(\d{1,3})\s*[:：]\s*(.+)$/.exec(line);
    if (fill && !/^[A-H]$/.test(fill[2].trim()) && !/^(解|分析|证明)/.test(fill[2].trim())) add(fill[1], fill[2]);
  }
  if (map.size) return { pairs: [...map.values()], images: [], pages: 0, mode: 'text' };

  // 没有文字层：按页 OCR，再按同一套“题号+答案”规则解析
  const { renderPdfPages } = await import('../../modules/parser/pdf.js');
  const { ocrPageSmart } = await import('../../modules/importer/route.js');
  const { detectTextBands, lineBoxesFor, findAnswerLine, imageSizeOf, normalizeBox } = await import('../../modules/ocr/lines.js');
  const pages = await renderPdfPages(bytes, { scale: 2, maxPages: 20 });
  const pairs = new Map();
  for (let i = 0; i < pages.length; i += 1) {
    const r = await ocrPageSmart(pages[i], { onProgress: () => {} }).catch(() => ({ text: '', lines: [] }));
    const parsed = { pairs: await parseOcrAnswerText(r.text ?? '') };
    const exact = (r.lines ?? []).filter((l) => l.box?.length >= 4);
    const size = exact.length ? await imageSizeOf(pages[i]) : null;
    const bands = exact.length ? [] : await detectTextBands(pages[i]);
    const exactText = exact.map((l) => l.text ?? '').join('\n');
    const boxes = exact.length
      ? exact.map((l) => normalizeBox(l.box, size?.w, size?.h))
      : lineBoxesFor(r.text ?? '', bands);
    for (const x of parsed.pairs) {
      if (pairs.has(x.no)) continue;
      const line = findAnswerLine(exact.length ? exactText : (r.text ?? ''), x.no, x.answer);
      const box = line >= 0 ? boxes[line] : null;
      pairs.set(x.no, { ...answerRow(x.no, x.answer, { ocr: true, page: i + 1 }), line: line >= 0 ? line : null, box });
    }
  }
  return { pairs: [...pairs.values()], images: pages, pages: pages.length, mode: 'scan' };
}

export async function answerPairsFromPdf(bytes) {
  return (await answerDataFromPdf(bytes)).pairs;
}

/**
 * 扫描/拍照答案页：OCR → 按题号答案解析
 */
export async function answerDataFromImage(dataUrl) {
  const { ocrPageSmart } = await import('../../modules/importer/route.js');
  const { detectTextBands, lineBoxesFor, findAnswerLine, imageSizeOf, normalizeBox } = await import('../../modules/ocr/lines.js');
  const r = await ocrPageSmart(dataUrl, { onProgress: () => {} });
  const text = r.text ?? '';
  const parsed = { pairs: await parseOcrAnswerText(text) };
  const exact = (r.lines ?? []).filter((l) => l.box?.length >= 4);
  const size = exact.length ? await imageSizeOf(String(dataUrl)) : null;
  const bands = exact.length ? [] : await detectTextBands(String(dataUrl));
  const exactText = exact.map((l) => l.text ?? '').join('\n');
  const boxes = exact.length
    ? exact.map((l) => normalizeBox(l.box, size?.w, size?.h))
    : lineBoxesFor(text, bands);
  const pairs = parsed.pairs.map((x) => {
    const line = findAnswerLine(exact.length ? exactText : text, x.no, x.answer);
    return { ...answerRow(x.no, x.answer, { ocr: true, page: 1 }), line: line >= 0 ? line : null, box: line >= 0 ? boxes[line] : null };
  });
  return { pairs, images: [String(dataUrl)], pages: 1, mode: 'image', engine: r.engine ?? '' };
}

export async function answerPairsFromImage(dataUrl) {
  return (await answerDataFromImage(dataUrl)).pairs;
}

