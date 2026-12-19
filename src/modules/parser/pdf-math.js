// 行内公式重组：PDF 文字层把公式拆成一个个字块，这里按证据强弱拼回 LaTeX。
//
// 三步，越来越靠猜：
//   1. 矢量分数线（最硬）：线是 PDF 自己画的，分子在线上、分母在线下、x 被线盖住。
//      有它就不用「上下配对」猜，还能救「分子居左、分母居中」这类不重叠的排法。
//   2. 上下配对（Word 导出的 PDF 常见，没有分数线）：一块在上、一块在下、x 有交叠就配。
//   3. 字号 + 基线偏移：抬起来的是上标，压下去且紧跟前字的是下标。
//
// 判据全在这个文件（纯函数，好单测），pdf.js 只负责把字块和横线递进来。
// 坐标系：items 的 y 是 PDF 用户空间（朝上，基线位置），与 pageBoxes 里
// applyTransform 之后、convertToViewportPoint 之前的坐标同一个空间。
// 经验阈值不在本文件里写死，统一从 thresholds.js 读（改一处、版本自动变）。
import { THRESHOLDS as T } from './thresholds.js';

// 纯括号 / 纯运算符的字块：它们比正文大一号是常规排法（14pt 括号配 10.8pt 正文），
// 不能拿来当「主字号」。注意含 −(U+2212)、×÷，以及中英文括号。
const PUNCT_ONLY = /^[()[\]{}（）【】「」『』〈〉|｜·•,，.。;；:：!！?？'"“”‘’\-−–—+＋=＝<>＜＞×÷∕/\\%‰#&*]+$/;

/**
 * 一行里的主字号：抛开纯括号/运算符之后，取**最大**的那个字号。
 * 三个坑都要躲：
 *   1. 括号、绝对值符号比正文大 2~3pt，取最高会把正常数字当小字（先被 PUNCT_ONLY 排除）；
 *   2. 选项行里分式的分子分母一排就是十几个小字，按字数加权会让小字反超（7.0 压过 10.5）；
 *   3. 短行（独占一个 x^2）里主字只有 1 个字块，任何「占比」「字数」门槛都会把小字推上去。
 * 上下标永远比主字号小，所以取最大是安全的；整行只有符号时才退回字数最多的那个。
 * @param {{h:number,str:string}[]} items
 */
export function dominantHeight(items = []) {
  const stat = new Map();
  let bestK = 0;
  for (const it of items) {
    const h = Number(it.h) || 0;
    if (h <= 0) continue;
    const k = Math.round(h * 10);
    const text = String(it.str ?? '');
    const s = stat.get(k) ?? { chars: 0, blocks: 0 };
    s.chars += text.replace(/\s+/g, '').length || 1;
    s.blocks += 1;
    stat.set(k, s);
    if (text.trim() && !PUNCT_ONLY.test(text.trim())) bestK = Math.max(bestK, k);
  }
  if (bestK) return bestK / 10;
  let bestN = -1;
  for (const [k, s] of stat) if (s.chars > bestN) { bestK = k; bestN = s.chars; }
  return bestK / 10;
}

/** 主字号那一批字的中位基线；上标/下标就是相对它抬起来或压下去的 */
export function dominantBaseline(items = [], baseH = 0) {
  const ys = items
    .filter((it) => Number(it.h) > 0 && baseH > 0 && Number(it.h) >= baseH * T.math.dominantMinRatio)
    .map((it) => it.y)
    .sort((a, b) => a - b);
  return ys.length ? ys[Math.floor(ys.length / 2)] : (items[0]?.y ?? 0);
}

const leftOf = (arr) => Math.min(...arr.map((it) => it.x));
const rightOf = (arr) => Math.max(...arr.map((it) => it.x + (it.w ?? 0)));
const spanW = (arr) => (arr.length ? rightOf(arr) - leftOf(arr) : 0);

// 被开方数的收尾：这些字符之后就不再属于根号（运算符、关系符、分隔符）
const SQRT_STOP = /[+\-−–—=＝<>＜＞×÷∕/,，、。；;：:！!？?]/;
// 根号左右两端都必须是**数学内容**。左边用否定式：只要不是中文和全角标点就行
// （`36√3` 前面是数字、`=√3` 前面是等号、`+√3` 前面是加号，都算）；
// 被开方数用肯定式：必须是数字、字母或半角左括号 —— 中文试卷里满页的列表圆点、
// 区间号、「（3）」序号都过不了这条，「（3）判断函数单调性」前面的装饰点
// 曾被认成根号，输出 `\sqrt{（3）}判断…`。
const SQRT_LEFT = /[^\u4e00-\u9fa5，。、；：？！（）【】「」“”‘’…—]$/;
const SQRT_HEAD = /^[\dA-Za-z(]/;

/**
 * 根号：PDF 里的根号**不是字符**，是 13×10 的矢量笔画（实测 `36√3` 里
 * 「36」和「3」之间 gap 6.9pt，正好夹着这个路径；文字层里一个 √ 都读不到）。
 * 判据三条，缺一不可：
 *   1. 尺寸像根号（宽 6~30、高 5~24），不是分数线也不是图形；
 *   2. 垂直位置压在基线附近（根号覆盖一整个字符高，中心略高于基线）；
 *   3. 横线盖住右边那个字块的顶部（根号右边界不早于它左边 6pt 以上）——
 *      这条把「选项前的小圆点」「段落装饰线」挡在外面。
 * 被开方数只吞**一个**字块；以左括号开头时配到对应的右括号（`√(a+b)` 常拆成多块）。
 * 多块会被合成一个虚拟字块 `\sqrt{...}`，后面的分式判定就当它是普通内容。
 * @returns {any[]} 合并后的字块序列（新数组，不改入参）
 */
export function mergeRadicals(list = [], radicals = [], baseH = 0, baseY = 0) {
  const base = (list ?? []).filter(Boolean);
  if (!radicals.length || !(baseH > 0) || !base.length) return base.map((it) => ({ ...it }));
  const open = /[（(]/g;
  const close = /[）)]/g;
  const countOf = (s, re) => (String(s ?? '').match(re) || []).length;
  // 先按**原始下标**把所有根号定位完（中途不改数组，避免下标漂移）
  const spans = [];
  const taken = new Set();
  for (const r of [...radicals].sort((a, b) => a.x - b.x)) {
    if (taken.has(r)) continue;
    const rw = Number(r.w) || 0;
    const rh = Number(r.h) || 0;
    const R = T.radical;
    if (rw < R.mergeMinW || rw > R.mergeMaxW || rh < R.mergeMinH || rh > R.mergeMaxH) continue;
    const cy = (Number(r.y) || 0) + rh / 2;
    // 垂直容差给得宽：根号可能挂在**分子**那一行的基线上（`\frac{\sqrt{3}}{2}`），
    // 整行 baseH 又可能被 `=` 这类纯标点带偏到 7pt。尺寸窗口（6~30 × 5~24）
    // 已经把表格线、页眉装饰挡在外面了，这里不必再掐得那么死。
    if (cy < baseY - baseH * R.mergeYAbove || cy > baseY + baseH * R.mergeYBelow) continue;
    const right = (Number(r.x) || 0) + rw;
    // ① 左边紧贴一个字符时，要求它紧挨着且是数学内容（`36√3` 里钩尖正好挨着 6）；
    //    根号在**行首**是允许的（「√2 是无理数」），这时只能靠 ④ 的
    //    「被开方数是数字/字母/半角括号」来挡中文场景的列表圆点。
    const left = base
      .map((it) => ({ it, right: (Number(it.x) || 0) + (Number(it.w) || 0) }))
      .filter((x) => x.right <= (Number(r.x) || 0) + 2)
      .sort((a, b) => b.right - a.right)[0];
    if (left) {
      if ((Number(r.x) || 0) - left.right > 4) continue;
      if (!SQRT_LEFT.test(String(left.it.str ?? '').trim())) continue;
      // ② 根号比左边的字高：根号要罩住一整个字符，居中的小圆点只有三四个点高
      if (rh < (Number(left.it.h) || 0) * 0.75) continue;
    }
    // ③ 根号的顶边接近字符顶部（根号是「从基线拉到字顶」的）
    if ((Number(r.y) || 0) + rh < baseY + baseH * 0.7) continue;
    let i = -1;
    for (let k = 0; k < base.length; k += 1) {
      if (taken.has(k)) continue;
      if (Number(base[k].x) >= (Number(r.x) || 0) - 2) { i = k; break; }
    }
    if (i < 0) continue;
    // ④ 横线要盖住被开方数：右端落在它的后半段里（`36√3` 实测 582 vs 3 的 576~581）。
    //    「盖住一点点」或「盖过头」都不是根号。
    const cw = Number(base[i].w) || 0;
    const cx0 = Number(base[i].x) || 0;
    if (right < cx0 + cw * 0.4 || right > cx0 + cw + 6) continue;
    // ⑤ 被开方数的**中心**必须落在根号覆盖范围内。
    //    只比右边界不够：`2√3` 里根号画在 3 上，但 bbox 起点可能压到 2 的右边，
    //    结果 2 被吞成 `\sqrt{2}3`（语义全错）。
    const cxm = cx0 + cw / 2;
    if (cxm < (Number(r.x) || 0) - 1 || cxm > right + 1) continue;
    if (!SQRT_HEAD.test(String(base[i].str ?? '').trim())) continue;
    let j = i;
    const head = String(base[i].str ?? '').trim();
    if (/^[（(]/.test(head)) {
      // 括号配对：逐块数括号，配平就停（`√(a+b)` 常被拆成 ( a + b ) 五块）
      let depth = countOf(head, open) - countOf(head, close);
      let k = i + 1;
      while (depth > 0 && k < base.length && !taken.has(k)) {
        depth += countOf(base[k].str, open) - countOf(base[k].str, close);
        j = k;
        k += 1;
      }
    }
    taken.add(r);
    spans.push({ i, j, x: Number(r.x) || 0, right });
  }
  if (!spans.length) return base.map((it) => ({ ...it }));

  // 再按升序重建：一个 span 输出一个 `\sqrt{...}` 字块，被吞的直接跳过
  const byStart = new Map(spans.map((s) => [s.i, s]));
  const out = [];
  for (let k = 0; k < base.length; k += 1) {
    const sp = byStart.get(k);
    if (!sp) { out.push({ ...base[k] }); continue; }
    const body = base.slice(sp.i, sp.j + 1).map((it) => String(it.str ?? '')).join('').trim();
    if (!body) { out.push({ ...base[k] }); continue; }
    let text = `\\sqrt{${body}}`;
    // 一块里混着根号外面得内容（`√2x` 读成「2x」一块）：只取开头那一截进根号
    let tailStr = '';
    if (sp.j === sp.i) {
      const raw = String(base[k].str ?? '');
      const cut = raw.search(SQRT_STOP);
      if (cut > 0) {
        text = `\\sqrt{${raw.slice(0, cut)}}`;
        tailStr = raw.slice(cut);
      }
    }
    const w = Math.max(Number(base[k].w) || 0, sp.right - (Number(base[k].x) || 0));
    // token 的左边界要退到根号的钩尖：根号画在被开方数左边，还在那个位置算宽度
    // 会让后面的分式判定以为「分子只有 5pt 宽」，分数线一比就超宽，配不出分式。
    const tx = Math.min(sp.x, Number(base[k].x) || 0);
    out.push({ ...base[k], str: text, x: tx, w: Math.max(w, sp.right - tx) });
    if (tailStr) out.push({ ...base[k], str: tailStr, x: (Number(base[k].x) || 0) + w, w: 0 });
    k = sp.j;
  }
  return out;
}

/**
 * 同上/同下一组：分子「x²」里的 2 比 x 高 3pt，不能因为基线不同就拆成两块，
 * 否则 \frac{x^{2}}{2} 会变成 \frac{x}{2}^{2}。用「x 紧邻」而非「y 相同」当主判据。
 */
function groupSameBaseline(arr, tol = T.math.baselineTol) {
  const groups = [];
  for (const it of [...arr].sort((a, b) => a.x - b.x)) {
    const g = groups.find((x) => Math.abs(x.y - it.y) <= tol
      && it.x <= x.maxX + Math.max(2, (it.w ?? 0) * T.math.baselineGroupRatio));
    if (g) { g.items.push(it); g.maxX = Math.max(g.maxX, it.x + (it.w ?? 0)); }
    else groups.push({ y: it.y, minX: it.x, maxX: it.x + (it.w ?? 0), items: [it] });
  }
  return groups;
}

/** 一段字块拼成 LaTeX（段内还有上标时一并处理，如 \frac{x^{2}}{2}） */
function joinSegment(items, baseH0 = 0, baseY0 = 0) {
  if (!items.length) return '';
  // 段内的基准要自己算：分子段整体比整行基线高 6pt，拿整行的 baseY 去量，
  // 分子里的每个字都会被判成上标（3 上 5 下会拼成 \frac{^{3}}{5}）。
  const baseH = dominantHeight(items) || baseH0;
  const baseY = dominantBaseline(items, baseH) || baseY0;
  const lift = Math.max(T.math.liftMin, baseH * T.math.liftRatio);
  const small = (it) => it.h > 0 && it.h < baseH * T.math.smallRatio;
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let out = '';
  let mode = '';
  let prevRight = -Infinity;
  const close = () => { if (mode) { out += '}'; mode = ''; } };
  for (const it of sorted) {
    const text = String(it.str ?? '');
    if (!text.trim()) continue;
    const up = small(it) && it.y > baseY + lift;
    const down = small(it) && it.y < baseY - lift
      && it.x - prevRight <= Math.max(2, baseH * T.math.followRatio);
    const next = up ? '^' : (down ? '_' : '');
    if (next !== mode) {
      close();
      if (next) { out += next + '{'; mode = next; }
    }
    out += text;
    prevRight = it.x + (it.w ?? 0);
    if (!next) close();
  }
  close();
  return out;
}

/**
 * 用矢量分数线切分式。
 * @param {{str:string,x:number,y:number,w:number,h:number}[]} list
 * @param {{x:number,y:number,w:number}[]} hLines 细横线（PDF 坐标，y 是线中心）
 * @returns {{items:any[], x:number, w:number, text:string}[]}
 */
export function findFractions(list, hLines = [], baseH = 0, baseY = 0) {
  const out = [];
  if (!hLines.length || !(baseH > 0)) return out;
  const taken = new Set();
  for (const ln of hLines) {
    const w = Number(ln.w) || 0;
    // 分数线一般 10~420pt；过了这个范围是表格线、填空横线、装饰线
    if (w < 10 || w > 420) continue;
    // 数学轴在基线略上方；偏太多的是下划线（基线下方）或页眉装饰（上方远处）
    const dy = Number(ln.y) - baseY;
    if (dy < -baseH * 0.35 || dy > baseH * 0.8) continue;
    const x1 = Number(ln.x);
    const x2 = x1 + w;
    const inRange = (it) => {
      const cx = it.x + (it.w ?? 0) / 2;
      return cx >= x1 - 6 && cx <= x2 + 6;
    };
    const up = list.filter((it) => !taken.has(it) && inRange(it)
      && it.y > ln.y + 0.8 && it.y <= ln.y + baseH * 1.3);
    const dn = list.filter((it) => !taken.has(it) && inRange(it)
      && it.y < ln.y - 0.8 && it.y >= ln.y - baseH * 1.3);
    if (!up.length || !dn.length) continue;
    // 分子/分母是「一块内容」，宽度与线相当；远窄于线的是下划线配零星文字
    const widest = Math.max(spanW(up), spanW(dn));
    if (widest < 2) continue;
    if (w > widest * 1.8 || w < widest * 0.45) continue;
    const num = joinSegment(up, baseH, baseY);
    const den = joinSegment(dn, baseH, baseY);
    if (!num || !den) continue;
    for (const it of up) taken.add(it);
    for (const it of dn) taken.add(it);
    out.push({ items: [...up, ...dn], x: x1, w, text: `\\frac{${num}}{${den}}` });
  }
  return out;
}

/**
 * 没有矢量线时的兜底：上面一小块 + 下面一小块，x 有交叠就配成分式。
 * 实测自 23 级月考卷（Word 导出，分数没有分数线）：
 * 「3 在上、5 在下」要还原成 \frac{3}{5}。
 */
export function findFractionsByPairing(list, baseH = 0, baseY = 0) {
  const out = [];
  if (!(baseH > 0)) return out;
  // 分式的分子分母离中轴都远（各 5~7pt）；组合数 C₆ʳ、排列数 A₅² 的上下标只挪了 3pt 左右。
  // 只挪一点点的是上下标，不是分式——不然 C₆ʳ 会被拼成 \frac{r}{6}，语义全错。
  const far = Math.max(T.math.farMin, baseH * T.math.farRatio);
  const small = (it) => it.h > 0 && it.h < baseH * T.math.smallRatio;
  const above = list.filter((it) => small(it) && it.y > baseY + far);
  const below = list.filter((it) => small(it) && it.y < baseY - far);
  if (!above.length || !below.length) return out;
  const aboveGroups = groupSameBaseline(above, Math.max(T.math.baselineTol, baseH * T.math.baselineGroupRatio));
  const belowGroups = groupSameBaseline(below, Math.max(T.math.baselineTol, baseH * T.math.baselineGroupRatio));
  const usedBelow = new Set();
  for (const a of aboveGroups) {
    let best = null;
    for (const b of belowGroups) {
      if (usedBelow.has(b)) continue;
      const overlap = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
      const gap = Math.abs(a.minX - b.minX);
      if (overlap < -4 && gap > 10) continue;
      const d = gap + Math.abs(overlap);
      if (!best || d < best.d) best = { b, d };
    }
    if (!best) continue;
    const num = joinSegment(a.items, baseH, baseY);
    const den = joinSegment(best.b.items, baseH, baseY);
    if (!den) continue;
    // 没有分数线时更保守：中文上下排的多半是答案对错、注音、两行注释，不是分式。
    // 真有分数线时（findFractions）不设这个限制，线是硬证据。
    if (/[\u4e00-\u9fa5]/.test(num + den)) continue;
    usedBelow.add(best.b);
    out.push({
      items: [...a.items, ...best.b.items],
      x: Math.min(a.minX, best.b.minX),
      w: Math.max(a.maxX, best.b.maxX) - Math.min(a.minX, best.b.minX),
      text: `\\frac{${num}}{${den}}`,
    });
  }
  return out;
}

/**
 * 一行的字块 → LaTeX。
 * @param {{str:string,x:number,y:number,w:number,h:number}[]} items 已按 x 排序的单行字块
 * @param {{hLines?:{x:number,y:number,w:number}[], radicals?:{x:number,y:number,w:number,h:number}[], formMode?:boolean}} opts
 */
export function joinInline(items = [], { hLines = [], radicals = [], formMode = false } = {}) {
  const raw = (items ?? []).filter((it) => String(it.str ?? '').trim().length > 0);
  if (!raw.length) return '';
  // 0) 根号先并（根号常出现在分数线上下，即分式的分子/分母里）：
  //    并完之后 `\sqrt{3}` 就是一个普通字块，后面的分式判定不必知道根号存在。
  const probeH = dominantHeight(raw);
  const probeY = dominantBaseline(raw, probeH);
  const list = mergeRadicals(raw, radicals, probeH, probeY)
    .filter((it) => String(it.str ?? '').trim().length > 0);
  if (!list.length) return '';
  const baseH = dominantHeight(list);
  const baseY = dominantBaseline(list, baseH);
  const used = new Set();
  const tokens = [];

  // 1) 矢量分数线（硬证据）
  for (const f of findFractions(list, hLines, baseH, baseY)) {
    for (const it of f.items) used.add(it);
    tokens.push({ x: f.x, w: f.w, text: f.text });
  }
  // 2) 上下配对（没被线覆盖的部分）
  const restAfterLines = list.filter((it) => !used.has(it));
  for (const f of findFractionsByPairing(restAfterLines, baseH, baseY)) {
    for (const it of f.items) used.add(it);
    tokens.push({ x: f.x, w: f.w, text: f.text });
  }

  // 3) 剩下的按 x 顺序走，抬起来的出上标、压下去且紧跟前字的出下标。
  //    以前只在「整行没有分母」时才出上标（!hasLower），一行里既有分式又有幂，
  //    幂就被整行吃掉；现在分式已经先摘走了，剩下的照常判。
  const lift = Math.max(T.math.liftMin, baseH * T.math.liftRatio);
  const small = (it) => it.h > 0 && it.h < baseH * T.math.smallRatio;
  const rest = list.filter((it) => !used.has(it)).sort((a, b) => a.x - b.x);
  let prevRight = -Infinity;
  let i = 0;
  while (i < rest.length) {
    const it = rest[i];
    const text = String(it.str ?? '');
    const up = small(it) && it.y > baseY + lift;
    const down = small(it) && it.y < baseY - lift
      && it.x - prevRight <= Math.max(2, baseH * T.math.followRatio);
    const kind = up ? '^' : (down ? '_' : '');
    if (!kind) {
      tokens.push({ x: it.x, w: it.w ?? 0, text });
      prevRight = it.x + (it.w ?? 0);
      i += 1;
      continue;
    }
    const seg = [];
    while (i < rest.length) {
      const cur = rest[i];
      const curUp = small(cur) && cur.y > baseY + lift;
      const curDown = small(cur) && cur.y < baseY - lift;
      if (kind === '^' ? curUp : curDown) { seg.push(cur); i += 1; } else break;
    }
    const segText = seg.map((s) => String(s.str ?? '')).join('').trim();
    const x1 = seg[0].x;
    const segW = rightOf(seg) - x1;
    // 太长或带中文的多半是被拆散的正文，不是上下标；宁可平铺也别包进花括号
    if (!segText || segText.length > 12 || /[\u4e00-\u9fa5]/.test(segText) || /[，。；：？！]/.test(segText)) {
      tokens.push({ x: x1, w: segW, text: segText });
    } else {
      tokens.push({ x: x1, w: segW, text: `${kind}{${segText}}` });
    }
    prevRight = rightOf(seg);
  }

  tokens.sort((a, b) => a.x - b.x);
  let line = '';
  let lastRight = -Infinity;
  for (const t of tokens) {
    if (formMode && lastRight > -Infinity && t.x - lastRight > 12) line += ' | ';
    line += t.text;
    lastRight = t.x + (t.w ?? 0);
  }
  return line;
}
