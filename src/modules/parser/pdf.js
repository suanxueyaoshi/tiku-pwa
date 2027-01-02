// PDF 文字层解析：只读"文字"，不做 OCR（扫描件要 OCR，走另一条路）。
// 用 pdf.js 的 legacy build（本地 vendor，离线可用）。
// 输出和 docx 同一种中间物：一行行文字（行内按 x 排序），这样切题器不用改。

import { decodeSymbolChars, foldMathAlnum } from './symbol-font.js';
import { columnStats, decideLayout } from './pdf-layout.js';
import { dominantHeight, dominantBaseline, joinInline } from './pdf-math.js';
import { mergeCrossPageTables } from './cross-page-table.js';
import { groupRadicals, clusterTableLines, tableBoxesFromLines, tableRows, tableSpans, mergeTableText, pickVectorFigures } from './pdf-table.js';

// 老调用方（测试、外部脚本）保持原路径不变
export { dominantHeight, dominantBaseline };
export { groupRadicals, clusterTableLines, tableBoxesFromLines, tableRows, tableSpans, mergeTableText, pickVectorFigures };

let pdfjsPromise = null;

async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('../../vendor/pdfjs/pdf.min.mjs').then((mod) => {
      const lib = mod.default ?? mod;
      lib.GlobalWorkerOptions.workerSrc = vendorUrl('pdf.worker.min.mjs');
      return lib;
    });
  }
  return pdfjsPromise;
}

/** vendor 目录下的资源地址：相对本模块解析（浏览器是 http，Node 是 file） */
function vendorUrl(rel) {
  return new URL('../../vendor/pdfjs/' + rel, import.meta.url).href;
}

/**
 * pdf.js 的 getDocument 会把 data 底下的 ArrayBuffer 转移（transfer）给 Worker，
 * 调用方手里的 bytes 随即变成 detached；再拿同一份 bytes 去解析/存原文就会报
 * "An ArrayBuffer is detached and could not be cloned"。
 * 所以四个入口统一先复制一份给 pdf.js，原字节留给调用方继续使用。
 */
export function copyPdfBytes(bytes) {
  if (bytes instanceof Uint8Array) return bytes.slice();
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes.slice(0));
  return bytes;
}

/**
 * 把 PDF 的文字读成"一行行"。
 * @param {Uint8Array} bytes
 * @returns {Promise<{text:string, pages:number, hasText:boolean}>}
 */
/**
 * 一次遍历页面绘制指令，同时找位图、矢量图和表格线。
 * 以前三个函数各跑一遍 getOperatorList，浪费且容易规则漂移。
 */
