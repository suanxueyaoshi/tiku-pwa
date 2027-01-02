// 校对页原件对照：PDF/图片光栅原页 + Word 本地排版预览
// ---------------------------------------------------------------------------
// 为什么需要：所有争议（公式对不对、图挂错没、跨页漏没）都应该能回到原始文件核对。
// 做法：导入时把原文凭证存进 sourceDoc；PDF/图片按原页呈现，Word 使用本地 docx-preview
//       根据 DOCX 排版信息生成只读页面预览。Word 预览不是 Word 软件截图，也不冒充像素级原图。
//
// 铁律：**没有原始文件凭证就不显示伪造页面**。PDF/图片没有真实页面图时显示错误；
//       Word 渲染失败时保留原始 DOCX 下载入口，不拿解析后的题目内容冒充原件。
// 上限：PDF 超过 20MB 导入时就不存了（见 importer/saveSourceDoc），这边只看 kind。
import * as data from '../../modules/data/index.js';
import { toast } from '../../modules/shell/index.js';
import { humanError } from '../../ui/errors.js';
import { pageSpanOf } from '../../modules/proof/cross-page.js';
import { openImageZoom } from './dialogs.js';
import { normalizeBbox } from '../../modules/importer/provenance.js';
import { openCropImage } from '../../ui/crop-image.js';
import { cleanCrop } from '../../modules/ocr/regions.js';

/** sourceDocId → { kind, name, dataUrl }；同一个文档只读一次 */
const cache = new Map();
/** 原页页图 + 题号框的缓存：PDF 逐页渲染很贵，同一份卷的同一页只画一次 */
const pageCache = new Map();
const originalPageCache = new Map();
const pdfPageCountCache = new Map();

