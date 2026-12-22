// PaddleOCR-VL 结果 JSON → 标准题卡。
//
// PaddleOCR-VL 的导出不是 questions 数组，而是 prunedResult.parsing_res_list：
// 一块一块的文字/表格/图片 + block_bbox。这里只做本机转换，不联网、不调 AI：
// 文字按块拼回整页，交给规则切题器分题；图片只有文件名没有像素，如实提示缺图。
import { splitPaper } from './split-rules.js';
import { normalizeBox } from './figure-crops.js';
import { pageCropper } from '../ocr/regions.js';
import { extractLiteralTables } from '../parser/literal-table.js';

const SKIP_LABELS = new Set([
  'aside_text', 'header', 'footer', 'header_image', 'footer_image', 'number',
]);
const IMAGE_LABELS = new Set(['image', 'header_image', 'footer_image', 'figure', 'figure_image']);
const PLACEHOLDER = /\[\[(?:IMG|PAGE):\d+\]\]/g;

/** 找出 Paddle 的结果页：既认顶层数组，也认 {result/data/prunedResult} 包装。 */
function findParsingLists(raw) {
  const found = [];
  const isBlockList = (v) => Array.isArray(v)
    && v.some((b) => b && typeof b === 'object'
      && (Array.isArray(b.block_bbox) || (b.block_label != null && b.block_content != null)));
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 6) return;
    if (Array.isArray(v)) {
      if (isBlockList(v)) { found.push(v); return; }
      for (const item of v) walk(item, depth + 1);
      return;
    }
    for (const [key, value] of Object.entries(v)) {
      if (key === 'prunedResult'
        && value && typeof value === 'object'
        && Array.isArray(value.parsing_res_list)) {
        found.push(value.parsing_res_list);
        continue;
      }
      walk(value, depth + 1);
    }
  };
  walk(raw, 0);
  return found;
}

const stripTags = (s) => String(s ?? '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&');

