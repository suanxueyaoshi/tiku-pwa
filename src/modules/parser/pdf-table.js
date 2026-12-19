// PDF 表格 / 几何检测纯函数（从 pdf.js 拆出，2026-11-23）
// 只依赖 THRESHOLDS，不碰模块状态、不碰 DOM，便于单独单测。
// pdf.js 保留再导出，老调用方路径不变。

import { THRESHOLDS as T } from './thresholds.js';

/**
 * 把几段挨着的短线聚成「根号」。
 *
 * 根号在 PDF 里是**两段描边**：一条从基线斜上去的短斜线（钩）+ 一条顶部的横线。
 * 所以单看一段的 bbox 分不清它和项目符号、表格角；必须先把 4pt 内相邻的线段
 * 并成一组，再看整组形状：
 *   - 整体 6~26 宽、5~22 高，宽高比 ≥ 1.05（根号是扁的，圆点是方的）；
 *   - **最上面一条必须是横线，且占整组宽度的 60% 以上** —— 这是根号独有的特征，
 *     项目符号、区间号、列表圆点都没有这条顶横线。
 * 这条判据是被真实卷逼出来的：「2027 一轮复习要点」里满页的装饰点曾被当成根号，
 * 输出 `\sqrt{（3）}`、`\sqrt{：}`、`\sqrt{开口向上}`，全是假阳性。
 * @param {{x:number,y:number,w:number,h:number}[]} segs 页面上的小线段（PDF 用户空间）
 */
export function groupRadicals(segs = []) {
  const groups = [];
  const ct = T.radical.clusterTol;
  for (const s of segs) {
    const hit = groups.find((g) => !(s.x > g.x + g.w + ct || s.x + s.w < g.x - ct
      || s.y > g.y + g.h + ct || s.y + s.h < g.y - ct));
    if (hit) {
      const x2 = Math.max(hit.x + hit.w, s.x + s.w);
      const y2 = Math.max(hit.y + hit.h, s.y + s.h);
      hit.x = Math.min(hit.x, s.x);
      hit.y = Math.min(hit.y, s.y);
      hit.w = x2 - hit.x;
      hit.h = y2 - hit.y;
      hit.segs.push(s);
    } else {
      groups.push({ ...s, segs: [s] });
    }
  }
  const out = [];
  const R = T.radical;
  for (const g of groups) {
    if (g.w < R.minW || g.w > R.maxW || g.h < R.minH || g.h > R.maxH) continue;
    // 根号是扁的（12.5×10.1）；方点、圆圈接近正方形
    if (g.w / g.h < R.minAspect) continue;
    // 多条线段聚成的组，顶边必须有一条横线（钩 + 顶横线是根号的画法）
    if (g.segs.length >= 2) {
      const topY = Math.max(...g.segs.map((s) => s.y + s.h));
      const bar = g.segs.some((s) => s.h <= 2.5 && s.w >= g.w * R.barMinRatio
        && Math.abs((s.y + s.h) - topY) <= R.barTopTol);
      if (!bar) continue;
    }
    out.push({ x: g.x, y: g.y, w: g.w, h: g.h });
  }
  return out;
}

/** 一条横线（y 是中心）和一条竖线（x 是中心）是否相交 */
function crossPoint(h, v) {
  const vy1 = v.y;
  const vy2 = v.y + v.h;
  const hx1 = h.x;
  const hx2 = h.x + h.w;
  return v.x > hx1 - 3 && v.x < hx2 + 3 && h.y > vy1 - 3 && h.y < vy2 + 3;
}

/**
 * 按「线相交」把页面上的横线/竖线聚成一张张独立的表。
 *
 * 以前的写法是**全页**把横线 y 去重、竖线 x 去重，然后凑一个覆盖全页的大网格：
 * 一页上只要有两张表（或表外加了条下划线），两条表的分隔线就会被当成同一张表的
 * 内部线，列数虚高、格子全是空串。实测「2027 一轮复习要点」里
 * `["集合运算","","集合的并集","","集合的交集","","","集合的补集"]`
 * 中间那堆空串就是别的表的竖线混进来的。
 *
 * 聚簇之后每张表只用自己的线，互不干扰。
 * @returns {{hs:any[],vs:any[]}[]}
 */