async function pageBoxes(page, viewport, pdfjs) {
  const OPS = pdfjs?.OPS;
  if (!OPS || !pdfjs.Util?.applyTransform) return { images: [], vectors: [], tables: [], mathLines: [] };
  const ops = await page.getOperatorList();
  const state = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const images = [];
  const paths = [];
  const hs = [];
  const vs = [];
  const mathLines = [];
  const segs = [];
  const seen = new Set();

  const pointsOf = (m) => [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => {
    const [tx, ty] = pdfjs.Util.applyTransform([x, y], m);
    return viewport.convertToViewportPoint(tx, ty);
  });
  const boxOf = (pts) => {
    const xs = pts.map((q) => q[0]);
    const ys = pts.map((q) => q[1]);
    return {
      x: Math.min(...xs), y: Math.min(...ys),
      w: Math.abs(Math.max(...xs) - Math.min(...xs)),
      h: Math.abs(Math.max(...ys) - Math.min(...ys)),
    };
  };

  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] ?? [];
    if (fn === OPS.save) { stack.push(state.slice()); continue; }
    if (fn === OPS.restore) { if (stack.length) state.splice(0, 6, ...stack.pop()); continue; }
    if (fn === OPS.transform) {
      if (pdfjs.Util.transform) state.splice(0, 6, ...pdfjs.Util.transform(state, args));
      continue;
    }

    const isImage = fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject
      || fn === OPS.paintImageMaskXObject || fn === OPS.paintImageXObjectRepeat
      || fn === OPS.paintImageMaskXObjectRepeat;
    if (isImage) {
      const b = boxOf(pointsOf(state));
      if (b.w < 16 || b.h < 16) continue;
      // 页眉竖条/装订线/横线不是题目图
      if ((b.w < 80 && b.h > 250) || (b.h < 80 && b.w > 250)) continue;
      const key = [b.x, b.y, b.w, b.h].map((n) => Math.round(n)).join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      images.push(b);
      continue;
    }

    if (fn !== OPS.constructPath || !Array.isArray(args[2]) || args[2].length < 4) continue;
    const mm = args[2];
    // 同一批点算两遍：viewport 坐标给裁图/表格，PDF 用户空间给公式（文字层的 y 就是这个空间）
    const pdfPts = [[mm[0], mm[1]], [mm[2], mm[1]], [mm[0], mm[3]], [mm[2], mm[3]]]
      .map(([x, y]) => pdfjs.Util.applyTransform([x, y], state));
    const b = boxOf(pdfPts.map(([tx, ty]) => viewport.convertToViewportPoint(tx, ty)));
    const pb = boxOf(pdfPts);
    // 小线段先存一份：根号是「钩 + 顶横线」两段描边，要靠 groupRadicals 聚起来才认得出。
    // 必须放在下面的过滤之前，否则 13×1 的顶横线会被 `b.h < 8` 丢掉。
    if (pb.w >= 2 && pb.w <= 30 && pb.h >= 0.5 && pb.h <= 24) segs.push(pb);
    if (b.w < 8 && b.h < 8) continue;
    if (b.h <= 4 && b.w >= 40) {
      hs.push({ ...b, y: b.y + b.h / 2 });
      // 细横线也可能是分数线：记一份 PDF 空间的，交给行内公式判断
      mathLines.push({ x: pb.x, y: pb.y + pb.h / 2, w: pb.w, h: pb.h });
      continue;
    }
    if (b.w <= 4 && b.h >= 20) { vs.push({ ...b, x: b.x + b.w / 2 }); continue; }
    if (b.w < 8 || b.h < 8) continue;
    if (b.x < 3 || b.y < 3 || b.x + b.w > viewport.width - 3 || b.y + b.h > viewport.height - 3) continue;
    if (b.w / b.h > 12 || b.h / b.w > 12) continue;
    // 根号是矢量笔画不是字符（实测 13×10，卡在两个数字之间 gap 6.9pt）。
    // 记的是 PDF 用户空间 —— 文字层 transform[5] 就在这个空间，混着用会整体错位。
    paths.push(b);
    if (b.w > 120 && b.h < 4) hs.push({ ...b, y: b.y + b.h / 2 });
    if (b.h > 80 && b.w < 4) vs.push({ ...b, x: b.x + b.w / 2 });
  }

  // 相邻路径合并成一张矢量图
  const groups = [];
  for (const b of paths) {
    const hit = groups.find((g) => !(b.x > g.x + g.w + 10 || b.x + b.w < g.x - 10
      || b.y > g.y + g.h + 10 || b.y + b.h < g.y - 10));
    if (hit) {
      const x2 = Math.max(hit.x + hit.w, b.x + b.w);
      const y2 = Math.max(hit.y + hit.h, b.y + b.h);
      hit.x = Math.min(hit.x, b.x);
      hit.y = Math.min(hit.y, b.y);
      hit.w = x2 - hit.x;
      hit.h = y2 - hit.y;
      hit.paths += 1;
    } else {
      groups.push({ ...b, paths: 1 });
    }
  }
  const vectors = groups.filter((g) => g.paths >= 2
    && g.w < viewport.width * 0.8 && g.h < viewport.height * 0.8
    && g.w * g.h < viewport.width * viewport.height * 0.35);

  const tables = tableBoxesFromLines(hs, vs, viewport);
  const radicals = groupRadicals(segs);
  return { images, vectors, tables, mathLines, radicals };
}


async function cropBoxes(page, viewport, boxes) {
  if (typeof document === 'undefined' || !boxes.length) return [];
  const S = 2;
  const vp = page.getViewport({ scale: S });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return boxes.map((b) => {
    if (b.w > viewport.width * 0.9 && b.h > viewport.height * 0.9) return null;
    const pad = 4 * S;
    const sx = Math.max(0, Math.floor(b.x * S - pad));
    const sy = Math.max(0, Math.floor(b.y * S - pad));
    const sw = Math.min(canvas.width - sx, Math.ceil(b.w * S + pad * 2));
    const sh = Math.min(canvas.height - sy, Math.ceil(b.h * S + pad * 2));
    if (sw < 8 || sh < 8) return null;
    const c = document.createElement('canvas');
    c.width = sw;
    c.height = sh;
    c.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    return { dataUrl: c.toDataURL('image/png'), x: b.x, y: b.y, w: b.w, h: b.h };
  }).filter(Boolean);
}

function attachImageMarkers(pageLines, imgs, firstIndex) {
  for (let i = 0; i < imgs.length; i += 1) {
    const im = imgs[i];
    const cy = im.y + im.h / 2;
    const cx = im.x + im.w / 2;
    let best = -1;
    let bestD = Infinity;
    for (let j = 0; j < pageLines.length; j += 1) {
      const ln = pageLines[j];
      const x1 = Number.isFinite(ln.x1) ? ln.x1 : cx;
      const x2 = Number.isFinite(ln.x2) ? ln.x2 : cx;
      const overlap = Math.min(cx, x2) - Math.max(cx, x1);
      const xPenalty = overlap >= 0 ? 0 : Math.min(30, Math.abs(overlap));
      const d = Math.abs(ln.y - cy) + xPenalty;
      if (d < bestD) { bestD = d; best = j; }
    }
    const marker = `[[IMG:${firstIndex + i}]]`;
    if (best >= 0) pageLines[best].text = marker + pageLines[best].text;
    else pageLines.push({ text: marker, y: cy, col: -1 });
  }
}

