// DrawingML → SVG：把 Word 用绘图工具画的矢量图形还原成能显示的图
// ---------------------------------------------------------------------------
// 为什么需要它：机构重排的「解析版」docx，几何图常常是 Word 形状画的（VML /
//   DrawingML），不是位图。按「提取图片」去拿一张都没有——题库导入后整卷图全空。
//   这里把 DrawingML 形状转成 SVG，作为一张图塞回 [[IMG:n]] 占位，切题时自然归属。
//
// 为什么走 DrawingML 而不是 VML：同一份图 Word 通常两种都写（兼容镜像），
//   DrawingML 的 a:moveTo/a:lnTo/a:cubicBezTo 跟 SVG 一一对应，坐标是统一的 EMU，
//   不用处理 VML 那种层层嵌套的 coordorigin/coordsize 变换（试过，容易画错位）。
//
// 铁律：
//   · 只做「尽量还原」，不假装 100% 保真：画不出的预设形状宁可画个框，也不静默丢。
//   · 纯函数、零依赖，Node 和浏览器都能跑（不碰 DOM）。
//   · 画不出来返回 null，调用方按「图没还原」处理，绝不塞一张空白图。
// ---------------------------------------------------------------------------

import { latexToPlain } from '../compose/latex-plain.js';

const EMU_PER_PT = 12700;
const DEFAULT_FONT_EMU = 12 * EMU_PER_PT;

/** 取 XML 属性值（要求 name 是完整属性名，避免 href 命中 ref） */
function attr(xml, name) {
  const m = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}="([^"]*)"`).exec(String(xml ?? ''));
  return m ? m[1] : '';
}

function num(xml, name, fallback = 0) {
  const v = Number(attr(xml, name));
  return Number.isFinite(v) ? v : fallback;
}

const escXml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** 从 XML 里按标签名切出所有「整块」（同名标签可嵌套时按深度配平） */
export function blocks(xml, tag) {
  const out = [];
  const esc0 = tag.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&');
  const re = new RegExp(`<${esc0}\\b[^>]*>|<\\/${esc0}>`, 'g');
  let depth = 0;
  let start = -1;
  let m;
  while ((m = re.exec(xml))) {
    if (m[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0 && start >= 0) { out.push(xml.slice(start, m.index + m[0].length)); start = -1; }
    } else {
      // 自闭合标签（<a:path .../>）直接收下
      if (/\/>$/.test(m[0])) { out.push(m[0]); continue; }
      if (depth === 0) start = m.index;
      depth += 1;
    }
  }
  return out;
}

/** 简单元素内容（不嵌套同名标签的，比如 a:pt） */
function inner(xml, tag) {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(String(xml ?? ''));
  return m ? m[1] : '';
}

/** 剥掉 a:ln 块：描边里的 solidFill 不能被当成形状填充（否则整块图变黑） */
function withoutLine(wspPr) {
  return String(wspPr ?? '').replace(/<a:ln\b[\s\S]*?<\/a:ln>/g, '').replace(/<a:ln\b[^>]*\/>/g, '');
}

/** 线条设置：颜色 / 宽度 / 是否实线 / 两端箭头 */
function strokeOf(wspPr) {
  // inner() 只给 a:ln 的内层；线宽和箭头有的写在开标签上（rot/flip 同理），
  // 必须另外留一份完整块，否则坐标轴箭头会整批丢掉。
  const lnFull = /<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/.exec(wspPr)?.[0]
    ?? /<a:ln\b[^>]*\/>/.exec(wspPr)?.[0] ?? '';
  const ln = inner(wspPr, 'a:ln') || lnFull;
  const lnTag = /<a:ln\b[^>]*>/.exec(lnFull)?.[0] ?? lnFull;
  const w = Number(attr(lnTag, 'w'));
  const color = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(ln)?.[1]
    ?? /<a:sysClr[^>]*lastClr="([0-9A-Fa-f]{6})"/.exec(ln)?.[1];
  // ln 已经是 a:ln 的内层，直接找 noFill（以前多要求一层 <a:ln> 开头，永远匹配不上，
  // 结果每个文本框都被画上黑框）
  const noFill = /<a:noFill\s*\/>/.test(ln);
  // OOXML：headEnd 在起点，tailEnd 在终点。坐标轴箭头几乎都写在 tailEnd 上。
  const head = /<a:headEnd\b[^>]*type="([^"]+)"/.exec(ln)?.[1] ?? '';
  const tail = /<a:tailEnd\b[^>]*type="([^"]+)"/.exec(ln)?.[1] ?? '';
  return {
    stroke: noFill ? 'none' : `#${color || '111111'}`,
    width: Number.isFinite(w) && w > 0 ? Math.max(w, 6350) : 9525, // 至少 0.75pt，细线打印也会糊
    dash: /<a:prstDash val="dash"/.test(ln) ? ' stroke-dasharray="2 1.5"' : '',
    arrowStart: head && head !== 'none' ? head : '',
    arrowEnd: tail && tail !== 'none' ? tail : '',
  };
}

