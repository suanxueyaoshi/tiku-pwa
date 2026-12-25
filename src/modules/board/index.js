// 电子黑板 board · 批 4
// 无限画布 + 笔迹 + 撤销 + 缩放平移。
// 设计取舍：**笔迹是数据不是图片**（存坐标），这样才能撤销、能导出、将来能同步。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';

export const id = 'board';
export const label = '电子黑板';
export const batch = 4;

export const TOOLS = ['pen', 'highlighter', 'eraser'];
export const COLORS = ['#111827', '#dc2626', '#2563eb', '#16a34a', '#d97706', '#7c3aed'];

/**
 * 画布是无限的（笔迹坐标没有边界），但缩放要有个限度：
 * 太小看不见笔、太大一圈要划半天。0.1~8 足够从「看全一学期的板书」到「抠细节」。
 */
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 8;

export function clampScale(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, n));
}

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  return s;
}

/* ---------------- 画布（一张黑板 = 一条记录） ---------------- */

export async function create({ title = '黑板' } = {}) {
  await me();
  const { id: boardId } = await data.put('board', {
    title,
    strokes: [],
    view: { x: 0, y: 0, scale: 1 },
  });
  return { id: boardId };
}

export async function list() {
  const { rows } = await data.list('board', { limit: 100 });
  return rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function get(boardId) {
  return data.get('board', boardId);
}

export async function rename(boardId, title) {
  await me();
  const t = String(title ?? '').trim().slice(0, 80);
  if (!t) throw fail('E_TITLE', '黑板名称不能为空');
  await data.put('board', { id: boardId, title: t });
  return { ok: true, title: t };
}

/* ---------------- 笔迹 ---------------- */

/** 一条笔迹：{ tool, color, width, points:[{x,y}] } */
export function normalizeStroke(stroke) {
  const tool = TOOLS.includes(stroke?.tool) ? stroke.tool : 'pen';
  const points = (stroke?.points ?? [])
    .filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))
    .map((p) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 }));
  const rawWidth = Number(stroke?.width ?? 3);
  const width = Number.isFinite(rawWidth) ? Math.min(40, Math.max(1, rawWidth)) : 3;
  return {
    tool,
    // 颜色来自备份/同步数据时也必须限制为产品内置色，不能把任意字符串塞进 SVG 属性。
    color: COLORS.includes(String(stroke?.color ?? '')) ? String(stroke.color) : COLORS[0],
    width,
    points,
  };
}

export async function addStroke(boardId, stroke) {
  const b = await get(boardId);
  const s = normalizeStroke(stroke);
  if (s.points.length === 0) return { ok: false };
  const strokes = [...(b.strokes ?? []), s];
  await data.put('board', { id: boardId, strokes });
  return { ok: true, count: strokes.length };
}

export async function replaceStrokes(boardId, strokes) {
  const clean = (strokes ?? []).map(normalizeStroke).filter((s) => s.points.length > 0);
  await data.put('board', { id: boardId, strokes: clean });
  return { ok: true, count: clean.length };
}

export async function undo(boardId) {
  const b = await get(boardId);
  const strokes = (b.strokes ?? []).slice(0, -1);
  await data.put('board', { id: boardId, strokes });
  return { ok: true, count: strokes.length };
}

export async function clear(boardId) {
  await data.put('board', { id: boardId, strokes: [] });
  return { ok: true, count: 0 };
}

export async function remove(boardId) {
  await me();
  await data.remove('board', boardId);
  return { ok: true };
}

export async function setView(boardId, view) {
  const v = {
    x: Number(view?.x ?? 0),
    y: Number(view?.y ?? 0),
    scale: clampScale(view?.scale ?? 1),
  };
  await data.put('board', { id: boardId, view: v });
  return v;
}

/** 讲题上下文：这是哪道题/从哪来（答案不入底图） */
export async function setContext(boardId, context) {
  const clean = context ? {
    source: String(context.source ?? 'bank'),
    questionId: String(context.questionId ?? ''),
    paperId: context.paperId ? String(context.paperId) : null,
    index: Number.isFinite(Number(context.index)) ? Number(context.index) : null,
    title: String(context.title ?? ''),
  } : null;
  await data.put('board', { id: boardId, context: clean });
  return clean;
}

/* ---------------- 坐标换算（屏幕 ↔ 画布） ---------------- */