export async function parsePdf(bytes, { tables = false, vectors = false, forms = false } = {}) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: copyPdfBytes(bytes),
    isEvalSupported: false,
    // 中文 PDF 需要这些资源（已随仓库放在 vendor 下）
    cMapUrl: vendorUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: vendorUrl('standard_fonts/'),
    useSystemFonts: false,
  }).promise;

  const pages = [];
  const images = [];
  const vectorBoxes = [];
  const tableImages = [];
  const tableList = [];
  let charCount = 0;

  // 第一遍：只看版式，判每页是「通栏」还是「左右双栏」。
  // 通栏卷（山东春考就是这样）如果按 midX 硬切左右栏，A、B 选项在左半页、
  // C、D 在右半页，整页会变成「左半页读到底再读右半页」，解析被塞进选项里。
  // 顺手把文字层缓存下来，第二遍不再重复取（取文字层是这里最贵的一步）。
  const layoutOf = [];
  const cached = new Array(doc.numPages + 1);
  if (!forms) {
    const guesses = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      cached[p] = { content, viewport };
      const items = [];
      for (const item of content.items) {
        if (!item.str) continue;
        items.push({
          str: item.str,
          x: item.transform?.[4] ?? 0,
          y: item.transform?.[5] ?? 0,
          w: item.width ?? 0,
        });
      }
      guesses.push(columnStats(items, viewport.width).layout);
    }
    layoutOf.push(...decideLayout(guesses));
  }

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const cachedPage = cached[p];
    const viewport = cachedPage ? cachedPage.viewport : page.getViewport({ scale: 1 });
    const midX = viewport.width / 2;
    const content = cachedPage ? cachedPage.content : await page.getTextContent();
    // 整页当通栏读：不切左右栏，按 y 从上到下
    const singleColumn = !forms && layoutOf[p - 1] === 'single';
    let pageLines = [];

    // 版面元素（位图 / 矢量图 / 表格线 / 分式横线）一次取够：拼行要用分式横线，
    // 裁图要用位图框，所以不能等拼完行再取。取不到不影响读文字。
    let found = { images: [], vectors: [], tables: [], mathLines: [], radicals: [] };
    try { found = await pageBoxes(page, viewport, pdfjs); } catch { /* 版面元素拿不到就只读文字 */ }
    const mathLines = found.mathLines ?? [];
    const pageRadicals = found.radicals ?? [];

    // 先把每个"字符块"归到左栏/右栏（很多试卷是两栏排版，不分开读会串行）
    const cells = [];
    for (const item of content.items) {
      if (!item.str) continue;
      const x = item.transform?.[4] ?? 0;
      const y = item.transform?.[5] ?? 0;
      const w = item.width ?? 0;
      const h = item.height ?? 0;
      // 压线（跨中缝）的当作通栏
      const crosses = x < midX - 2 && x + w > midX + 2;
      const vert = Math.abs(item.transform?.[1] ?? 0) > 0.5 || Math.abs(item.transform?.[2] ?? 0) > 0.5;
      cells.push({ x, y, h, w, str: item.str, vert, col: crosses ? -1 : (x < midX ? 0 : 1) });
    }

    if (singleColumn) for (const c of cells) c.col = -1;

    // 表单/成绩单：显式勾选后按“整行”读，不按左右栏切
    const formMode = forms;
    if (formMode) {
      for (const c of cells) {
        if (String(c.str).trim().length <= 1 && c.x < viewport.width * 0.2) c.vert = true;
        c.col = c.vert ? -2 : 0;
      }
    }

    // 归行：同一栏里 y 相差 8 以内算一行。
    // 上下标的字号更小、基线只偏 3~6pt；如果还用 3pt，会把 x² 的 2 单独扔到下一行。
    const rowsOf = (col) => {
      const list = cells.filter((c) => c.col === col);
      const clusters = [];
      for (const c of list) {
        let hit = null;
        for (const cl of clusters) if (Math.abs(cl.y - c.y) <= 8) { hit = cl; break; }
        if (!hit) { hit = { y: c.y, items: [] }; clusters.push(hit); }
        hit.items.push(c);
      }
      return clusters.sort((a, b) => b.y - a.y);   // PDF 的 y 轴朝上
    };

    // 先翻 Symbol 私用区码位，再清剩下的私用区。
    // 以前一上来就 `.replace(/[\uE000-\uF8FF]/g,'')`，把 ∈ ⊆ ∅ ≤ ≥ 这些符号
    // 连同噪声一起删了，而且删得看不出来：a<0,b>0 变成 a0,b0、A.N⊆Z 变成 A.NZ。
    // 顺序不能反：先 clean 后 decode 的话，符号已经被删没了。
    const clean = (s) => foldMathAlnum(decodeSymbolChars(String(s)))
      .replace(/[\uE000-\uF8FF]/g, '')
      .replace(/[\u{10000}-\u{10FFFF}]/gu, (ch) => { const cp = ch.codePointAt(0) || 0; return cp >= 0x1D400 && cp <= 0x1D7FF ? ch : ''; })
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    // 一行里的文字交给 pdf-math：矢量分数线优先，其次上下配对，最后才按字号基线判上下标。
    // 以前这段逻辑写死在这里，且「整行只要有分母就不出上标」（!hasLower），
    // 一行里既有分式又有幂时，幂会被整行吃掉。
    const emitRows = (clusters, col) => {
      for (const cl of clusters) {
        const items = [...cl.items]
          .map((it) => ({ ...it, str: clean(it.str) }))
          .filter((it) => it.str)
          .sort((a, b) => a.x - b.x);
        if (!items.length) continue;
        const line = joinInline(items, { hLines: mathLines, radicals: pageRadicals, formMode });
        if (line) {
          const x1 = Math.min(...items.map((it) => it.x));
          const x2 = Math.max(...items.map((it) => it.x + (it.w ?? 0)));
          pageLines.push({ text: line, y: cl.y, col, x1, x2 });
          charCount += line.length;
        }
      }
    };

    // 通栏行（标题、页眉）夹在中间：先左栏、再通栏、再右栏会乱；这里按"通栏行的 y"分段处理太复杂，
    // 实用做法：通栏行单独先出（它们是标题类），再左右栏各自按 y 读。
    const fullRows = rowsOf(-1);
    emitRows(fullRows, -1);
    emitRows(rowsOf(0), 0);
    emitRows(rowsOf(1), 1);
    // 图片：位图框 + 矢量图形框，都从整页画布裁。
    // 以前矢量图只在「整页一个位图都没有」时才用；但四图题的 A/B/C/D 常是矢量画的，
    // 页面上只要还有一张位图（比如页眉 logo），四个选项图就全丢了。
    let pageImgs = [];
    try {
      const imageTables = [];
      if (tables) {
        for (const tb of found.tables) {
          const rows = tableRows(content, tb, viewport);
          if (!rows) { imageTables.push(tb); continue; }
          pageLines = pageLines.filter((ln) => !(ln.y >= tb.y && ln.y <= tb.y + tb.h));
          pageLines.push({ text: `[[TBL:${tableList.length}]]`, y: tb.y + tb.h / 2, col: -1 });
          tableList.push({
            rows: mergeTableText(rows, tableSpans(rows, tb)),
            spans: tableSpans(rows, tb),
            xs: tb.xs,
            box: { x: tb.x, y: tb.y, w: tb.w, h: tb.h },
            pageHeight: viewport.height,
          });
        }
      }
      const selectedVectors = vectors ? pickVectorFigures(found.vectors, [...found.images, ...found.tables]) : [];
      vectorBoxes.push(...selectedVectors.map((box) => ({ ...box, page: p })));
      let boxes = [...found.images, ...selectedVectors];
      const tableImgs = await cropBoxes(page, viewport, imageTables);
      tableImages.push(...tableImgs.map((im) => im.dataUrl));
      pageImgs = [...await cropBoxes(page, viewport, boxes), ...tableImgs];
    } catch { /* 图片提取失败不影响文字 */ }
    const firstImage = images.length;
    // 同一张图（页眉/logo/重复 XObject）只挂一次
    pageImgs = pageImgs.filter((im) => !images.includes(im.dataUrl));
    for (const im of pageImgs) images.push(im.dataUrl);
    // 通栏行是“分界”：它上面的左栏+右栏先读，再读通栏，再读下面的左右栏。
    // 不能把所有通栏行都提前，否则标题、跨栏题干会跑到正文前后。
    const orderPageLines = (items) => {
      const full = items.filter((x) => x.col === -1).sort((a, b) => b.y - a.y);
      const left = items.filter((x) => x.col === 0).sort((a, b) => b.y - a.y);
      const right = items.filter((x) => x.col === 1).sort((a, b) => b.y - a.y);
      const out = [];
      const emitRange = (hi, lo) => {
        const seps = full.filter((x) => x.y < hi && x.y > lo);
        if (!seps.length) {
          out.push(...left.filter((x) => x.y <= hi && x.y > lo));
          out.push(...right.filter((x) => x.y <= hi && x.y > lo));
          return;
        }
        let curHi = hi;
        for (const s of seps) {
          out.push(...left.filter((x) => x.y <= curHi && x.y > s.y));
          out.push(...right.filter((x) => x.y <= curHi && x.y > s.y));
          out.push(s);
          curHi = s.y;
        }
        out.push(...left.filter((x) => x.y <= curHi && x.y >= lo));
        out.push(...right.filter((x) => x.y <= curHi && x.y >= lo));
      };
      emitRange(Infinity, -Infinity);
      return out;
    };
    const ordered = orderPageLines(pageLines);
    if (pageImgs.length) attachImageMarkers(ordered, pageImgs, firstImage);
    if (formMode) {
      const vertText = cells.filter((c) => c.vert && clean(c.str)).sort((a, b) => b.y - a.y).map((c) => clean(c.str)).join('');
      if (vertText) ordered.push({ text: `〔竖排〕${vertText}`, y: 0, col: -1 });
    }
    pages.push({ width: viewport.width, height: viewport.height, lines: ordered });
  }

  // 跨页表格：上一页页底的表和下一页页顶的表列对齐时合成一张。
  // 放在页循环后统一做——单页里看不到「下一页还有半张表」，必须等全卷读完。
  // 续表的 [[TBL:i]] 占位符留在原位、rows 置空并记 mergedInto，索引不重排。
  const tableMerge = tables ? mergeCrossPageTables(
    tableList,
    tableList.map((t) => t.pageHeight),
  ) : { merged: 0, pairs: [] };

  // 页眉/页脚：同一行在 3 页以上的顶部/底部重复，就当成噪声去掉。
  // 只处理靠近页边、长度较短的行，避免误删正文里的重复句子。
  const norm = (s) => String(s ?? '').replace(/\s+/g, '').trim();
  const freq = new Map();
  for (const pg of pages) {
    for (const ln of pg.lines) {
      const k = norm(ln.text);
      if (!k) continue;
      if (!freq.has(k)) freq.set(k, new Set());
      freq.get(k).add(pg);
    }
  }
  // 防伪水印（学科网/组卷网导出常见：`{#{QQABIYMk4ggwgEb...#}`）：整行都是乱码串，
  // 位置不定（常在页脚），也不一定每页重复，按内容特征直接丢，别让它混进解析。
  const isWatermark = (text) => /\{?\s*#\s*\{\s*QQ/i.test(String(text ?? ''));
  const cleanedPages = [];
  const isPageNoise = (text) => {
    const s = String(text ?? '').trim();
    if (!s) return true;
    // 纯页码：4 / 第 4 页 / · 4 · / - 4 - / 4/18
    if (/^(?:第\s*)?\d{1,3}\s*页?(?:\s*[（(]?\s*共\s*\d+\s*页\s*[）)]?)?$/.test(s)) return true;
    if (/^[·•\-—]\s*\d{1,3}\s*[·•\-—]$/.test(s)) return true;
    if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(s)) return true;
    // 页眉标题：带“试题/试卷/考试”或“第 N 页”，且不是题干（没有作答括号）
    if (s.length <= 60 && !/[（(]\s*[)）]/.test(s)
      && /(试题|试卷|考试|第\s*\d+\s*页|共\s*\d+\s*页)/.test(s)) return true;
    return false;
  };
  // 页眉水印（"V+kyzl11 免费送报考指南数据" 这种）：它不带"试卷/第 N 页"字样，
  // 光靠上面的关键词抓不到，会顺着分页跑到上一题的题干里。
  // 判据收得很紧：同一条在 ≥3 页的页边重复、够短、且不像题干/答案行。
  const isRunningHead = (text) => {
    const s = String(text ?? '').trim();
    if (!s || s.length > 40) return false;
    if (/[（(]\s*[)）]/.test(s)) return false;                 // 带作答括号 = 题干
    if (/^\s*\d{1,3}\s*[.、．)）]/.test(s)) return false;        // 题号开头
    if (/^【(答案|解析|分析|详解|点睛)】/.test(s)) return false; // 答案块
    if (/[\[［]IMG:\d+[\]］]/.test(s)) return false;             // 图片占位
    return true;
  };
  // 跨页续表的占位符：内容已并进上一页主表，这里的 [[TBL:i]] 不再单独成表。
  // 只删「整行就是一个续表占位符」的行；混在题干里的占位符留着由 attachTables 处理（它认空 rows 会跳过）。
  const mergedSlots = new Set(tableMerge.pairs.map((p) => p.cont));
  for (const pg of pages) {
    const out = [];
    for (const ln of pg.lines) {
      if (isWatermark(ln.text)) continue;
      const soloTbl = String(ln.text).match(/^\[\[TBL:(\d+)\]\]$/);
      if (soloTbl && mergedSlots.has(Number(soloTbl[1]))) continue;
      const k = norm(ln.text);
      const hit = freq.get(k);
      const edge = ln.y > pg.height * 0.88 || ln.y < pg.height * 0.12;
      // 页边上的纯页码 / "第 N 页" 不必跨页重复也算噪声：页码本来每页都不一样，
      // 靠"重复 ≥3 页"是永远抓不到它的，它就会变成上一题解析里的一个孤立数字。
      if (edge && isPageNoise(ln.text)) continue;
      if (edge && hit && hit.size >= 3 && isRunningHead(ln.text)) continue;
      out.push(ln.text);
    }
    cleanedPages.push(out);
  }
  const cleaned = cleanedPages.flat();

  const numPages = doc.numPages;
  charCount = cleaned.join('').length;
  await doc.destroy();
  const pageStarts = [];
  let offset = 0;
  for (const lines of cleanedPages) {
    pageStarts.push(offset);
    offset += lines.length;
  }
  return {
    text: cleaned.join('\n'), pages: numPages, pageStarts, pageTexts: cleanedPages.map((x) => x.join('\n')),
    hasText: charCount > 50, images, vectorBoxes, tableImages, tables: tableList, pageLayout: pages,
    tableMerge,
  };
}