function dataUrlToBytes(dataUrl) {
  const m = /^data:[^;,]*;base64,(.*)$/.exec(String(dataUrl ?? ''));
  if (!m) return null;
  const bin = atob(m[1]);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** 读原文凭证；没有 / 读失败都返回 null（调用方当作「没有凭证」） */
export async function loadSourceDoc(id) {
  const key = String(id ?? '');
  if (!key) return null;
  if (cache.has(key)) return cache.get(key);
  let rec = null;
  try {
    rec = await data.get('sourceDoc', key);
  } catch {
    rec = null;
  }
  const out = rec
    ? { kind: rec.kind || 'docx', name: rec.name || '原文档', dataUrl: rec.dataUrl || '', size: rec.size || 0 }
    : null;
  cache.set(key, out);
  return out;
}

/**
 * 这道题能不能「看原页」。
 * @returns {Promise<{ok:boolean, kind?:string, name?:string}>}
 */
export async function canShowSourcePage(d) {
  if (!d?.page && !d?.sourcePage && !d?.sourcePages?.length) return { ok: false, reason: '没有页码' };
  const doc = await loadSourceDoc(d.sourceDocId || d.source_file);
  if (!doc?.dataUrl) return { ok: false, reason: '没有原文凭证' };
  if (doc.kind === 'pdf' || doc.kind === 'image') return { ok: true, kind: doc.kind, name: doc.name };
  return { ok: false, reason: 'Word 没有页面图' };
}

/** 把多页图片上下拼成一张（跨页题一次看全，不用自己翻页） */
export function stitchImages(images = []) {
  if (images.length <= 1) return images[0] ?? '';
  return new Promise((resolve) => {
    const imgs = [];
    let left = images.length;
    images.forEach((src, i) => {
      const im = new Image();
      im.onload = () => {
        imgs[i] = im;
        left -= 1;
        if (left) return;
        const gap = 14;
        const w = Math.max(...imgs.map((x) => x.width));
        const h = imgs.reduce((n, x) => n + x.height, 0) + gap * (imgs.length - 1);
        const cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        let y = 0;
        for (const x of imgs) {
          ctx.drawImage(x, Math.round((w - x.width) / 2), y);
          y += x.height + gap;
        }
        resolve(cv.toDataURL('image/png'));
      };
      im.onerror = () => resolve(images[0] ?? '');     // 拼不了就退回第一页，别整个失败
      im.src = src;
    });
  });
}

/**
 * 取这道题所在页的图（给「AI 认公式」当输入）。
 * 只取前两页：再长图太大、模型也看不过来，而且跨三页的题本来就是切题出了问题。
 * Word 卷没有页面图，返回 ''（调用方当「没有可用图」处理，不造假）。
 */
export async function pageImageOf(d, { scale = 2 } = {}) {
  const doc = await loadSourceDoc(d?.sourceDocId || d?.source_file);
  if (!doc?.dataUrl) return '';
  if (doc.kind === 'image') return doc.dataUrl;
  if (doc.kind !== 'pdf') return '';
  const bytes = dataUrlToBytes(doc.dataUrl);
  if (!bytes) return '';
  const mappedPages = d?.sourceMappingStatus === 'teacher-confirmed'
    ? (Array.isArray(d?.sourcePages) && d.sourcePages.length
      ? d.sourcePages.map(Number).filter((page) => Number.isInteger(page) && page > 0)
      : Number(d?.sourcePage) > 0 ? [Number(d.sourcePage)] : [])
    : Number(d?.sourceCropPage) > 0 ? [Number(d.sourceCropPage)] : [];
  const pages = mappedPages.length ? mappedPages : pageSpanOf(d).pages;
  const { renderPdfPage } = await import('../../modules/parser/pdf.js');
  const shots = [];
  for (const p of pages.slice(0, 2)) {
    const img = await renderPdfPage(bytes, p, { scale }).catch(() => '');
    if (img) shots.push(img);
  }
  if (!shots.length) return '';
  return stitchImages(shots);
}

/**
 * 返回待校对题目对应的原件页面预览。
 * PDF 只渲染题目记录的页码范围；图片直接使用原图；DOCX 由独立的本地只读渲染器呈现，
 * 并保留原始文件下载入口。
 */
export async function originalPagesOf(d, { scale = 1.5, onProgress, pageOverride = null } = {}) {
  const doc = await loadSourceDoc(d?.sourceDocId || d?.source_file);
  if (!doc?.dataUrl) return { ok: false, reason: '原始文件没有保存', kind: '' };
  if (doc.kind === 'image') {
    return { ok: true, kind: 'image', name: doc.name, pages: [{ page: 1, image: doc.dataUrl }], pageCount: 1, originalDataUrl: doc.dataUrl };
  }
  if (doc.kind === 'pdf') {
    const bytes = dataUrlToBytes(doc.dataUrl);
    if (!bytes) return { ok: false, reason: '原始 PDF 文件无法读取', kind: 'pdf', name: doc.name };
    const { pdfPageCount, renderPdfPage } = await import('../../modules/parser/pdf.js');
    const docKey = String(d?.sourceDocId || d?.source_file || '');
    let pageCount = pdfPageCountCache.get(docKey);
    if (!pageCount) {
      pageCount = await pdfPageCount(bytes);
      pdfPageCountCache.set(docKey, pageCount);
    }
    const requested = Number(pageOverride);
    const mappedPages = d?.sourceMappingStatus === 'teacher-confirmed'
      ? (Array.isArray(d?.sourcePages) && d.sourcePages.length
        ? d.sourcePages.map(Number).filter((page) => Number.isInteger(page) && page > 0)
        : Number(d?.sourcePage) > 0 ? [Number(d.sourcePage)] : [])
      : Number(d?.sourceCropPage) > 0 ? [Number(d.sourceCropPage)] : [];
    const initialPages = mappedPages.length ? mappedPages : pageSpanOf(d).pages;
    const pageNumbers = Number.isInteger(requested) && requested > 0
      ? [Math.min(pageCount, requested)]
      : [...new Set(initialPages.map((page) => Math.min(pageCount, page)))];
    const pages = [];
    for (const page of pageNumbers) {
      onProgress?.(`正在呈现原件第 ${page} 页…`);
      const cacheKey = `${docKey}|${page}|${scale}`;
      let image = originalPageCache.get(cacheKey) || '';
      if (!image) {
        image = await renderPdfPage(bytes, page, { scale }).catch(() => '');
        if (image) {
          if (originalPageCache.size >= 24) originalPageCache.delete(originalPageCache.keys().next().value);
          originalPageCache.set(cacheKey, image);
        }
      }
      if (image) pages.push({ page, image });
    }
    return pages.length
      ? { ok: true, kind: 'pdf', name: doc.name, pages, pageCount, originalDataUrl: doc.dataUrl }
      : { ok: false, reason: '原始 PDF 页面呈现失败', kind: 'pdf', name: doc.name };
  }
  return {
    ok: true, kind: 'docx', name: doc.name, pages: [],
    originalDataUrl: doc.dataUrl,
    reason: '已保存原始 Word 文件；页面预览由 renderDocxOriginal 使用本地渲染组件生成。',
  };
}

let docxVendorPromise = null;
function loadLocalScript(fileName) {
  const key = `tiku-${fileName}`;
  const existing = document.querySelector(`script[data-tiku-vendor="${key}"]`);
  if (existing?.dataset.loaded === '1') return Promise.resolve();
  if (existing?.dataset.loading === '1') {
    return new Promise((resolve, reject) => {
      existing.addEventListener('load', resolve, { once: true });
      existing.addEventListener('error', reject, { once: true });
    });
  }
  return new Promise((resolve, reject) => {
    const script = existing || document.createElement('script');
    script.src = new URL(`../../vendor/${fileName}`, import.meta.url).href;
    script.dataset.tikuVendor = key;
    script.dataset.loading = '1';
    script.onload = () => { script.dataset.loaded = '1'; delete script.dataset.loading; resolve(); };
    script.onerror = () => { delete script.dataset.loading; reject(new Error(`Word 预览组件加载失败：${fileName}`)); };
    if (!existing) document.head.append(script);
  });
}

/**
 * 在本机浏览器中只读呈现 DOCX。依赖随产品打包的本地 docx-preview + JSZip，
 * 不把用户文件上传到第三方；Word 页面是依据原 DOCX 排版信息生成的视觉预览，
 * 不是声称与 Microsoft Word 像素级完全相同的截图。
 */
async function loadDocxRenderer() {
  if (!docxVendorPromise) {
    docxVendorPromise = (async () => {
      await loadLocalScript('jszip.min.js');
      await loadLocalScript('docx-preview.js');
      if (!window.docx?.renderAsync) throw new Error('Word 预览组件未正确加载');
      return window.docx;
    })().catch((error) => { docxVendorPromise = null; throw error; });
  }
  return docxVendorPromise;
}

export async function renderDocxOriginal(d, container, { onPageSelect } = {}) {
  const doc = await loadSourceDoc(d?.sourceDocId || d?.source_file);
  if (!doc?.dataUrl || doc.kind !== 'docx') throw new Error('找不到原始 Word 文件');
  if (!container) throw new Error('缺少 Word 预览区域');
  const bytes = dataUrlToBytes(doc.dataUrl);
  if (!bytes) throw new Error('原始 Word 文件无法读取');
  const renderer = await loadDocxRenderer();
  container.replaceChildren();
  await renderer.renderAsync(bytes, container, container, {
    className: 'docx',
    inWrapper: true,
    ignoreWidth: false,
    ignoreHeight: false,
    ignoreFonts: false,
    breakPages: true,
    ignoreLastRenderedPageBreak: false,
    renderHeaders: true,
    renderFooters: true,
    renderFootnotes: true,
    renderEndnotes: true,
    renderComments: false,
    renderAltChunks: false,
    useBase64URL: true,
  });
  const pages = [...container.querySelectorAll('.docx')];
  if (!pages.length) throw new Error('Word 预览组件没有生成可查看的页面；请下载原始 DOCX 在 Word 中核对');
  let selectedPages = d?.sourceMappingStatus === 'teacher-confirmed'
    ? (Array.isArray(d?.sourcePages) && d.sourcePages.length
      ? d.sourcePages : (d?.sourcePage ? [d.sourcePage] : [])).map(Number)
    : [];
  const paintPageMarks = () => {
    pages.forEach((page, index) => {
      const button = page.querySelector('.pu-docx-page-mark');
      if (!button) return;
      const selected = selectedPages.includes(index + 1);
      button.textContent = selected ? '取消本题原页' : '标记为本题原页';
      button.classList.toggle('btn-primary', selected);
    });
  };
  pages.forEach((page, index) => {
    const pageNo = index + 1;
    page.dataset.tikuOriginalPage = String(pageNo);
    const mark = document.createElement('button');
    mark.type = 'button';
    mark.className = 'btn btn-xs pu-docx-page-mark';
    mark.title = '人工确认：这道题出现在当前 Word 页面；跨页题可以标记多个页面';
    mark.addEventListener('click', async () => {
      const previous = [...selectedPages];
      selectedPages = selectedPages.includes(pageNo)
        ? selectedPages.filter((item) => item !== pageNo)
        : [...selectedPages, pageNo].sort((a, b) => a - b);
      paintPageMarks();
      pages.forEach((item) => {
        const button = item.querySelector('.pu-docx-page-mark');
        if (button) button.disabled = true;
      });
      try {
        const saved = await onPageSelect?.(pageNo, [...selectedPages]);
        if (saved === false) selectedPages = previous;
      } catch {
        selectedPages = previous;
      } finally {
        paintPageMarks();
        pages.forEach((item) => {
          const button = item.querySelector('.pu-docx-page-mark');
          if (button) button.disabled = false;
        });
      }
    });
    page.prepend(mark);
  });
  paintPageMarks();
  return { name: doc.name, pageCount: pages.length, fidelity: 'layout-preview' };
}

/**
 * 打开这一题所在的原始页面。
 * 跨页题（一道题排到两页）会一次渲染 [page, pageEnd]，上下拼成一张，
 * 不然老师看到半道题会以为漏了内容——真题里三成以上的题是跨页的。
 */
export async function openSourcePage(d, { onProgress } = {}) {
  const mappedPages = d?.sourceMappingStatus === 'teacher-confirmed'
    ? (Array.isArray(d?.sourcePages) && d.sourcePages.length
      ? d.sourcePages.map(Number).filter((page) => Number.isInteger(page) && page > 0)
      : Number(d?.sourcePage) > 0 ? [Number(d.sourcePage)] : [])
    : Number(d?.sourceCropPage) > 0 ? [Number(d.sourceCropPage)] : [];
  const span = pageSpanOf(d);
  const pages = mappedPages.length ? mappedPages : span.pages;
  const from = pages[0] ?? span.from;
  const to = pages[pages.length - 1] ?? span.to;
  const doc = await loadSourceDoc(d?.sourceDocId || d?.source_file);
  if (!doc?.dataUrl) {
    toast('这份材料没有原文凭证（Word 导入没有页面图）；想核对内容可点「双通道互校」看未切题原文');
    return false;
  }
  const label = pages.length > 1 ? `第 ${pages.join('、')} 页` : `第 ${from} 页`;
  if (doc.kind === 'image') {
    openImageZoom({ title: `${label} · ${doc.name}`, src: doc.dataUrl, width: '1100px', zoomable: true });
    return true;
  }
  if (doc.kind !== 'pdf') {
    toast('这份材料不是 PDF/图片，没有页面图可看');
    return false;
  }
  const bytes = dataUrlToBytes(doc.dataUrl);
  if (!bytes) {
    toast('原文凭证读不出来（可能已损坏），请重新导入这份 PDF');
    return false;
  }
  try {
    const { renderPdfPage } = await import('../../modules/parser/pdf.js');
    const shots = [];
    for (const p of pages) {
      onProgress?.(`正在渲染第 ${p} 页${pages.length > 1 ? `（共 ${pages.length} 页）` : ''}…`);
      const img = await renderPdfPage(bytes, p, { scale: 2 });
      if (!img) throw new Error(`第 ${p} 页没有渲染出内容`);
      shots.push(img);
    }
    const src = await stitchImages(shots);
    if (!src) throw new Error('没有渲染出内容');
    openImageZoom({ title: `${label} · ${doc.name}`, src, width: '1100px', zoomable: true });
    return true;
  } catch (e) {
    toast(`${label}渲染失败：${humanError(e, '未知原因')}`);
    return false;
  }
}

/**
 * PDF 页图 + 题号框：按文档 + 缩放 + 页码集合缓存。
 * 10 页真卷整份渲染实测 5.7 秒；只渲染本题所在页约 0.6 秒，再缓存复用。
 */
async function pdfPagesOf(d, bytes, { scale, maxPages, pages }) {
  const key = [String(d?.sourceDocId || d?.source_file || ''), String(d?.page || ''), scale, maxPages, (pages || []).join(',')].join('|');
  if (pageCache.has(key)) return pageCache.get(key);
  const { renderPdfPagesWithText } = await import('../../modules/parser/pdf.js');
  const shot = await renderPdfPagesWithText(bytes, { scale, maxPages, onlyPages: pages });
  if (pageCache.size >= 8) pageCache.delete(pageCache.keys().next().value);
  pageCache.set(key, shot);
  return shot;
}

/**
 * 现场把这一题从原页切出来（第3批 · 切图对照的第二只眼）。
 * 走 pdf.js 文字层定位题号 + 本地 canvas 裁图：不联网、不调 AI、不用 OCR。
 * 返回 [{ image, page(1-based), no }]；Word 卷/无文字层返回空数组，调用方据此隐藏这一路。
 */
export async function cropQuestionImages(d, { scale = 2.5, maxPages = 40 } = {}) {
  const doc = await loadSourceDoc(d?.sourceDocId || d?.source_file);
  if (!doc?.dataUrl || doc.kind !== 'pdf') return [];
  const bytes = dataUrlToBytes(doc.dataUrl);
  if (!bytes) return [];
  try {
    const { pageCropper } = await import('../../modules/ocr/regions.js');
    const wanted = String(d?.no ?? '').replace(/[.．、)）]/g, '').replace(/^0+(?=\d)/, '').trim();
    const from = Number(d?.page ?? 0);
    const to = Number(d?.pageEnd ?? from);
    const lo = Math.max(1, from || 1);
    const hi = Math.min(maxPages, Math.max(lo, to || lo));
    const pageNums = [];
    for (let p = lo; p <= hi; p += 1) pageNums.push(p);
    const pages = await pdfPagesOf(d, bytes, { scale, maxPages, pages: pageNums });
    const out = [];
    for (const pg of pages) {
      const draftPage = Number(pg.page) || 0;
      // 同号若还有漏网的说明行，取更高的那个框：真题一道题至少两行，说明一般只有一行。
      const box = (pg.boxes ?? [])
        .filter((b) => String(b.no ?? '') === wanted)
        .sort((a, b) => b.h - a.h)[0];
      if (!box) continue;
      const pc = await pageCropper(pg.image);
      if (!pc) continue;
      const raw = pc.crop([box.x, box.y, box.x + box.w, box.y + box.h],
        { pad: 4, mime: 'image/jpeg', quality: 0.92 });
      if (raw) out.push({ image: raw, page: draftPage, no: wanted });
    }
    return out;
  } catch {
    return []; // 切不出来就当这一路不可用，绝不造假图
  }
}