export function clusterTableLines(hs = [], vs = []) {
  const clusters = [];
  const usedH = new Set();
  const usedV = new Set();
  for (let i = 0; i < hs.length; i += 1) {
    if (usedH.has(i)) continue;
    const cl = { hs: [hs[i]], vs: [] };
    usedH.add(i);
    let grew = true;
    while (grew) {
      grew = false;
      for (let k = 0; k < vs.length; k += 1) {
        if (usedV.has(k)) continue;
        if (cl.hs.some((h) => crossPoint(h, vs[k]))) {
          cl.vs.push(vs[k]); usedV.add(k); grew = true;
        }
      }
      for (let k = 0; k < hs.length; k += 1) {
        if (usedH.has(k)) continue;
        if (cl.vs.some((v) => crossPoint(hs[k], v))) {
          cl.hs.push(hs[k]); usedH.add(k); grew = true;
        }
      }
    }
    clusters.push(cl);
  }
  return clusters;
}

/**
 * 每簇线 → 一张表的网格。
 * 三道门槛，都是「宁可不认，不要认错」：
 *   1. 至少 3 条横线 + 3 条竖线（2×2 个格子），更小的当装饰；
 *   2. 横线要跨过簇宽的 60%、竖线跨过簇高的 60%——表格外的下划线、段落分隔线过不了；
 *   3. 面积不超过整页 60%，超过的多半是把整页正文框进去了。
 */
export function tableBoxesFromLines(hs = [], vs = [], viewport) {
  const out = [];
  for (const cl of clusterTableLines(hs, vs)) {
    const ys = [...new Set(cl.hs.map((h) => Math.round(h.y)))].sort((a, b) => a - b);
    const xs = [...new Set(cl.vs.map((v) => Math.round(v.x)))].sort((a, b) => a - b);
    const TB = T.table;
    if (xs.length < TB.minLines || ys.length < TB.minLines) continue;
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    const w = Math.max(...xs) - x;
    const h = Math.max(...ys) - y;
    if (w < TB.minW || h < TB.minH) continue;
    const hOk = cl.hs.filter((l) => l.w >= w * TB.spanRatio).length / cl.hs.length;
    const vOk = cl.vs.filter((l) => l.h >= h * TB.spanRatio).length / cl.vs.length;
    if (hOk < TB.spanRatio || vOk < TB.spanRatio) continue;
    if (w * h > viewport.width * viewport.height * TB.maxPageRatio) continue;
    out.push({ x, y, w, h, xs, ys, hLines: cl.hs, vLines: cl.vs });
  }
  return out;
}

export function tableRows(content, box, viewport) {
  const xs = box.xs ?? [];
  const ys = box.ys ?? [];
  if (xs.length < T.table.minLines || ys.length < T.table.minLines) return null;
  const rows = Array.from({ length: ys.length - 1 }, () => Array.from({ length: xs.length - 1 }, () => []));
  for (const item of content.items ?? []) {
    if (!item.str) continue;
    const [x, y] = viewport.convertToViewportPoint(item.transform?.[4] ?? 0, item.transform?.[5] ?? 0);
    const w = item.width ?? 0;
    if (x < box.x || x > box.x + box.w || y < box.y || y > box.y + box.h) continue;
    // 表格里的字是**居中**排在格里的，用中心点定列比用左边界稳：
    // 左边界判会把跨格的长文本（整段正文被框进来）塞进左边那个小格。
    const cx = x + w / 2;
    let ci = -1;
    let ri = -1;
    for (let i = 0; i < xs.length - 1; i += 1) if (cx >= xs[i] && cx < xs[i + 1]) { ci = i; break; }
    for (let i = 0; i < ys.length - 1; i += 1) if (y >= ys[i] && y < ys[i + 1]) { ri = i; break; }
    if (ci < 0 || ri < 0) continue;
    const cw = xs[ci + 1] - xs[ci];
    // 比格子还宽一倍以上的字块不是单元格内容，是会错位的正文
    if (w > cw * 2) continue;
    // 右边越出格子的也丢掉：表格下面紧接的正文常常被最后一条横线框进来
    if (x + w > xs[ci + 1] + T.table.colTol) continue;
    rows[ri][ci].push({ x, y, w, s: item.str });
  }
  // 格内顺序：先按行、再按列。这里的 y 是 viewport 坐标（朝下），所以是**升序**——
  // 写成 b.y - a.y 会把每个格子的两行字上下颠倒，拼出「后半句在前半句前面」。
  const out = rows.map((r) => r.map((cell) => cell
    .sort((a, b) => (Math.abs(a.y - b.y) > T.table.rowSortTol ? a.y - b.y : a.x - b.x))
    .map((c) => c.s).join('').trim()));
  let filled = 0;
  for (const r of out) for (const c of r) if (c) filled += 1;
  if (filled < T.table.minFilled) return null;
  // 一格塞进一段话 = 表格框把下方正文框住了，这张「表」不可信
  const lens = out.flat().filter(Boolean).map((c) => c.length);
  const avg = lens.reduce((a, b) => a + b, 0) / Math.max(1, lens.length);
  if (lens.some((n) => n > T.table.longCellMin && n > avg * T.table.longCellRatio)) return null;
  return out;
}