/**
 * 把 PDF 每页画成图片（给"公式多的 PDF 走视觉识别"用）。
 * 只能在浏览器里用：需要 canvas。
 * @param {Uint8Array} bytes
 * @param {{scale?:number, maxPages?:number, onPage?:(i:number,total:number)=>void}} opts
 * @returns {Promise<string[]>} PNG dataURL 数组
 */
const pdfDocCache = new WeakMap();
async function cachedPdfDoc(bytes) {
  let p = pdfDocCache.get(bytes);
  if (!p) {
    const pdfjs = await loadPdfjs();
    p = pdfjs.getDocument({
      data: copyPdfBytes(bytes),
      isEvalSupported: false,
      cMapUrl: vendorUrl('cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: vendorUrl('standard_fonts/'),
    }).promise;
    pdfDocCache.set(bytes, p);
    p.catch(() => pdfDocCache.delete(bytes));
  }
  return p;
}

export async function renderPdfPage(bytes, pageNo = 1, { scale = 2 } = {}) {
  if (typeof document === 'undefined') throw new Error('这个功能只能在浏览器里用（需要 canvas）');
  const doc = await cachedPdfDoc(bytes);
  const page = await doc.getPage(Math.max(1, Math.min(doc.numPages, pageNo)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas.toDataURL('image/png');
}

/** 读取 PDF 总页数而不逐页生成图片；供原件页选择器显示完整页码范围。 */
export async function pdfPageCount(bytes) {
  if (typeof document === 'undefined') throw new Error('这个功能只能在浏览器里用（需要 canvas）');
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: copyPdfBytes(bytes),
    isEvalSupported: false,
    cMapUrl: vendorUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: vendorUrl('standard_fonts/'),
  }).promise;
  try {
    return doc.numPages;
  } finally {
    await doc.destroy();
  }
}

export async function renderPdfPages(bytes, { scale = 2, maxPages = 10, onPage } = {}) {
  if (typeof document === 'undefined') throw new Error('这个功能只能在浏览器里用（需要 canvas）');
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: copyPdfBytes(bytes),
    isEvalSupported: false,
    cMapUrl: vendorUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: vendorUrl('standard_fonts/'),
  }).promise;

  const cap = Number(maxPages) > 0 ? Number(maxPages) : Infinity;
  const total = Math.min(doc.numPages, cap);
  const out = [];
  for (let p = 1; p <= total; p++) {
    onPage?.(p, total);
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    out.push(canvas.toDataURL('image/png'));
    page.cleanup?.();
  }
  const totalPages = doc.numPages;
  await doc.destroy();
  out.totalPages = totalPages;
  return out;
}