/** 填充设置：只看形状本身的 solidFill（先剥 a:ln，描边色不是填充色） */
function fillOf(wspPr) {
  const body = withoutLine(wspPr);
  if (/<a:noFill\s*\/>/.test(body)) return 'none';
  const sp = inner(body, 'a:solidFill');
  const color = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(sp)?.[1]
    ?? /<a:sysClr[^>]*lastClr="([0-9A-Fa-f]{6})"/.exec(sp)?.[1];
  return color ? `#${color}` : 'none';
}

/** custGeom 的路径 → SVG path d（坐标从 path 空间缩放到形状实际尺寸） */
export function custGeomToPath(custGeom, ext, flipAttrs = '') {
  const pathXml = inner(custGeom, 'a:pathLst');
  if (!pathXml) return '';
  // w/h 在 <a:path> 标签属性上，不能从内层内容取（内层只有 moveTo/lnTo）
  const pathTag = /<a:path\b[^>]*\/?>/.exec(pathXml)?.[0] ?? '';
  const path = /<a:path\b[^>]*>([\s\S]*?)<\/a:path>/.exec(pathXml)?.[1] ?? '';
  if (!path) return '';
  const pw = num(pathTag, 'w', 0) || ext.cx;
  const ph = num(pathTag, 'h', 0) || ext.cy;
  const sx = pw ? ext.cx / pw : 1;
  const sy = ph ? ext.cy / ph : 1;
  const flipH = /flipH="1"/.test(flipAttrs);
  const flipV = /flipV="1"/.test(flipAttrs);
  const P = (seg) => {
    const p = /<a:pt\b([^>]*)\/?>/.exec(seg)?.[1] ?? '';
    let px = num(p, 'x') * sx;
    let py = num(p, 'y') * sy;
    // Word 的 flipH/flipV 相对形状自身包围盒镜像；忽略它会让曲线翻到图外
    if (flipH) px = ext.cx - px;
    if (flipV) py = ext.cy - py;
    return `${px.toFixed(2)} ${py.toFixed(2)}`;
  };
  const out = [];
  const re = /<a:(moveTo|lnTo|cubicBezTo|close)\b[^>]*>([\s\S]*?)<\/a:\1>|<a:close\s*\/>/g;
  let m;
  while ((m = re.exec(path))) {
    const kind = m[1];
    if (!kind) { out.push('Z'); continue; }
    if (kind === 'moveTo') out.push(`M ${P(m[2])}`);
    else if (kind === 'lnTo') out.push(`L ${P(m[2])}`);
    else if (kind === 'cubicBezTo') {
      const pts = [...m[2].matchAll(/<a:pt\b[^>]*\/?>/g)].map((x) => P(x[0]));
      if (pts.length >= 3) out.push(`C ${pts.join(' ')}`);
      else if (pts.length) out.push(`L ${pts[pts.length - 1]}`);
    } else if (kind === 'close') out.push('Z');
  }
  return out.join(' ');
}