/**
 * 给校对页「原卷切图卡」用：把这一题从原文凭证里切出一张图。
 * PDF 走文字层题号定位（cropQuestionImages）；图片走已有 bbox。
 * 返回 { image, page, no, sourceName, box }；切不出来就 null，绝不拿文字渲染图冒充原卷。
 */
/** 载入位图；超时按失败处理，避免 SVG 转图既不 onload 也不 onerror 时把自动切图永远卡住。 */
function loadImageWithTimeout(src, ms = 8000) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; reject(new Error('页面转图超时')); } }, ms);
    im.onload = () => { if (!done) { done = true; clearTimeout(timer); resolve(im); } };
    im.onerror = () => { if (!done) { done = true; clearTimeout(timer); reject(new Error('页面转图失败')); } };
    im.src = src;
  });
}

const docxLayoutFailures = new Set();

const docxPageBitmapCache = new Map();

/**
 * 把 Word 排版预览的某一页拍成位图（全部在本机浏览器完成，不联网、不收费）。
 * 它只是「排版渲染后的截图」，不是 Microsoft Word 原生输出，也不是原卷扫描图；
 * 任何一步失败返回 ''，调用方不能造假图。
 */
export async function docxPageImageOf(d, pageNo = 1) {
  if (typeof document === 'undefined' || typeof XMLSerializer === 'undefined') return '';
  const doc = await loadSourceDoc(d?.sourceDocId || d?.source_file);
  if (!doc?.dataUrl || doc.kind !== 'docx') return '';
  const bytes = dataUrlToBytes(doc.dataUrl);
  if (!bytes) return '';
  const wantedPage = Math.max(1, Math.round(Number(pageNo) || 1));
  const cacheKey = `${String(d?.sourceDocId || d?.source_file || '')}|${wantedPage}|${doc.dataUrl.length}`;
  if (docxPageBitmapCache.has(cacheKey)) return docxPageBitmapCache.get(cacheKey);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:900px;background:#fff;visibility:hidden;pointer-events:none;z-index:-1;';
  document.body.appendChild(host);
  try {
    const renderer = await loadDocxRenderer();
    await renderer.renderAsync(bytes, host, host, {
      className: 'docx', inWrapper: true, ignoreWidth: false, ignoreHeight: false, ignoreFonts: false,
      breakPages: true, ignoreLastRenderedPageBreak: false, renderHeaders: true, renderFooters: true,
      renderFootnotes: true, renderEndnotes: true, renderComments: false, renderAltChunks: false, useBase64URL: true,
    });
    const pages = [...host.querySelectorAll('.docx')];
    const pageEl = pages[wantedPage - 1];
    if (!pageEl) return '';
    const width = Math.max(200, Math.ceil(pageEl.offsetWidth || pageEl.getBoundingClientRect().width || 800));
    const height = Math.max(200, Math.ceil(pageEl.offsetHeight || pageEl.scrollHeight || 1100));
    const styles = [...host.querySelectorAll('style')]
      .map((el) => `<style>${String(el.textContent || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</style>`).join('');
    const pageXml = new XMLSerializer().serializeToString(pageEl);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
      + `<foreignObject x="0" y="0" width="${width}" height="${height}">`
      + `<div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;width:${width}px;height:${height}px;background:#fff;">`
      + styles + pageXml + '</div></foreignObject></svg>';
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    let img;
    try {
      img = await loadImageWithTimeout(url, 10000);
    } finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
    // 拍照倍率按宽 1600 像素封顶，清晰够框选又不至于过大
    const ratio = Math.max(1, Math.min(2.5, 1600 / width));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/png');
    if (!String(dataUrl).startsWith('data:image/')) return '';
    if (docxPageBitmapCache.size >= 12) docxPageBitmapCache.delete(docxPageBitmapCache.keys().next().value);
    docxPageBitmapCache.set(cacheKey, dataUrl);
    return dataUrl;
  } catch {
    return '';
  } finally {
    host.remove();
  }
}