/** 文字块：去 Markdown 标题符和 HTML，保留 $...$ 里的公式原文。 */
function cleanText(s) {
  return stripTags(s)
    .replace(/^\s*#{1,6}\s*/gm, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** 有些导出把 D. 放在图后面：往后偷看一两块，但别跨到下一道题。 */
function optionLabelAfter(blocks, idx) {
  for (let j = idx + 1; j < Math.min(blocks.length, idx + 4); j += 1) {
    const b = blocks[j];
    if (!b || typeof b !== 'object') continue;
    if (IMAGE_LABELS.has(String(b.block_label ?? 'text'))) continue;
    const text = cleanText(b.block_content);
    if (!text) continue;
    if (/^\s*\d{1,3}\s*[.．、]/.test(text)) return '';
    return /^\s*([A-H])\s*[.．、]\s*$/.exec(text)?.[1] ?? '';
  }
  return '';
}

/** 表格块：HTML 表格压成可读文本，别把尖括号泄进题干。 */
function tableToText(html) {
  const rows = [...String(html ?? '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  const lines = rows.map((row) => [...row[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)]
    .map((cell) => stripTags(cell[1]).replace(/\s+/g, ' ').trim())
    .join(' | ')).filter((line) => line.replace(/[|\s]/g, ''));
  if (!lines.length) {
    const flat = stripTags(html).replace(/\s+/g, ' ').trim();
    return flat ? `【表】${flat}` : '';
  }
  return `【表】\n${lines.join('\n')}`;
}

/** 页眉/页脚比较用的归一化：卷名在 OCR 里常被 $\underline{\text{...}}$ 包着。 */
function normHeader(s) {
  return String(s ?? '')
    .replace(/\\(?:underline|text|mathrm|bf)\s*\{/g, '')
    .replace(/[$\\{}#]/g, '')
    .replace(/[\s,，]/g, '')
    .trim();
}

function looksLikeHeader(line, headers) {
  const norm = normHeader(line);
  if (!norm || norm.length > 120) return false;
  return headers.some((h) => {
    const needle = normHeader(h);
    return needle.length >= 4 && (norm === needle || (norm.includes(needle) && norm.length <= needle.length + 12));
  });
}

const cleanField = (s) => String(s ?? '')
  .replace(PLACEHOLDER, ' ')
  .replace(/[ \t]{2,}/g, ' ')
  .replace(/\n{2,}/g, '\n')
  .trim();

const FIGURE_HINT = /(?:如|下|上|右|左)图|图中|图象|图像|图形|所示|示意图|三视图/;

/** 从同页文字块建立题目纵向区域；图片归属必须有坐标证据。 */
function questionBandsForPage(blocks) {
  const bands = [];
  let current = null;
  for (const block of blocks ?? []) {
    if (!block || typeof block !== 'object') continue;
    const label = String(block.block_label ?? 'text');
    if (IMAGE_LABELS.has(label) || SKIP_LABELS.has(label)) continue;
    const text = cleanText(block.block_content);
    if (!text) continue;
    const bbox = Array.isArray(block.block_bbox) ? block.block_bbox.slice(0, 4).map(Number) : null;
    const validBox = bbox?.length === 4 && bbox.every(Number.isFinite) && bbox[3] > bbox[1];
    const head = /^\\s*(\\d{1,3})\\s*[.．、](?!\\d)/.exec(text);
    if (head) {
      if (current) bands.push(current);
      current = {
        no: String(Number(head[1])),
        y1: validBox ? bbox[1] : null,
        y2: validBox ? bbox[3] : null,
        hint: FIGURE_HINT.test(text),
      };
      continue;
    }
    if (current) {
      if (validBox) {
        current.y1 = current.y1 == null ? bbox[1] : Math.min(current.y1, bbox[1]);
        current.y2 = current.y2 == null ? bbox[3] : Math.max(current.y2, bbox[3]);
      }
      current.hint ||= FIGURE_HINT.test(text);
    }
  }
  if (current) bands.push(current);
  return bands.filter((x) => x.y1 != null && x.y2 != null && x.y2 > x.y1);
}

/** 无法唯一归属时返回未归属证据，不再退回 OCR 块顺序中的最近题号。 */
function figureOwnership(block, bands, fallbackNo = '') {
  const bbox = Array.isArray(block?.block_bbox) ? block.block_bbox.slice(0, 4).map(Number) : null;
  const valid = bbox?.length === 4 && bbox.every(Number.isFinite) && bbox[3] > bbox[1] && bbox[2] > bbox[0];
  const unassigned = (candidateNos, reason = 'ambiguous-layout-owner') => ({
    no: '', unassigned: true, reason,
    candidateNos: [...new Set(candidateNos.map(String).filter(Boolean))],
  });
  if (!valid || !bands.length) {
    return unassigned(fallbackNo ? [fallbackNo] : [], 'missing-layout-owner');
  }
  const overlap = (band) => Math.max(0, Math.min(bbox[3], band.y2) - Math.max(bbox[1], band.y1));
  const touching = bands.filter((band) => {
    const h = band.y2 - band.y1;
    const n = overlap(band);
    return h > 0 && n >= 12 && n >= h * 0.2;
  });
  if (touching.length === 1) return { no: touching[0].no, unassigned: false, candidateNos: [] };
  if (touching.length > 1) {
    const hinted = touching.filter((band) => band.hint);
    if (hinted.length === 1) return { no: hinted[0].no, unassigned: false, candidateNos: [] };
    return unassigned(touching.map((band) => band.no));
  }
  const cy = (bbox[1] + bbox[3]) / 2;
  for (let i = 0; i < bands.length - 1; i += 1) {
    const upper = bands[i], lower = bands[i + 1];
    if (cy > upper.y2 && cy < lower.y1) {
      const candidates = [upper, lower];
      const hinted = candidates.filter((band) => band.hint);
      if (hinted.length === 1) return { no: hinted[0].no, unassigned: false, candidateNos: [] };
      return unassigned(candidates.map((band) => band.no));
    }
  }
  return unassigned(bands.map((band) => band.no), 'no-confident-layout-owner');
}

/** 将未归属图片风险写回所有候选题，供审批闸门强制人工确认。 */
export function applyPaddleFigureConflicts(questions, imageBlocks = []) {
  const out = (questions ?? []).map((q) => ({ ...q }));
  for (const block of (imageBlocks ?? []).filter((x) => x?.unassigned)) {
    const candidates = new Set((block.candidateNos ?? []).map(String));
    for (const q of out) {
      if (!candidates.has(String(q.no ?? ''))) continue;
      q.figureConflict = true;
      q.figureConflictDetails = [
        ...(q.figureConflictDetails ?? []),
        {
          page: Number(block.page) || 1,
          bbox: Array.isArray(block.bbox) ? block.bbox.slice(0, 4) : null,
          candidateNos: [...candidates],
          reason: block.reason || 'ambiguous-layout-owner',
        },
      ];
    }
  }
  return out;
}

/**
 * @returns {null|{title:string, questions:Array, imageCount:number}}
 *   null 表示这份 JSON 不是 PaddleOCR-VL 结果，交给普通 JSON 题卡通道。
 */
export function parsePaddleResult(raw, { subject = 'auto' } = {}) {
  const pages = findParsingLists(raw);
  if (!pages.length) return null;

  const lines = [];
  const docTitles = [];
  const headers = [];
  const imageBlocks = [];
  const tables = [];
  const Q_HEAD = /^\s*(\d{1,3})\s*[.．、]/;
  let imageCount = 0;
  let currentNo = '';
  let lastText = '';
  let optionLabels = new Set();

  // 先扫一遍收集卷名/页眉页脚，再拼正文：页脚有时被 OCR 塞进题号块里。
  for (const list of pages) {
    for (const block of list) {
      if (!block || typeof block !== 'object') continue;
      const label = String(block.block_label ?? 'text');
      const text = cleanText(block.block_content);
      if (label === 'doc_title' && text) docTitles.push(text.replace(/^#+\s*/, ''));
      if ((label === 'doc_title' || label === 'header' || label === 'footer') && text) headers.push(text);
    }
  }

  for (let pi = 0; pi < pages.length; pi += 1) {
    if (pi > 0) lines.push(`[[PAGE:${pi + 1}]]`);
    const blocks = pages[pi];
    const questionBands = questionBandsForPage(blocks);
    for (let bi = 0; bi < blocks.length; bi += 1) {
      const block = blocks[bi];
      if (!block || typeof block !== 'object') continue;
      const label = String(block.block_label ?? 'text');
      if (SKIP_LABELS.has(label)) continue;
      if (IMAGE_LABELS.has(label)) {
        imageCount += 1;
        const bbox = Array.isArray(block.block_bbox) ? block.block_bbox.slice(0, 4).map(Number) : null;
        let opt = /^\s*([A-H])\s*[.．、]\s*$/.exec(lastText)?.[1] ?? '';
        if (!opt && optionLabels.size) opt = optionLabelAfter(blocks, bi);
        if (opt) optionLabels.add(opt);
        const src = /<img[^>]+src=["']([^"']+)["']/i.exec(String(block.block_content ?? ''))?.[1] ?? '';
        const ownership = figureOwnership(block, questionBands, currentNo);
        imageBlocks.push({
          page: pi + 1, bbox, no: ownership.no,
          ...(ownership.unassigned ? {
            unassigned: true,
            reason: ownership.reason,
            candidateNos: ownership.candidateNos,
          } : {}),
          optionLabel: opt, order: imageCount, src,
        });
        // 占位符只用于切题器判断"这题有图、空选项写（见图）"，最终会剥掉。
        lines.push(`[[IMG:${imageCount}]]`);
        lastText = '';
        continue;
      }
      let text;
      if (label === 'table') {
        // Paddle 的表格块本身就是字面 HTML <table>，别压成带竖线的文字——
        // 校对页只认结构化 d.tables，压成文字就画不出表格（2021 春考第 10 题）。
        const extracted = extractLiteralTables(String(block.block_content ?? ''), tables);
        if (extracted.tables.length) {
          tables.push(...extracted.tables);
          text = extracted.text; // 内含 [[TBL:n]]，由 json.js 的 attachTables 挂到对应题
        } else {
          text = tableToText(block.block_content); // 解析不出行时至少别让尖括号泄进题干
        }
      } else {
        text = cleanText(block.block_content);
      }
      if (!text) continue;
      for (const line of text.split('\n')) {
        if (looksLikeHeader(line, headers)) continue;
        lines.push(line);
        const q = Q_HEAD.exec(line);
        if (q) {
          const nextNo = String(Number(q[1]));
          if (nextNo !== currentNo) { currentNo = nextNo; optionLabels = new Set(); }
        }
        const om = /^\s*([A-H])\s*[.．、]\s*$/.exec(line);
        if (om) optionLabels.add(om[1]);
        if (line.trim()) lastText = line.trim();
      }
    }
  }

  const split = splitPaper(lines.join('\n'), { subject });
  const missingOptions = [];
  const questions = (split.questions ?? []).map((q) => {
    const source = [q.stem ?? '', ...(q.options ?? [])].join('\n');
    const pagesSeen = [...source.matchAll(/\[\[PAGE:(\d+)\]\]/g)].map((m) => Number(m[1])).filter(Boolean);
    return {
      no: q.no,
      stem: cleanField(q.stem),
      options: (q.options ?? []).map((o) => {
        const s = cleanField(o);
        // 切题器给缺项补的占位原本叫「原卷公式/图形」，听着像有图只是没挂上；
        // Paddle 这种漏读是连内容都没进 JSON，得说清楚，别让老师白等补图。
        const m = /^\s*([A-H])\s*[.．、]\s*（原卷公式\/图形）\s*$/.exec(s);
        if (!m) return s;
        missingOptions.push({ no: String(q.no ?? ''), label: m[1] });
        return `${m[1]}. （Paddle 未识别，请对照原卷补）`;
      }).filter(Boolean),
      answer: cleanField(q.answer),
      solution: cleanField(q.solution),
      type: q.type || (q.options?.length ? 'choice' : 'fill'),
      score: q.score ?? null,
      page: pagesSeen[0] ?? null,
    };
  }).filter((q) => q.stem || q.options.length);

  return {
    title: docTitles.join(' ').trim() || split.title || '',
    questions,
    imageCount,
    imageBlocks,
    tables,
    missingOptions,
  };
}

/** 服务化 Paddle 会把 markdown.images 写成「相对路径 → base64 / 签名 URL」。 */
export function findMarkdownImages(raw) {
  let found = null;
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 6 || found) return;
    if (Array.isArray(v)) { for (const item of v) walk(item, depth + 1); return; }
    if (v.markdown && typeof v.markdown === 'object'
      && v.markdown.images && typeof v.markdown.images === 'object') {
      found = v.markdown.images;
      return;
    }
    for (const value of Object.values(v)) walk(value, depth + 1);
  };
  walk(raw, 0);
  return found;
}

/** 图落到哪道题、哪个选项：题干图进 stemImages，选项图进 optionImages 对应字母。 */
function placeImage(questions, block, dataUrl) {
  const q = questions.find((x) => String(x?.no) === String(block?.no));
  if (!q || !dataUrl) return false;
  if (block.optionLabel) {
    const idx = (q.options ?? []).findIndex((o) => new RegExp(`^${block.optionLabel}\\s*[.．、]`).test(String(o)));
    if (idx >= 0) {
      // 项目口径：optionImages[i] 是「第 i 个选项的图数组」，不是单张图字符串。
      // 写字符串会让校对页 imageStrip(...) 里的 .map 直接抛错，整页脚本停摆。
      q.optionImages = [...(q.optionImages ?? [])];
      while (q.optionImages.length <= idx) q.optionImages.push([]);
      q.optionImages[idx] = [dataUrl];
      return true;
    }
  }
  q.stemImages = [...(q.stemImages ?? []), dataUrl];
  return true;
}

/**
 * 从 markdown.images 的一个值里取出浏览器能用的图片地址。
 *
 * 关键事实：Paddle 签名 URL（BOS）不带 Access-Control-Allow-Origin 头，
 * 浏览器里用 JS fetch() 抓它会被 CORS 拦死——但 <img src="..."> 显示跨域图没问题。
 * 所以签名 URL 直接原样交给草稿，让 <img> 自己加载，绝不在浏览器里 fetch 它。
 * 只有同源后端固化接口（fetchImage 回调）成功时才换成 data URL，避免签名过期后图裂。
 */
async function resolveImageUrl(raw, { fetchImage } = {}) {
  if (typeof raw !== 'string') {
    if (raw && typeof raw === 'object') {
      const nested = raw.dataUrl ?? raw.url ?? raw.src ?? raw.image;
      if (typeof nested === 'string') return resolveImageUrl(nested, { fetchImage });
    }
    return '';
  }
  const s = raw.trim();
  if (!s) return '';
  if (/^data:image\//i.test(s)) return s;
  if (/^[A-Za-z0-9+/=\r\n]+$/.test(s) && s.length >= 40) {
    return `data:image/jpeg;base64,${s.replace(/\s+/g, '')}`;
  }
  if (/^https?:\/\//i.test(s)) {
    // 优先走同源后端固化；后端没配/失败就原样用签名 URL（<img> 能显示）。
    if (typeof fetchImage === 'function') {
      try {
        const baked = await fetchImage(s);
        if (typeof baked === 'string' && /^data:image\//i.test(baked)) return baked;
      } catch { /* 固化失败不影响显示，下面原样返回 URL */ }
    }
    return s;
  }
  return '';
}

/**
 * Paddle 服务导出的 markdown.images 里本来就有图片（base64 或签名 URL）。
 * 签名 URL 不经过浏览器 fetch，直接挂进草稿就能显示；固化失败也照常挂。
 */
export async function attachPaddleMarkdownImages(questions, imageBlocks, imagesMap, { fetchImage = null } = {}) {
  const map = imagesMap && typeof imagesMap === 'object' ? imagesMap : {};
  const remaining = [];
  let attached = 0;
  let baked = 0;
  for (const block of imageBlocks) {
    const raw = block?.src ? map[block.src] : null;
    if (!raw) { remaining.push(block); continue; }
    const dataUrl = await resolveImageUrl(raw, { fetchImage });
    if (!placeImage(questions, block, dataUrl)) { remaining.push(block); continue; }
    if (dataUrl.startsWith('data:image/')) baked += 1;
    attached += 1;
  }
  return { attached, baked, remaining };
}

/**
 * 兜底：有原页图时按 Paddle 的 block_bbox 裁图补回草稿。
 * cropper 可注入，方便没有 canvas 的 Node 测试验证映射。
 */
export async function attachPaddleImages(questions, imageBlocks, { pageImages = [], cropper = null } = {}) {
  const blocks = Array.isArray(imageBlocks) ? imageBlocks : [];
  if (!blocks.length || !Array.isArray(pageImages) || !pageImages.length) {
    return { attached: 0, remaining: blocks };
  }
  const makeCropper = cropper ?? pageCropper;
  const croppers = new Map();
  const remaining = [];
  let attached = 0;
  for (const block of blocks) {
    const src = pageImages[(Number(block?.page) || 1) - 1] ?? pageImages[0];
    if (!src) { remaining.push(block); continue; }
    if (!croppers.has(src)) croppers.set(src, await makeCropper(src));
    const pc = croppers.get(src);
    const box = pc?.crop ? normalizeBox(block?.bbox, pc.width, pc.height) : null;
    const dataUrl = box ? pc.crop(box, { pad: 6, mime: 'image/jpeg', quality: 0.92 }) : '';
    if (!placeImage(questions, block, dataUrl)) { remaining.push(block); continue; }
    attached += 1;
  }
  return { attached, remaining };
}

/** 只判形状，不改变任何数据。 */
export function isPaddleResult(raw) {
  return findParsingLists(raw).length > 0;
}