/** 屏幕点 → 画布点 */
export function toCanvas(pt, view) {
  const scale = view?.scale || 1;
  return { x: (pt.x - (view?.x ?? 0)) / scale, y: (pt.y - (view?.y ?? 0)) / scale };
}

/** 画布点 → 屏幕点 */
export function toScreen(pt, view) {
  const scale = view?.scale || 1;
  return { x: pt.x * scale + (view?.x ?? 0), y: pt.y * scale + (view?.y ?? 0) };
}

/** 橡皮：把落在笔迹附近的点删掉整条笔迹（简单可用） */
export function hitStroke(stroke, pt, radius = 12) {
  return (stroke.points ?? []).some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) <= radius);
}

export async function eraseAt(boardId, pt, radius = 12) {
  const b = await get(boardId);
  const kept = (b.strokes ?? []).filter((s) => !hitStroke(s, pt, radius));
  await data.put('board', { id: boardId, strokes: kept });
  return { ok: true, removed: (b.strokes ?? []).length - kept.length };
}

/* ---------------- 底图（试卷截图 / 图片） ---------------- */

const MAX_BG_BYTES = 8 * 1024 * 1024;

/** 底图：{ dataUrl, width, height, name } */
export function normalizeBackground(bg) {
  if (!bg?.dataUrl) return null;
  const rawWidth = Number(bg.width);
  const rawHeight = Number(bg.height);
  if (!Number.isSafeInteger(rawWidth) || !Number.isSafeInteger(rawHeight)
      || rawWidth < 1 || rawHeight < 1 || rawWidth > 20000 || rawHeight > 20000) {
    throw fail('E_VALIDATION', '底图宽高必须是 1 到 20000 之间的有效整数');
  }
  const width = rawWidth;
  const height = rawHeight;
  if (!/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(String(bg.dataUrl))) throw fail('E_VALIDATION', '底图必须是有效的 PNG/JPEG/GIF/WEBP 图片');
  if (String(bg.dataUrl).length > MAX_BG_BYTES) {
    const e = new Error('底图太大了（超过 8MB），换一张小一点的');
    e.code = 'E_TOO_LARGE';
    throw e;
  }
  return { dataUrl: String(bg.dataUrl), width, height, name: String(bg.name ?? '底图') };
}

export async function setBackground(boardId, bg) {
  const clean = normalizeBackground(bg);
  if (!clean) throw fail('E_VALIDATION', '底图数据不对');
  await data.put('board', { id: boardId, background: clean });
  return { ok: true };
}

export async function clearBackground(boardId) {
  await data.put('board', { id: boardId, background: null });
  return { ok: true };
}

/** 让底图刚好铺满可视区（居中） */
export function fitView(bg, viewport, pad = 24) {
  if (!bg) return { x: 0, y: 0, scale: 1 };
  return fitBox({ x: 0, y: 0, width: bg.width, height: bg.height }, viewport, pad);
}

/* ---------------- 无限画布：内容包围盒 / 全览 ---------------- */

const round2 = (n) => Math.round(n * 100) / 100;