const docxLayoutCache = new Map();

function loadBitmapImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('位图加载失败'));
    im.src = src;
  });
}

/** 把 Word 原文件在本机排版成预览页，同时记录每页每段的坐标（用于按题号自动找位置）。缓存当前 1~2 份文件。 */
async function buildDocxLayout(d) {
  if (typeof document === 'undefined' || typeof XMLSerializer === 'undefined') return null;
  const doc = await loadSourceDoc(d?.sourceDocId || d?.source_file);
  if (!doc?.dataUrl || doc.kind !== 'docx') return null;
  const bytes = dataUrlToBytes(doc.dataUrl);
  if (!bytes) return null;
  const key = `${String(d?.sourceDocId || d?.source_file || '')}|${doc.dataUrl.length}`;
  if (docxLayoutCache.has(key)) return docxLayoutCache.get(key);
  if (docxLayoutFailures.has(key)) return null;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:900px;background:#fff;visibility:hidden;pointer-events:none;z-index:-1;';
  document.body.appendChild(host);
  try {
    const renderer = await loadDocxRenderer();
    await renderer.renderAsync(bytes, host, host, {
      className: 'docx', inWrapper: true, ignoreWidth: false, ignoreHeight: false, ignoreFonts: false,
      breakPages: true, ignoreLastRenderedPageBreak: false, renderHeaders: true, renderFooters: true,
      renderFootnotes: true, renderEndnotes: true, renderComments: false, renderAltChunks: false, useBase64URL: true,
    });
    const pageEls = [...host.querySelectorAll('.docx')];
    const pages = [];
    for (let pi = 0; pi < pageEls.length; pi += 1) {
      const pageEl = pageEls[pi];
      const width = Math.max(200, Math.ceil(pageEl.offsetWidth || 800));
      const height = Math.max(200, Math.ceil(pageEl.offsetHeight || 1100));
      const pageRect = pageEl.getBoundingClientRect();
      const blocks = [];
      const blockEls = [...pageEl.querySelectorAll('p, table, h1, h2, h3, h4, h5, h6, li')]
        .filter((elx) => elx.tagName === 'TABLE' || !elx.closest('table'));
      for (const elx of blockEls) {
        const text = String(elx.textContent || '').replace(/\s+/g, ' ').trim();
        const r = elx.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        if (!text && !elx.querySelector('img, svg, math, canvas')) continue;
        blocks.push({ text, x: r.left - pageRect.left, y: r.top - pageRect.top, w: r.width, h: r.height });
      }
      const styles = [...host.querySelectorAll('style')]
        .map((el) => `<style>${String(el.textContent || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</style>`).join('');
      const pageXml = new XMLSerializer().serializeToString(pageEl);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
        + `<foreignObject x="0" y="0" width="${width}" height="${height}">`
        + `<div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;width:${width}px;height:${height}px;background:#fff;">`
        + styles + pageXml + '</div></foreignObject></svg>';
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      let img;
      try {
        img = await loadImageWithTimeout(url, 10000);
      } finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
      const ratio = Math.max(1, Math.min(2.5, 1600 / width));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const bitmap = canvas.toDataURL('image/png');
      if (!String(bitmap).startsWith('data:image/')) continue;
      const image = await loadBitmapImage(bitmap);
      pages.push({ page: pi + 1, width, height, ratio, image, blocks });
    }
    if (!pages.length) { docxLayoutFailures.add(key); return null; }
    const layout = { name: doc.name || '', pages };
    if (docxLayoutCache.size >= 2) docxLayoutCache.delete(docxLayoutCache.keys().next().value);
    docxLayoutCache.set(key, layout);
    return layout;
  } catch {
    docxLayoutFailures.add(key);
    return null;
  } finally {
    host.remove();
  }
}