function hasV(line, x, y1, y2) {
  return Math.abs((line.x + line.w / 2) - x) < 3 && line.y <= y1 + 2 && line.y + line.h >= y2 - 2;
}
function hasH(line, y, x1, x2) {
  return Math.abs((line.y + line.h / 2) - y) < 3 && line.x <= x1 + 2 && line.x + line.w >= x2 - 2;
}

/** 线框缺失的相邻格 = 合并格；返回与 rows 同形的 spans（左上角放 colspan/rowspan）。 */
export function tableSpans(rows, box) {
  const nR = rows.length;
  const nC = rows[0]?.length ?? 0;
  const spans = Array.from({ length: nR }, () => Array.from({ length: nC }, () => ({})));
  if (!nR || !nC || !box?.xs || !box?.ys) return spans;
  if (!(box.vLines ?? []).length && !(box.hLines ?? []).length) return spans;
  const seen = Array.from({ length: nR }, () => Array(nC).fill(false));
  for (let r = 0; r < nR; r += 1) {
    for (let c = 0; c < nC; c += 1) {
      if (seen[r][c]) continue;
      let col = 1;
      while (c + col < nC) {
        const x = box.xs[c + col];
        const y1 = box.ys[r];
        const y2 = box.ys[r + 1];
        if ((box.vLines ?? []).some((l) => hasV(l, x, y1, y2))) break;
        col += 1;
      }
      let row = 1;
      while (r + row < nR) {
        const y = box.ys[r + row];
        let ok = true;
        for (let k = c; k < c + col; k += 1) {
          const x1 = box.xs[k];
          const x2 = box.xs[k + 1];
          if ((box.hLines ?? []).some((l) => hasH(l, y, x1, x2))) { ok = false; break; }
        }
        if (!ok) break;
        row += 1;
      }
      spans[r][c] = { colspan: col, rowspan: row };
      for (let rr = r; rr < r + row; rr += 1) {
        for (let cc = c; cc < c + col; cc += 1) {
          seen[rr][cc] = true;
          if (rr !== r || cc !== c) spans[rr][cc] = { skip: true };
        }
      }
    }
  }
  return spans;
}

/** 合并格里的文字可能被 PDF 放在中间行；收拢到左上角 */
export function mergeTableText(rows, spans) {
  const out = rows.map((r) => r.slice());
  for (let r = 0; r < out.length; r += 1) {
    for (let c = 0; c < (out[r]?.length ?? 0); c += 1) {
      const s = spans?.[r]?.[c] ?? {};
      if (s.skip) continue;
      if (!s.rowspan && !s.colspan) continue;
      const parts = [];
      for (let rr = r; rr < r + (s.rowspan || 1); rr += 1) {
        for (let cc = c; cc < c + (s.colspan || 1); cc += 1) {
          const v = out[rr]?.[cc];
          if (v) parts.push(v);
          if (rr !== r || cc !== c) out[rr][cc] = '';
        }
      }
      out[r][c] = parts.join(' ').trim();
    }
  }
  return out;
}

/**
 * 矢量图候选：位图/表格之外的独立图形。
 * 四图题（A/B/C/D 四个函数图象）常是矢量画的，页面上没有位图可抓，
 * 靠这个把它们裁成图片挂到选项上。
 * @param {{x:number,y:number,w:number,h:number}[]} vectors
 * @param {{x:number,y:number,w:number,h:number}[]} occupied 位图与表格框（矢量图若压在它们上面就是重复）
 */
export function pickVectorFigures(vectors = [], occupied = []) {
  const area = (b) => Math.max(0, b.w) * Math.max(0, b.h);
  const overlapRatio = (a, b) => {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (w <= 0 || h <= 0) return 0;
    const aA = area(a);
    return aA > 0 ? (w * h) / aA : 0;
  };
  const VF = T.vectorFigure;
  return vectors.filter((v) => {
    if (v.w < VF.minW || v.h < VF.minH) return false;    // 太小：根号、分数线的残片
    if (area(v) < VF.minArea) return false;
    if (v.w / v.h > VF.maxAspect || v.h / v.w > VF.maxAspect) return false; // 太扁：横线、竖线、装订条
    return !occupied.some((b) => overlapRatio(v, b) > VF.maxOverlap);
  });
}