/** 笔迹实际占多大地方（含线宽）。一笔都没有就返回 null。 */
export function strokeBounds(strokes) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes ?? []) {
    const w = s?.tool === 'highlighter' ? Math.max(8, Number(s.width) || 3) : Number(s?.width) || 3;
    const pad = w / 2 + 2;
    for (const p of s?.points ?? []) {
      if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue;
      minX = Math.min(minX, p.x - pad);
      minY = Math.min(minY, p.y - pad);
      maxX = Math.max(maxX, p.x + pad);
      maxY = Math.max(maxY, p.y + pad);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { x: round2(minX), y: round2(minY), width: round2(maxX - minX), height: round2(maxY - minY) };
}

/** 内容范围 = 笔迹 ∪ 底图（底图贴着原点画，所以要算进来）。没内容返回 null。 */
export function contentBox(strokes, { bg = null, bgHtml = null, pad = 24 } = {}) {
  const boxes = [];
  const sb = strokeBounds(strokes);
  if (sb) boxes.push(sb);
  if (bg?.width && bg?.height) boxes.push({ x: 0, y: 0, width: bg.width, height: bg.height });
  if (bgHtml?.width && bgHtml?.height) boxes.push({ x: 0, y: 0, width: bgHtml.width, height: bgHtml.height });
  if (!boxes.length) return null;
  const minX = Math.min(...boxes.map((b) => b.x)) - pad;
  const minY = Math.min(...boxes.map((b) => b.y)) - pad;
  const maxX = Math.max(...boxes.map((b) => b.x + b.width)) + pad;
  const maxY = Math.max(...boxes.map((b) => b.y + b.height)) + pad;
  return { x: round2(minX), y: round2(minY), width: round2(maxX - minX), height: round2(maxY - minY) };
}

/** 把一个矩形框进视口（居中）。box 为空就回到原点 100%。 */
export function fitBox(box, viewport, pad = 24) {
  const vw = Math.max(1, Number(viewport?.width) || 1);
  const vh = Math.max(1, Number(viewport?.height) || 1);
  if (!box?.width || !box?.height) return { x: 0, y: 0, scale: 1 };
  const scale = clampScale(Math.min((vw - pad * 2) / box.width, (vh - pad * 2) / box.height));
  return {
    scale,
    x: round2((vw - box.width * scale) / 2 - box.x * scale),
    y: round2((vh - box.height * scale) / 2 - box.y * scale),
  };
}

/* ---------------- 底图（网页内容层：试卷/题目直接铺） ---------------- */

const MAX_HTML = 300000;

/** 底图 HTML：白名单清洗；不依赖外部 sanitizer，浏览器内完成。 */
const SAFE_TAGS = new Set(['DIV', 'SPAN', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'SUB', 'SUP',
  'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION', 'COLGROUP', 'COL',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'CODE', 'IMG', 'HR']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'BASE',
  'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'OPTION', 'SVG', 'MATH', 'CANVAS', 'AUDIO', 'VIDEO', 'SOURCE']);
const SAFE_ATTRS = new Set(['class', 'style', 'title', 'alt', 'width', 'height', 'colspan', 'rowspan', 'align', 'valign', 'src']);

function cleanStyle(value) {
  const raw = String(value || '');
  // 底图只需要普通排版样式；整段出现 URL、导入规则或危险 CSS 时直接丢弃，
  // 避免备份/分享内容在打开底图时偷偷请求外部资源。
  if (/url\s*\(|@import|expression\s*\(|javascript\s*:|behavior\s*:|-moz-binding|\\\\/i.test(raw)) return '';
  return raw.split(';').map((decl) => {
    const at = decl.indexOf(':');
    if (at < 1) return '';
    const name = decl.slice(0, at).trim().toLowerCase();
    const val = decl.slice(at + 1).trim();
    if (!/^(color|background-color|font-size|font-weight|font-style|text-align|vertical-align|white-space|margin|margin-top|margin-right|margin-bottom|margin-left|padding|padding-top|padding-right|padding-bottom|padding-left|border|border-color|border-width|border-style|width|max-width|min-width|height|max-height|min-height|display|list-style-type)$/.test(name)) return '';
    if (!val || /[<>\u0000-\u001f]/.test(val)) return '';
    return `${name}:${val}`;
  }).filter(Boolean).join(';');
}
function cleanNode(node, doc) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === 3) continue; // text
    if (child.nodeType !== 1) { child.remove(); continue; }
    const tag = child.tagName;
    if (DROP_TAGS.has(tag)) { child.remove(); continue; }
    if (!SAFE_TAGS.has(tag)) {
      // 未知标签不保留，但把文字内容提到父级，避免整段消失。
      const frag = doc.createDocumentFragment();
      while (child.firstChild) frag.appendChild(child.firstChild);
      child.replaceWith(frag);
      cleanNode(node, doc);
      continue;
    }
    for (const attr of [...child.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (!SAFE_ATTRS.has(name)) { child.removeAttribute(attr.name); continue; }
      if (name === 'style') child.setAttribute('style', cleanStyle(value));
      if (name === 'width' || name === 'height' || name === 'colspan' || name === 'rowspan') {
        if (!/^\d{1,4}$/.test(String(value).trim())) child.removeAttribute(attr.name);
      }
    }
    if (tag === 'IMG') {
      const src = String(child.getAttribute('src') || '').trim();
      const safeSrc = /^(https?:\/\/[^\s]+|blob:[^\s]+|data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+)$/i.test(src);
      if (!safeSrc) child.remove();
      else { child.setAttribute('src', src); child.setAttribute('loading', 'lazy'); }
    }
    cleanNode(child, doc);
  }
}

export function normalizeBackgroundHtml(bg) {
  if (!bg?.html) return null;
  const raw = String(bg.html).slice(0, MAX_HTML);
  let html = raw;
  const Parser = globalThis.DOMParser;
  if (typeof Parser === 'function') {
    const doc = new Parser().parseFromString(raw, 'text/html');
    cleanNode(doc.body, doc);
    html = doc.body.innerHTML;
  } else {
    // Node 测试/SSR 没有 DOM：保守回退（生产浏览器永远走 DOMParser 白名单）。
    html = raw.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
      .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/javascript\s*:/gi, '');
  }
  return {
    html,
    width: Math.min(4000, Math.max(200, Math.round(Number(bg.width) || 900))),
    height: Math.min(8000, Math.max(200, Math.round(Number(bg.height) || 1200))),
    name: String(bg.name ?? '题目'),
  };
}

export async function setBackgroundHtml(boardId, bg) {
  const clean = normalizeBackgroundHtml(bg);
  if (!clean) throw fail('E_VALIDATION', '底图内容为空');
  await data.put('board', { id: boardId, backgroundHtml: clean, background: null });
  return { ok: true };
}

export async function clearBackgroundHtml(boardId) {
  await data.put('board', { id: boardId, backgroundHtml: null });
  return { ok: true };
}
/* ---------------- 导出 ---------------- */

/** 导出成 SVG（矢量，可贴到讲义/Word）。尺寸跟着内容走，写到屏幕外的笔迹也不会被裁。 */
export function toSvg(strokes, { width = 1600, height = 900, background = '#ffffff', bgImage = null, bgHtml = null, pad = 24 } = {}) {
  const safeStrokes = (strokes ?? []).map(normalizeStroke);
  const safeBackground = COLORS.includes(background) || background === '#ffffff' ? background : '#ffffff';
  let safeImage = null;
  try { safeImage = bgImage ? normalizeBackground(bgImage) : null; } catch { safeImage = null; }
  // 导出是最终安全边界：不信任从备份/同步直接恢复的旧 HTML。没有 DOM 清洗器时宁可不嵌入。
  const safeHtml = bgHtml?.html && typeof globalThis.DOMParser === 'function' ? normalizeBackgroundHtml(bgHtml) : null;
  const paths = safeStrokes.map((s) => {
    const pts = s.points ?? [];
    if (!pts.length) return '';
    const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
    const opacity = s.tool === 'highlighter' ? 0.35 : 1;
    const w = s.tool === 'highlighter' ? Math.max(8, s.width * 3) : s.width;
    return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${w}" stroke-opacity="${opacity}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('\n');

  // viewBox 用内容包围盒：以前固定 0 0 1600 900，往右/往上写多了导出就被裁掉
  // 题目可能来自图片底图（已栅格化）或 DOM 底图（降级），contentBox 两种都认。
  const box = contentBox(safeStrokes, { bg: safeImage, bgHtml: safeImage ? null : safeHtml, pad }) ?? { x: 0, y: 0, width, height };
  const w = Math.max(1, Math.round(box.width));
  const h = Math.max(1, Math.round(box.height));
  const bgW = Math.max(1, Math.round(Number(safeImage?.width) || 0));
  const bgH = Math.max(1, Math.round(Number(safeImage?.height) || 0));
  // 双保险：图片底图走 <image>；万一是 DOM 底图（栅格化两次都失败），用 foreignObject 把题塞进去。
  const htmlBg = !safeImage && safeHtml?.html
    ? `<foreignObject x="0" y="0" width="${Math.max(1, Math.round(Number(safeHtml.width) || width))}" height="${Math.max(1, Math.round(Number(safeHtml.height) || height))}"><div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;padding:32px;background:#fff">${safeHtml.html}</div></foreignObject>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${box.x} ${box.y} ${w} ${h}">
<rect x="${box.x}" y="${box.y}" width="${w}" height="${h}" fill="${safeBackground}"/>
${safeImage?.dataUrl && bgW && bgH ? `<image href="${safeImage.dataUrl}" x="0" y="0" width="${bgW}" height="${bgH}" preserveAspectRatio="xMidYMid meet"/>` : ''}
${htmlBg}
${paths}
</svg>`;
}

export function describe() {
  return { id, label, batch, implemented: true };
}
