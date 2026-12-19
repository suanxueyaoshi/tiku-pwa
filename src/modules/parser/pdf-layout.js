// PDF 分栏判定：这页到底是「通栏」还是「左右双栏」。
//
// 为什么必须判：解析时按 midX 把每个字块归到左栏/右栏，然后「左栏读到底、再读右栏」。
// 这个读法只对真双栏成立。遇到通栏卷（山东春考就是这样：选项 A、B 在左半、C、D 在右半），
// 整页会被拆成「左半页从上到下，再右半页从上到下」，解析文字被塞进选项里，
// 题目的选项凑不齐 4 个。
//
// 判据必须按「字块」算，不能先把同一基线的字块合并成一行再算：
// 真双栏的左右两栏行距一样，左栏第 3 行和右栏第 3 行往往就在同一条基线上，
// 合并成一行之后它「看起来横跨整页」，于是永远判成通栏 —— 这就是这类判定的经典坑。
// 只看字块本身有没有压在中缝上，两栏排版时中缝是一道干净的白槽。
import { THRESHOLDS as T } from './thresholds.js';

/** 中缝白槽半宽（pt）：真双栏这条带子里几乎不会有字 */
const GAP = T.layout.gap;

/**
 * 一页的分栏证据。
 * - crossChars：落在中缝上的字数占比（通栏正文会大面积压线）
 * - crossLines：有字压中缝的基线占比（比字数更稳，公式行字少也一样算）
 * - balance：左右两侧字数之比（真双栏两栏差不多；通栏几乎全在左半边）
 * @returns {{total:number,cross:number,left:number,right:number,lines:number,crossLines:number,
 *            crossRatio:number,lineRatio:number,balance:number,layout:'single'|'two'|'unknown'}}
 */
export function columnStats(items = [], width = 0) {
  const midX = (Number(width) || 0) / 2;
  let total = 0;
  let cross = 0;
  let left = 0;
  let right = 0;
  const ys = [];
  const crossYs = [];
  for (const it of items) {
    const n = String(it?.str ?? '').replace(/\s+/g, '').length;
    if (!n) continue;
    const x0 = Number(it.x) || 0;
    const x1 = x0 + (Number(it.w) || 0);
    total += n;
    const onStrip = x0 < midX + GAP && x1 > midX - GAP;
    if (onStrip) {
      cross += n;
      crossYs.push(it.y);
    } else if (x1 <= midX - GAP) left += n;
    else right += n;
    ys.push(it.y);
  }
  const lines = clusterYs(ys).length;
  const crossLines = clusterYs(crossYs).length;
  const crossRatio = total ? cross / total : 0;
  const lineRatio = lines ? crossLines / lines : 0;
  const wide = Math.max(left, right);
  const balance = wide ? Math.min(left, right) / wide : 0;
  return {
    total, cross, left, right, lines, crossLines, crossRatio, lineRatio, balance,
    layout: judge({ total, crossRatio, lineRatio, balance }),
  };
}

/** 把一堆基线聚成行数（同一基线误差 8pt 内算一行） */
function clusterYs(ys = []) {
  const sorted = [...ys].sort((a, b) => a - b);
  const out = [];
  for (const y of sorted) {
    if (out.length && Math.abs(y - out[out.length - 1]) <= T.layout.rowTol) continue;
    out.push(y);
  }
  return out;
}

/**
 * 单页判决。阈值来自实测：
 *  - 2024 山东卷（通栏）每页压缝字数 15%~70%、压缝基线 55% 以上；
 *  - 2025/2026 卷（通栏）压缝字数 57%~84%；
 *  - 合成双栏卷（20 栏正文）压缝字数 ≈0、压缝基线 ≈0、左右字数≈1。
 * 任一「像通栏」的证据成立就判通栏；只有三条都被否掉才当双栏。
 * 宁可判通栏：判错只是顺序略乱，判反会把选项和解析搅在一起，不可修复。
 */
export function judge({ total = 0, crossRatio = 0, lineRatio = 0, balance = 0 } = {}) {
  if (!total || total < T.layout.minTotal) return 'unknown'; // 图解页、纯公式页证据不足
  if (crossRatio >= T.layout.crossRatio) return 'single';
  if (lineRatio >= T.layout.lineRatio) return 'single';
  if (balance < T.layout.balance) return 'single';
  return 'two';
}

/**
 * 整卷判决：一份卷子只该有一种读法。
 *
 * 单页证据不可全信：通栏卷里「A、B 一行、C、D 一行」的图选项页，左右字数恰好平衡、
 * 又没有字压中缝，单看它就像双栏——真按双栏读，四个选项会被拆成「左边两个先读完」。
 * 所以只要整卷多数证据页是通栏，全卷都按通栏读。
 * 反过来，多数是双栏时，少数被明确判成通栏的页（标题页、整页跨栏的正文）仍然照它自己走。
 * @param {string[]} layouts 每页的 judge 结果
 */
export function decideLayout(layouts = []) {
  const known = layouts.filter((x) => x === 'single' || x === 'two');
  const single = known.filter((x) => x === 'single').length;
  const two = known.length - single;
  if (known.length && single > two) return layouts.map(() => 'single');
  return layouts.map((x) => (x === 'unknown' ? 'two' : x));
}