/** 在排版预览里按题号找这道题的起止段落，换算成每页要裁的矩形（跨页会得到多段）。 */
function docxQuestionRanges(layout, d) {
  const rawNo = String(d?.no ?? '').trim().replace(/[.．、)）\s]/g, '');
  if (!rawNo || !/^\d+$/.test(rawNo)) return null;
  const blocks = [];
  layout.pages.forEach((pg, pi) => pg.blocks.forEach((b) => blocks.push({ ...b, pi })));
  const escNo = rawNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reStrong = new RegExp('^\\s*' + escNo + '\\s*[\\.．、)）]');
  const reLoose = new RegExp('^\\s*' + escNo + '\\s+\\S');
  let candidates = blocks.map((b, i) => ({ b, i })).filter((x) => reStrong.test(x.b.text));
  if (!candidates.length) candidates = blocks.map((b, i) => ({ b, i })).filter((x) => reLoose.test(x.b.text));
  if (!candidates.length) return null;
  const plain = (t) => String(t || '').replace(/\$[^$]*\$/g, '').replace(/\\[a-zA-Z]+/g, '').replace(/[\s{}^_]/g, '');
  const stemHead = plain(d?.stem).slice(0, 8);
  let startIdx = candidates[0].i;
  if (stemHead.length >= 4) {
    const hit = candidates.find((x) => plain(blocks.slice(x.i, x.i + 4).map((b) => b.text).join('')).includes(stemHead.slice(0, 4)));
    if (hit) startIdx = hit.i;
  }
  const nextQ = /^\s*(\d{1,3})\s*[\.．、)）]\s*\S/;
  let endIdx = blocks.length - 1;
  for (let i = startIdx + 1; i < blocks.length; i += 1) {
    const m = nextQ.exec(blocks[i].text);
    if (!m) continue;
    const n = Number(m[1]);
    if (n > 0 && n !== Number(rawNo)) { endIdx = i - 1; break; }
  }
  if (endIdx < startIdx) endIdx = startIdx;
  const byPage = new Map();
  for (let i = startIdx; i <= endIdx; i += 1) {
    const b = blocks[i];
    if (!byPage.has(b.pi)) byPage.set(b.pi, []);
    byPage.get(b.pi).push(b);
  }
  const out = [];
  for (const [pi, arr] of byPage) {
    const pg = layout.pages[pi];
    const x1 = Math.max(0, Math.min(...arr.map((b) => b.x)) - 4);
    const y1 = Math.max(0, Math.min(...arr.map((b) => b.y)) - 4);
    const x2 = Math.min(pg.width, Math.max(...arr.map((b) => b.x + b.w)) + 4);
    const y2 = Math.min(pg.height, Math.max(...arr.map((b) => b.y + b.h)) + 4);
    if (x2 - x1 < 10 || y2 - y1 < 10) continue;
    out.push({ pi, page: pg.page, x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
  }
  return out.length ? out : null;
}

/** Word 题自动切图：按题号在排版预览里定位 → 从整页位图裁出这一题 → 去白边调画质。失败返回 null（保留手动框选兜底）。 */
export async function autoCropDocxForDraft(d) {
  try {
    const layout = await buildDocxLayout(d);
    if (!layout?.pages?.length) return null;
    const ranges = docxQuestionRanges(layout, d);
    if (!ranges?.length) return null;
    const images = [];
    const pagesUsed = [];
    for (const r of ranges.slice(0, 3)) {
      const pg = layout.pages[r.pi];
      const sx = Math.max(0, Math.floor(r.x * pg.ratio));
      const sy = Math.max(0, Math.floor(r.y * pg.ratio));
      const sw = Math.max(1, Math.min(pg.image.naturalWidth - sx, Math.ceil(r.w * pg.ratio)));
      const sh = Math.max(1, Math.min(pg.image.naturalHeight - sy, Math.ceil(r.h * pg.ratio)));
      if (sw < 12 || sh < 12) continue;
      const canvas = document.createElement('canvas');
      canvas.width = sw; canvas.height = sh;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, sw, sh);
      ctx.drawImage(pg.image, sx, sy, sw, sh, 0, 0, sw, sh);
      let image = canvas.toDataURL('image/jpeg', 0.92);
      try { const cleaned = await cleanCrop(image); if (cleaned) image = cleaned; } catch { /* 清理失败就用原裁图 */ }
      images.push(image);
      pagesUsed.push(r.page);
    }
    if (!images.length) return null;
    const image = images.length > 1 ? await stitchImages(images) : images[0];
    return { image, page: pagesUsed[0], pages: pagesUsed, no: String(d?.no ?? '').trim(), sourceName: layout.name || '', box: null, fromWordPreview: true };
  } catch {
    return null;
  }
}