/**
 * 把同一行的多个文字片段合并成一条逻辑行。
 *
 * PDF 常把题号拆成多个 text run：实测 24 级期末 B 卷里「28」和「.」是两个 item，
 * 不合并就匹配不到题号正则，第 28 题整个漏掉，27 的框一路切到页底（30 题只切出 29 题）。
 * 按「同栏 + 同一基线」分组，避免把双栏里同一 y 的左右栏文字拼成一行。
 */
export function mergeLineItems(rawItems, mid, tolerance = 5) {
  const groups = new Map();
  for (const it of rawItems) {
    const col = it.x < mid ? 0 : 1;
    const key = `${col}:${Math.round(it.y / tolerance)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  return [...groups.values()].map((parts) => {
    parts.sort((a, b) => a.x - b.x);
    return {
      str: parts.map((p) => p.str).join(''),
      x: Math.min(...parts.map((p) => p.x)),
      y: Math.min(...parts.map((p) => p.y)),
      x2: Math.max(...parts.map((p) => p.x2)),
      y2: Math.max(...parts.map((p) => p.y2)),
    };
  }).sort((a, b) => a.y - b.y || a.x - b.x);
}

/**
 * 题号行判定：只有真正「数字.题目」才成框。
 *
 * 真题卷首说明常写成「1.本试卷分卷一…」「2.本次考试允许使用计算器…」，
 * 还有「0.01.」这种小数行——它们也长得像题号。不挡掉的话，
 * 卷首说明会先注册成 1、2 号框，按题号找框时又取第一个匹配，
 * 结果第 1、2 题切出来的是说明文字，不是题目（一图对一题就废了）。
 */
export function isQuestionStartLine(str) {
  const m = /^\s*(\d{1,3})\s*[.．、]\s*(.*)$/.exec(String(str ?? ''));
  if (!m) return false;
  const rest = m[2].trim();
  // 「0.01.」「1.2.」是小数/条款号，不是题号；「2023年…」「2x+1…」仍是真题
  if (/^\d+[.．、]/.test(rest)) return false;
  // 卷首说明、注意事项、分值说明——这些不是题，哪怕编号了也不能抢题号
  if (/本试卷|试卷分|考试用时|考试时间|允许使用|使用函数型计算器|精确到|注意事项|答题前|答案(?:必须|写在|填在)|满分\s*\d|共\s*\d+\s*分|考试说明/.test(rest)) return false;
  // 题号单独一行（「1.」下面另起一行写题干）也得认，别为了挡说明把这种卷子漏掉
  return true;
}

/**
 * 求这道题在「自己那一栏」里的下边界 y。
 *
 * 双栏卷的坑：不能用整页按 y 排序的下一个边界——右栏第一题和左栏第一题 y 接近，
 * 会拿到右栏题号当左栏题的下界，把题切成一条 24px 的窄条。
 * 只有同栏题号才作下界；章节标题是整页的，仍要截断前一道题。
 * 抽成纯函数方便单测（这里不依赖 canvas / PDF.js）。
 */
export function nextBoundaryY(q, columnStarts, headings, pageHeight) {
  const ys = [];
  for (const b of columnStarts) if (b !== q && b.y > q.y + 1) ys.push(b.y);
  for (const h of headings) if (h.y > q.y + 1) ys.push(h.y);
  return ys.length ? Math.min(...ys) : pageHeight;
}

/** 页脚「第 4 页 共 10 页」「4 / 10」之类不能算题目内容，否则题框又切到页底 */
function isPageFooterLine(str) {
  const s = String(str ?? '').trim();
  return /^第?\s*\d+\s*页?\s*(?:\/\s*\d+)?$/.test(s)
    || /第\s*\d+\s*页\s*共\s*\d+\s*页/.test(s);
}

/** 矢量合并偶尔会产生跨半页/整栏的巨框，那是版面噪声，不是题目里的图 */
function isOversizedGraphic(b, pageHeight, columnLeft, columnRight) {
  if (!b) return true;
  const h = Math.abs(Number(b.h) || 0);
  const w = Math.abs(Number(b.w) || 0);
  const colW = Math.max(1, columnRight - columnLeft);
  if (h > pageHeight * 0.7) return true;
  return w > colW * 0.98 && h > pageHeight * 0.35;
}

/**
 * 页面最后一题的下边界：收到本题实际内容末尾，而不是整页页底。
 * 真题里 26–30 题常各占一页，下面整页空白 + 页脚全被切进来，图大得没法看。
 */
export function tightenQuestionBottom({
  q, items = [], graphics = [], top, nextY, pageHeight,
  columnLeft, columnRight, pad = 14, minHeight = 60,
} = {}) {
  if (nextY < pageHeight - 1) return Math.min(pageHeight - 8, nextY - 6); // 后面还有题/标题：原边界不动
  let maxY = top;
  for (const it of items) {
    if (it.y2 <= top || it.y >= pageHeight || isPageFooterLine(it.str)) continue;
    if (it.x2 < columnLeft - 4 || it.x > columnRight + 4) continue;
    maxY = Math.max(maxY, it.y2);
  }
  for (const b of graphics) {
    if (!b || b.y + b.h <= top || b.y >= pageHeight) continue;
    if (isOversizedGraphic(b, pageHeight, columnLeft, columnRight)) continue;
    if (b.x + b.w < columnLeft - 4 || b.x > columnRight + 4) continue;
    maxY = Math.max(maxY, b.y + b.h);
  }
  let bottom = Math.min(pageHeight - 8, Math.ceil(maxY + pad));
  if (bottom - top < minHeight) bottom = Math.min(pageHeight - 8, top + minHeight);
  return bottom;
}

/**
 * 把题框的左右边界收到「这道题实际占的地方」。
 *
 * 老口径直接 left=题号x、right=整栏右边，短题右边会空出一大片（真题 26–30 题尤其明显）。
 * 新口径只认本题 y 区间内的文字行 + 图形/表格框，并夹在本栏内；
 * 图形也参与，保证「题目完整」优先于「切得紧」。
 */
export function tightenQuestionBox({
  q, items = [], graphics = [], top, bottom, columnLeft, columnRight,
  pageHeight = Infinity, pad = 12, minWidth = 120,
} = {}) {
  const left0 = Math.max(columnLeft, Math.min(Number(q?.x) || columnLeft, columnRight));
  const right0 = Math.max(left0, Math.min(columnRight, Number(q?.x2) || columnRight));
  let minX = left0;
  let maxX = right0;
  for (const it of items) {
    if (!(it.y2 > top && it.y < bottom)) continue;
    if (isPageFooterLine(it.str)) continue;
    if (it.x2 < columnLeft - 4 || it.x > columnRight + 4) continue;
    minX = Math.min(minX, it.x);
    maxX = Math.max(maxX, it.x2);
  }
  for (const b of graphics) {
    if (!b || !(b.y + b.h > top && b.y < bottom)) continue;
    if (isOversizedGraphic(b, pageHeight, columnLeft, columnRight)) continue;
    // 图形主要部分不在本题区间里就不并进来，免得跨题的表格线把框撑回整栏
    const overlap = Math.min(b.y + b.h, bottom) - Math.max(b.y, top);
    if (overlap < Math.max(8, b.h * 0.5)) continue;
    if (b.x + b.w < columnLeft - 4 || b.x > columnRight + 4) continue;
    minX = Math.min(minX, b.x);
    maxX = Math.max(maxX, b.x + b.w);
  }
  let x1 = Math.max(columnLeft, Math.floor(minX - pad));
  let x2 = Math.min(columnRight, Math.ceil(maxX + pad));
  if (x2 - x1 < minWidth) {
    // 题号独占一行、或选项极短时别切成窄条：以已有内容为中间往两侧补够宽度
    const mid = (x1 + x2) / 2;
    x1 = Math.max(columnLeft, Math.floor(mid - minWidth / 2));
    x2 = Math.min(columnRight, Math.ceil(x1 + minWidth));
    x1 = Math.max(columnLeft, x2 - minWidth);
  }
  if (x2 - x1 < 40) return null;
  return { x: x1, w: x2 - x1 };
}

/**
 * 同时渲染页图 + 提取文字坐标，用于"不 OCR 的按题号切图"。
 * 返回 [{ image, width, height, boxes:[{no,x,y,w,h}] }]
 */
export async function renderPdfPagesWithText(bytes, { scale = 2, maxPages = 30, onPage, onlyNo = null, onlyPages = null } = {}) {
  if (typeof document === 'undefined') throw new Error('这个功能只能在浏览器里用（需要 canvas）');
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: copyPdfBytes(bytes),
    isEvalSupported: false,
    cMapUrl: vendorUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: vendorUrl('standard_fonts/'),
  }).promise;
  const cap = Number(maxPages) > 0 ? Number(maxPages) : Infinity;
  const total = Math.min(doc.numPages, cap);
  // 切一道题只需要它自己那一两页：整份卷逐页 render + toDataURL 在 10 页真卷上实测 5.7 秒，
  // 每点一次「下一题」都全量重画，老师就得干等。只画指定页，页码跟着原页走。
  const wanted = Array.isArray(onlyPages) && onlyPages.length
    ? new Set(onlyPages.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0))
    : null;
  const out = [];
  for (let p = 1; p <= total; p++) {
    if (wanted && !wanted.has(p)) continue;
    onPage?.(p, total);
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    // 页图只用来框选和裁题，不需要无损；JPEG 0.92 能把 30 页常驻内存压下一个量级
    const image = canvas.toDataURL('image/jpeg', 0.92);
    const text = await page.getTextContent().catch(() => ({ items: [] }));
    // 图形的 bbox 也要参与切题：题目里的图/表若比文字宽，按文字收框会把图切掉。
    // 一页只扫一次绘制指令，切一道题通常只渲染 1~2 页，开销可接受。
    const graphicBoxes = await pageBoxes(page, viewport, pdfjs).catch(() => null);
    const graphics = graphicBoxes
      ? [...graphicBoxes.images, ...graphicBoxes.vectors, ...graphicBoxes.tables]
      : [];
    const rawItems = [];
    for (const it of text.items ?? []) {
      const str = String(it.str ?? '').replace(/\s+/g, ' ').trim();
      if (!str) continue;
      const tr = it.transform ?? [1, 0, 0, 1, 0, 0];
      const [x1, y1] = viewport.convertToViewportPoint(tr[4], tr[5]);
      const [x2, y2] = viewport.convertToViewportPoint(tr[4] + (Number(it.width) || 0), tr[5] + (Number(it.height) || 0));
      rawItems.push({ str, x: Math.min(x1, x2), y: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) });
    }
    // 先拼成逻辑行再找题号：题号被拆成多个 item 的卷子才不会漏题
    const items = mergeLineItems(rawItems, canvas.width / 2);
    const starts = items.filter((it) => isQuestionStartLine(it.str));
    // 大题标题也是边界：第 25 题下面紧跟“三、简答题”时，不能把标题切进第 25 题。
    const headings = items.filter((it) => /^[一二三四五六七八九十百]+\s*[、.．]/.test(it.str));
    const mid = canvas.width / 2;
    const byColumn = (list) => list.filter((it) => it.x < mid).sort((a, b) => a.y - b.y).concat(list.filter((it) => it.x >= mid).sort((a, b) => a.y - b.y));
    const leftStarts = starts.filter((it) => it.x < mid);
    const rightStarts = starts.filter((it) => it.x >= mid);
    const columns = leftStarts.length >= 2 && rightStarts.length >= 2
      ? [byColumn(starts).filter((it) => it.x < mid), byColumn(starts).filter((it) => it.x >= mid)]
      : [byColumn(starts)];
    const boxes = [];
    for (let ci = 0; ci < columns.length; ci++) {
      const col = columns[ci];
      for (const q of col) {
        const top = Math.max(8, q.y - 8);
        // 下边界只在同栏里找；标题仍全局截断。别再用整页按 y 排序的边界（双栏会截错）。
        const nextY = nextBoundaryY(q, col, headings, canvas.height);
        // 只在自己这一栏里收框：左界仍避开密封线，右界不再吃到整栏边。
        const columnLeft = columns.length === 2
          ? (ci === 0 ? Math.max(2, q.x - 24) : Math.round(mid))
          : Math.max(2, q.x - 24);
        const columnRight = columns.length === 2
          ? (ci === 0 ? Math.round(mid) - 4 : canvas.width - 2)
          : canvas.width - 2;
        const no = String(q.str.match(/^\d{1,3}/)?.[0] ?? '');
        if (onlyNo && no !== String(onlyNo)) continue;   // 只切指定的一道题，别让同号说明/邻题抢框
        // 页面最后一题：收到内容末尾，别把整页空白和页脚切进来。
        const bottom = tightenQuestionBottom({
          q, items, graphics, top, nextY, pageHeight: canvas.height, columnLeft, columnRight,
        });
        const tight = tightenQuestionBox({
          q, items, graphics, top, bottom, columnLeft, columnRight, pageHeight: canvas.height,
        });
        if (!tight) continue;
        boxes.push({ no, x: tight.x, y: top, w: tight.w, h: bottom - top });
      }
    }
    out.push({ page: p, image, width: canvas.width, height: canvas.height, boxes });
    page.cleanup?.();
  }
  await doc.destroy();
  return out;
}
