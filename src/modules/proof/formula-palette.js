// 公式点选面板 + 空框拦截（第2批 · 老师不用会写 LaTeX）
// ---------------------------------------------------------------------------
// 为什么要有它：实时渲染早就有，但老师得手写 \frac{\sqrt{x}}{x-3}——不会写
//   LaTeX 就用不了。这里给一组常用符号，点一下插到光标处，留空的框拦住不让采用。
//
// 铁律：
//   · 只产出「要插入的 LaTeX 串」和「空框诊断」，不碰 DOM、不写库、不联网。
//   · 空框只拦 `\frac{}{}` / `\sqrt{}` / `^{}` / `_{}` 这种**没填的公式参数**，
//     不碰填空横线 `____`、`___( )`（那是题目本身，不是没写完的公式）。
//   · 采用后仍要老师点确认才入库——这条闸门不因「改得动」而松。
// ---------------------------------------------------------------------------

/** 常用符号：点一下插入，光标停在下划线处（caret 用 | 表示，插入时去掉）。 */
export const SYMBOL_GROUPS = Object.freeze([
  {
    label: '结构',
    items: [
      { label: '分式', tex: '\\frac{|}{|}' },
      { label: '根号', tex: '\\sqrt{|}' },
      { label: 'n次根', tex: '\\sqrt[|]{|}' },
      { label: '上标', tex: '^{|}' },
      { label: '下标', tex: '_{|}' },
      { label: '绝对值', tex: '\\left||\\right|' },
    ],
  },
  {
    label: '关系',
    items: [
      { label: '≤', tex: '\\leq ' },
      { label: '≥', tex: '\\geq ' },
      { label: '≠', tex: '\\ne ' },
      { label: '∈', tex: '\\in ' },
      { label: '∉', tex: '\\notin ' },
      { label: '⊆', tex: '\\subseteq ' },
      { label: '∞', tex: '\\infty ' },
      { label: '±', tex: '\\pm ' },
    ],
  },
  {
    label: '希腊',
    items: [
      { label: 'α', tex: '\\alpha ' },
      { label: 'β', tex: '\\beta ' },
      { label: 'θ', tex: '\\theta ' },
      { label: 'Δ', tex: '\\Delta ' },
      { label: 'π', tex: '\\pi ' },
      { label: 'Σ', tex: '\\sum ' },
    ],
  },
  {
    // 整段模板：只放中学真正常用的，点一下就出半成品，光标落在要填的地方。
    // 用 [[Caret]] 而不是 | 做光标标记——绝对值本身就要用竖线，两者会打架。
    label: '常用式',
    items: [
      { label: '集合', tex: '\\{[[Caret]]\\}' },
      { label: '区间', tex: '([[Caret]],)' },
      { label: '函数', tex: 'f([[Caret]])= ' },
      { label: 'log', tex: '\\log_{[[Caret]]}x' },
      { label: '向量', tex: '\\vec{[[Caret]]}' },
      { label: '绝对值', tex: '\\left\\lvert [[Caret]] \\right\\rvert' },
    ],
  },
]);

/** 把光标标记去掉，返回真正插入的串与光标应停的偏移。
 *  新模板用 [[Caret]]（不碰竖线）；老模板的 | 照旧兼容。 */
export function resolveInsert(tex = '') {
  const s = String(tex ?? '');
  const named = s.indexOf('[[Caret]]');
  if (named >= 0) {
    return { text: s.slice(0, named) + s.slice(named + 9), caret: named };
  }
  const caret = s.indexOf('|');
  return {
    text: s.replace(/\|/g, ''),
    caret: caret < 0 ? s.length : caret,
  };
}

/**
 * 空框诊断：找出没填的公式参数。
 * 返回 [{ start, end, kind, label }]，空数组表示没有空框。
 */
export function emptySlots(text = '') {
  const s = String(text ?? '');
  const out = [];
  // \frac{}{} 任一参数空都要报；\sqrt{}、^{}、_{} 同理
  const patterns = [
    { re: /\\frac\s*\{\s*\}\s*\{\s*\}/g, kind: 'frac-both', label: '分式的分子分母都是空的' },
    { re: /\\frac\s*\{\s*\}\s*\{/g, kind: 'frac-num', label: '分式的分子是空的' },
    { re: /\\frac\s*\{[^}]*\}\s*\{\s*\}/g, kind: 'frac-den', label: '分式的分母是空的' },
    { re: /\\sqrt\s*(?:\[\s*\])?\s*\{\s*\}/g, kind: 'sqrt', label: '根号里是空的' },
    { re: /\^\s*\{\s*\}/g, kind: 'sup', label: '上标是空的' },
    { re: /_\s*\{\s*\}/g, kind: 'sub', label: '下标是空的' },
  ];
  for (const p of patterns) {
    p.re.lastIndex = 0;
    let m;
    while ((m = p.re.exec(s))) {
      if (out.some((x) => x.start <= m.index && x.end >= m.index + m[0].length)) continue; // 已被更长的规则覆盖
      out.push({ start: m.index, end: m.index + m[0].length, kind: p.kind, label: p.label });
    }
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

/**
 * 只取 $...$ / \(...\) / \[...\] 里的公式段。
 * 空框闸门只扫公式段，不碰正文里的填空横线 `_{}` / `____`——
 * 那是题目本身，不是老师没填完的公式。
 */
export function mathSegments(text = '') {
  const out = [];
  const re = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+)\$/g;
  let m;
  while ((m = re.exec(String(text ?? '')))) {
    out.push({ start: m.index, end: m.index + m[0].length, tex: m[1] ?? m[2] ?? m[3] ?? m[4] ?? '' });
  }
  return out;
}

/** 采用前的空框闸门：只在公式段内查空框。返回诊断数组（含段内偏移换算）。 */
export function emptySlotsInMath(text = '') {
  const out = [];
  for (const seg of mathSegments(text)) {
    for (const slot of emptySlots(seg.tex)) {
      out.push({ ...slot, start: seg.start + slot.start, end: seg.start + slot.end });
    }
  }
  return out;
}

/** 采用前的空框闸门：公式段里有没填的框就不让过。 */
export function hasEmptySlot(text = '') {
  return emptySlotsInMath(text).length > 0;
}

/** 填空横线不算公式空框——单独测一下，防回归。 */
export function isFillBlankOnly(text = '') {
  const s = String(text ?? '').trim();
  if (!s) return false;
  return /^_{2,}$/.test(s) || /^_{1,}\([^()]*\)$/.test(s) || /^\\underline\s*\{[^}]*\}$/.test(s);
}