/** 预设几何 → SVG 图元（数学几何图最常用的是直线/矩形/三角形/椭圆） */
export function prstGeomToSvg(prst, box, attrs = '') {
  const { x, y, cx, cy } = box;
  const flipH = /flipH="1"/.test(attrs);
  const flipV = /flipV="1"/.test(attrs);
  const right = x + cx;
  const bottom = y + cy;
  const x1 = flipH ? right : x;
  const x2 = flipH ? x : right;
  const y1 = flipV ? bottom : y;
  const y2 = flipV ? y : bottom;
  switch (prst) {
    case 'rect':
      return `<rect x="${x}" y="${y}" width="${cx}" height="${cy}"`;
    case 'ellipse':
      return `<ellipse cx="${x + cx / 2}" cy="${y + cy / 2}" rx="${Math.abs(cx) / 2}" ry="${Math.abs(cy) / 2}"`;
    case 'triangle':
      return `<polygon points="${x + cx / 2},${y} ${x},${bottom} ${right},${bottom}"`;
    case 'rtTriangle':
      return `<polygon points="${x},${y} ${x},${bottom} ${right},${bottom}"`;
    case 'diamond':
      return `<polygon points="${x + cx / 2},${y} ${right},${y + cy / 2} ${x + cx / 2},${bottom} ${x},${y + cy / 2}"`;
    case 'line':
    case 'straightConnector1':
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`;
    case 'leftBrace':
    case 'rightBrace':
      // 花括号是公式括注，画成一条竖线兜底，不假装画对了
      return `<line x1="${x + cx / 2}" y1="${y}" x2="${x + cx / 2}" y2="${bottom}"`;
    default:
      // 认不出的预设：画个空框，至少让人知道这里有个图元，不静默丢
      return `<rect x="${x}" y="${y}" width="${cx}" height="${cy}" stroke-dasharray="19050 12700"`;
  }
}

/** 取形状里的文本（顶点字母 / 坐标轴标签 / 图注）
 *  parseDocx 会先把 OMML 公式换成 $\frac{…}{…}$ 这种源码，直接塞进 SVG
 *  会显示成一串 LaTeX 命令。图里的公式只要「看得懂」就够了，转成 1/2、π/3。
 */
export function textOf(wsp) {
  const txbx = inner(wsp, 'wps:txbx');
  if (!txbx) return '';
  const parts = [...txbx.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]);
  const raw = parts.join('')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
  return latexToPlain(raw);
}

/** 字号：从 txbx 文本的 w:sz（半磅）取，缺省 12pt */
function fontOf(wsp) {
  const sz = /<w:sz w:val="(\d+)"/.exec(wsp)?.[1];
  const half = Number(sz);
  return Number.isFinite(half) && half > 0 ? half * 6350 : DEFAULT_FONT_EMU;
}

/* ---- 组合图形的坐标系变换 -----------------------------------------------
 * Word 用 wpg:wgp / wpg:grpSp 嵌套组合，每层的 a:xfrm 带 off/ext/chOff/chExt：
 * 子形状坐标要先减 chOff、按 ext/chExt 缩放，再加 off，才落到父坐标系。
 * 一份图里文字常在 4 层深的组里（chExt 只有两千多，被放大约 635 倍），
 * 曲线却在浅层——不逐层串联就会两套尺度混用，文字缩成小点、图形散架。
 * 这里用只含缩放+平移的仿射矩阵（本批卷没有旋转），逐层 compose。
 * ------------------------------------------------------------------------ */
const IDENTITY = { sx: 1, sy: 1, tx: 0, ty: 0 };

function matrixOfXfrm(xfrm) {
  if (!xfrm) return IDENTITY;
  const tag = /<a:xfrm\b[^>]*>/.exec(xfrm)?.[0] ?? '';
  const off = /<a:off\b[^>]*\/?>/.exec(xfrm)?.[0] ?? '';
  const ext = /<a:ext\b[^>]*\/?>/.exec(xfrm)?.[0] ?? '';
  const chOff = /<a:chOff\b[^>]*\/?>/.exec(xfrm)?.[0] ?? '';
  const chExt = /<a:chExt\b[^>]*\/?>/.exec(xfrm)?.[0] ?? '';
  const ox = num(off, 'x'); const oy = num(off, 'y');
  const ex = num(ext, 'cx'); const ey = num(ext, 'cy');
  const cx = num(chExt, 'cx'); const cy = num(chExt, 'cy');
  let sx = cx > 0 ? ex / cx : 1;
  let sy = cy > 0 ? ey / cy : 1;
  let tx = ox - num(chOff, 'x') * sx;
  let ty = oy - num(chOff, 'y') * sy;
  // 组容器上的 flipH/flipV 之前完全没处理（第25题三组小坐标图里有两组带 flipH）。
  // Word 的镜像是相对自身包围盒做的：x' = ox + ex - (x - chOff.x) * sx。
  if (/flipH="1"/.test(tag)) { sx = -sx; tx = ox + ex - num(chOff, 'x') * sx; }
  if (/flipV="1"/.test(tag)) { sy = -sy; ty = oy + ey - num(chOff, 'y') * sy; }
  return { sx, sy, tx, ty };
}

function composeMatrix(parent, child) {
  return {
    sx: parent.sx * child.sx,
    sy: parent.sy * child.sy,
    tx: parent.sx * child.tx + parent.tx,
    ty: parent.sy * child.ty + parent.ty,
  };
}

function applyMatrix(m, box) {
  return {
    x: m.sx * box.x + m.tx,
    y: m.sy * box.y + m.ty,
    cx: box.cx * m.sx,
    cy: box.cy * m.sy,
  };
}

/** 容器里的直接子元素：两种组容器 + 形状，按文档顺序；剔除嵌套在子组里的 */
function childrenOf(container) {
  const groups = [
    ...blocks(container, 'wpg:wgp'),
    ...blocks(container, 'wpg:grpSp'),
  ].map((xml) => ({ kind: 'group', xml, at: container.indexOf(xml) }));
  const top = groups.filter((g) => !groups.some((o) =>
    o !== g && o.at < g.at && o.at + o.xml.length >= g.at + g.xml.length));
  let stripped = container;
  for (const g of top) stripped = stripped.replace(g.xml, '');
  const wsps = blocks(stripped, 'wps:wsp').map((xml) => ({ kind: 'wsp', xml, at: stripped.indexOf(xml) }));
  return [...top, ...wsps].sort((a, b) => a.at - b.at);
}

/**
 * 把一个 <w:drawing> 块转成 SVG。
 * @returns {{ svg:string, w:number, h:number, labels:string[], caption:string }|null}
 */
export function drawingToSvg(drawingXml) {
  const xml = String(drawingXml ?? '');
  const extent = /<wp:extent\b[^>]*>/.exec(xml)?.[0]
    ?? /<a:ext\b[^>]*>/.exec(xml)?.[0] ?? '';
  const cx = num(extent, 'cx');
  const cy = num(extent, 'cy');
  if (!(cx > 0) || !(cy > 0)) return null;

  const shapes = [];
  const labels = [];
  const markerColors = new Set(); // 箭头颜色跟着线走，不写死黑色
  // 有些卷的 wp:extent 比实际图形大一大圈，直接用它当画布，图形会缩在角落看不清。
  // 这里按实际元素包围盒收紧画布（看不清等于没有）。
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  const grow = (x, y, w, h) => {
    if (![x, y, w, h].every(Number.isFinite)) return;
    if (w === 0 && h === 0) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); return; }
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
  };
  // a:xfrm rot 的单位是 1/60000 度。旧代码完全忽略它，旋转 270° 的竖轴被画成横轴
  // （第5/13/18/25/30 题都是这样）。画布也要按旋转后的包围盒收紧，否则竖轴会被裁掉。
  const growRotated = (b, deg) => {
    if (!deg) { grow(b.x, b.y, b.cx, b.cy); return; }
    const r = deg * Math.PI / 180;
    const w = Math.abs(b.cx * Math.cos(r)) + Math.abs(b.cy * Math.sin(r));
    const h = Math.abs(b.cx * Math.sin(r)) + Math.abs(b.cy * Math.cos(r));
    grow(b.x + b.cx / 2 - w / 2, b.y + b.cy / 2 - h / 2, w, h);
  };

  const drawWsp = (wsp, matrix) => {
    const wspPr = inner(wsp, 'wps:spPr');
    // inner() 只给内层内容，开标签（flipH/flipV 就在那里）已经被剥掉。
    // 单独留一份完整 xfrm，否则形状的镜像永远不会生效——
    // 2023 山东春考第27题 B→A 虚线就是这样画成左下角一条短斜线的。
    const xfrmFull = /<a:xfrm\b[^>]*>[\s\S]*?<\/a:xfrm>/.exec(wspPr)?.[0] ?? '';
    const xfrm = inner(wspPr, 'a:xfrm');
    const flipAttrs = /<a:xfrm\b[^>]*>/.exec(xfrmFull)?.[0] ?? '';
    const rot = num(flipAttrs, 'rot') / 60000;
    const off = /<a:off\b[^>]*\/?>/.exec(xfrm)?.[0] ?? '';
    const ext = /<a:ext\b[^>]*\/?>/.exec(xfrm)?.[0] ?? '';
    const raw = { x: num(off, 'x'), y: num(off, 'y'), cx: num(ext, 'cx'), cy: num(ext, 'cy') };
    const emu = applyMatrix(matrix, raw);
    // SVG 用户单位用 pt，不用 EMU：浏览器对百万级 viewBox + 十五万级 font-size
    // 的字体度量会退化，文字缩成小点。换算成 pt 后字号就是正常的 12。
    const box = { x: emu.x / EMU_PER_PT, y: emu.y / EMU_PER_PT, cx: emu.cx / EMU_PER_PT, cy: emu.cy / EMU_PER_PT };
    const text = textOf(wsp);
    let stroke = strokeOf(wspPr);
    const fill = fillOf(wspPr);
    // 文本框（含文字）默认无边框：Word 里它本来就是透明的，
    // 画上框会变成一堆方框盖住图形。
    if (text && !/<a:ln\b[^>]*\bw="\d/.test(wspPr)) {
      stroke = { ...stroke, stroke: 'none', dash: '', arrowStart: '', arrowEnd: '' };
    }
    let markerAttrs = '';
    if (stroke.stroke !== 'none' && (stroke.arrowStart || stroke.arrowEnd)) {
      markerColors.add(stroke.stroke);
      const id = `arrow-${stroke.stroke.slice(1)}`;
      markerAttrs = (stroke.arrowStart ? ` marker-start="url(#${id})"` : '')
        + (stroke.arrowEnd ? ` marker-end="url(#${id})"` : '');
    }
    const style = `fill="${fill}" stroke="${stroke.stroke}" stroke-width="${(stroke.width / EMU_PER_PT).toFixed(2)}"${stroke.dash}${markerAttrs}`;

    const cust = inner(wspPr, 'a:custGeom');
    if (cust) {
      const d = custGeomToPath(cust, box, flipAttrs);
      if (d) {
        // translate 之后绕自身中心旋转：SVG 的 rotate 单位是度，和 OOXML 的 1/60000 度不同
        const rotPart = rot ? ` rotate(${rot} ${(box.cx / 2).toFixed(2)} ${(box.cy / 2).toFixed(2)})` : '';
        shapes.push(`<path d="${d}" transform="translate(${box.x.toFixed(1)} ${box.y.toFixed(1)})${rotPart}" ${style}/>`);
        growRotated(box, rot);
      }
    } else {
      const prstTag = /<a:prstGeom\b[^>]*>/.exec(wspPr)?.[0] ?? '';
      const prst = attr(prstTag, 'prst');
      if (prst) {
        const el = prstGeomToSvg(prst, box, flipAttrs);
        // 预设几何里我们自己拼了坐标，不需要再 translate；旋转绕变换后的包围盒中心
        const rotPart = rot
          ? ` transform="rotate(${rot} ${(box.x + box.cx / 2).toFixed(2)} ${(box.y + box.cy / 2).toFixed(2)})"` : '';
        shapes.push(`${el}${rotPart} ${style}/>`);
        growRotated(box, rot);
      }
    }

    if (text) {
      labels.push({ text, box });
      growRotated(box, rot);
      // 字号是绝对页面尺寸（w:sz 半磅），不随 group 的 chExt 缩放；
      // 只把文字中心放到变换后的 box 中心。
      const textRot = rot
        ? ` transform="rotate(${rot} ${(box.x + box.cx / 2).toFixed(2)} ${(box.y + box.cy / 2).toFixed(2)})"` : '';
      shapes.push(`<text x="${(box.x + box.cx / 2).toFixed(1)}" y="${(box.y + box.cy / 2).toFixed(1)}"${textRot} `
        + `font-size="${(fontOf(wsp) / EMU_PER_PT).toFixed(1)}" font-family="Times New Roman, SimSun, serif" `
        + `text-anchor="middle" dominant-baseline="central" fill="#111">${escXml(text)}</text>`);
    }
  };

  const walk = (container, matrix) => {
    for (const node of childrenOf(container)) {
      if (node.kind === 'wsp') { drawWsp(node.xml, matrix); continue; }
      const grpPr = (node.xml.match(/<wpg:grpSpPr\b[\s\S]*?<\/wpg:grpSpPr>/) || [''])[0];
      const xf = (grpPr.match(/<a:xfrm\b[^>]*>[\s\S]*?<\/a:xfrm>/) || [''])[0];
      const next = xf ? composeMatrix(matrix, matrixOfXfrm(xf)) : matrix;
      const innerXml = node.xml.replace(/^<wpg:(?:wgp|grpSp)\b[^>]*>/, '').replace(/<\/wpg:(?:wgp|grpSp)>$/, '');
      walk(innerXml, next);
    }
  };
  walk(xml, IDENTITY);

  if (!shapes.length) return null;

  // 收紧画布：留 2% 边距；包围盒异常（空/反向）就退回 wp:extent
  const okBox = Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX;
  const padX = okBox ? (maxX - minX) * 0.02 : 0;
  const padY = okBox ? (maxY - minY) * 0.02 : 0;
  const vx = okBox ? minX - padX : 0;
  const vy = okBox ? minY - padY : 0;
  const vw = okBox ? (maxX - minX) + padX * 2 : cx;
  const vh = okBox ? (maxY - minY) + padY * 2 : cy;
  // marker 必须放进同一张 SVG 的 defs，data:image 里没有外部样式表/脚本可用。
  // auto-start-reverse 让同一个箭头既能指终点也能指起点（Edge/Chrome 都支持）。
  const defs = markerColors.size
    ? `<defs>${[...markerColors].map((c) => `<marker id="arrow-${c.slice(1)}" markerWidth="6" markerHeight="6" `
      + `refX="5.5" refY="3" orient="auto-start-reverse" markerUnits="strokeWidth">`
      + `<path d="M0,0 L6,3 L0,6 z" fill="${c}"/></marker>`).join('')}</defs>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(2)} ${vy.toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}" `
    + `width="${vw.toFixed(2)}pt" height="${vh.toFixed(2)}pt">`
    + defs
    + `<rect x="${vx.toFixed(2)}" y="${vy.toFixed(2)}" width="${vw.toFixed(2)}" height="${vh.toFixed(2)}" fill="#fff"/>${shapes.join('')}</svg>`;

  const caption = labels.map((x) => x.text).find((t) => /第\s*\d{1,3}\s*题图/.test(t)) ?? '';
  return { svg, w: cx, h: cy, labels: labels.map((x) => x.text), caption };
}

/** SVG → dataURL（Node 用 Buffer，浏览器用 btoa） */
export function svgDataUrl(svg) {
  const s = String(svg ?? '');
  if (!s) return '';
  let b64 = '';
  if (typeof Buffer !== 'undefined') {
    b64 = Buffer.from(s, 'utf8').toString('base64');
  } else {
    // 浏览器：TextEncoder + btoa（不用已废弃的 unescape/encodeURIComponent）
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    b64 = btoa(bin);
  }
  // 带上 name=tiku-figure：前端要区分「真实还原的矢量图」和「WMF 占位 SVG」
  // （占位也被渲染成 SVG，不加标记会被当成「公式未转换」灰条）
  return `data:image/svg+xml;name=tiku-figure;base64,${b64}`;
}

/** 从图注文字里抠题号：「（第13题图）」→ '13' */
export function captionNo(caption) {
  const m = /第\s*(\d{1,3})\s*题/.exec(String(caption ?? ''));
  return m ? m[1] : '';
}