export async function cropSourceForDraft(d, { scale = 2.5 } = {}) {
  const srcDoc = await loadSourceDoc(d?.sourceDocId || d?.source_file).catch(() => null);
  if (srcDoc?.dataUrl && srcDoc.kind === 'docx') {
    return await autoCropDocxForDraft(d);
  }
  const info = await canShowSourcePage(d);
  if (!info.ok) return null;
  const key = d?.sourceDocId || d?.source_file;
  if (info.kind === 'pdf') {
    // 先按 2.5 倍渲染找题号框；找不到再换 3 倍重试一次（渲染偶发失败或小字号题号更清楚）
    let shots = await cropQuestionImages(d, { scale });
    if (!shots.length) shots = await cropQuestionImages(d, { scale: 3 });
    if (!shots.length) return null;
    // 跨页题：把各页切出来的部分上下拼成一张原卷切图（一题一图，不丢后半道题）
    let image = shots.length > 1 ? await stitchImages(shots.map((s) => s.image)) : shots[0].image;
    try { const cleaned = await cleanCrop(image); if (cleaned) image = cleaned; } catch { /* 清理失败就用原裁图 */ }
    return { image, page: shots[0].page, pages: shots.map((s) => s.page), no: shots[0].no, sourceName: info.name || '', box: null };
  }
  if (info.kind === 'image') {
    const doc = await loadSourceDoc(key);
    const box = normalizeBbox(d?.bbox ?? d?.regions?.[0] ?? null);
    if (!doc?.dataUrl || !box) return null;
    try {
      const { cropPageBox } = await import('../../modules/ocr/regions.js');
      let image = await cropPageBox(doc.dataUrl, box, { pad: 4 });
      if (!image) return null;
      try { const cleaned = await cleanCrop(image); if (cleaned) image = cleaned; } catch { /* 清理失败就用原裁图 */ }
      return { image, page: Number(d?.page) || null, no: String(d?.no ?? ''), sourceName: info.name || '', box };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 回原卷重新裁切这一题的切图：复用讲评页「按图切题」的同一套框选 + 裁切组件。
 * 拿这道题所在原页（跨页拼图）→ 沿用现有 bbox 起框 → 老师重拖 → cleanCrop 统一画质。
 * 返回 { image, box, page, sourceName }；老师取消或切不出来返回 null（保留原切图，不动）。
 * 只产图，不写库——写回草稿由调用方负责，仍要人工确认才入库。
 */
export async function recropSourceForDraft(d, { page: requestedPage = null } = {}) {
  const doc = await loadSourceDoc(d?.sourceDocId || d?.source_file);
  if (!doc?.dataUrl || !['pdf', 'image', 'docx'].includes(doc.kind)) {
    toast('这道题没有可重裁的原文页');
    return null;
  }
  const isWord = doc.kind === 'docx';
  const selectedPage = doc.kind === 'image' ? 1
    : isWord ? (Number(requestedPage) || Number(d?.sourcePage) || Number(d?.sourceCropPage) || 1)
    : (Number(requestedPage) || Number(d?.page) || 1);
  let pageSrc = doc.dataUrl;
  if (doc.kind === 'pdf') {
    const bytes = dataUrlToBytes(doc.dataUrl);
    if (!bytes) {
      toast('原始 PDF 文件无法读取，无法重裁');
      return null;
    }
    const { renderPdfPage } = await import('../../modules/parser/pdf.js');
    pageSrc = await renderPdfPage(bytes, selectedPage, { scale: 3 }).catch(() => '');
  } else if (isWord) {
    pageSrc = await docxPageImageOf(d, selectedPage);
    if (!pageSrc) {
      toast('Word 排版预览这一页转图片失败，无法框选；可先把 Word 另存为 PDF 再导入');
      return null;
    }
  }
  if (!pageSrc) {
    toast('拿不到这一页的原图，无法重裁');
    return null;
  }
  const samePage = selectedPage === Number(d?.sourceCropPage ?? d?.page);
  const box = normalizeBbox(samePage ? (d?.bbox ?? d?.regions?.[0] ?? null) : null);
  try {
    const r = await openCropImage(pageSrc, {
      title: isWord
        ? `框选本题位置 · 第 ${String(d?.no ?? '').trim() || '?'} 题 · Word 排版预览第 ${selectedPage} 页`
        : `回原卷重新裁切 · 第 ${String(d?.no ?? '').trim() || '?'} 题 · 原件第 ${selectedPage} 页`,
      hint: isWord
        ? '在 Word 排版预览这一页上把这道题完整框出来。切图只源自本机排版预览，不是扫描原卷；只改呈现用的图，题干文字不会被改动。'
        : '请把这道题在原件中的完整范围框选出来。只改呈现用的切图，题干文字不会被改动。',
      initialBox: box,
      returnBox: true,
    });
    if (!r) return null;
    const image = await cleanCrop(r.dataUrl);
    if (!image) return null;
    return { image, box: r.box ?? box, page: selectedPage, sourceName: doc.name || '', fromWordPreview: isWord };
  } catch {
    toast('重裁失败，原切图保持不变');
    return null;
  }
}
