// AI 认公式：文字层拿不出的公式，请视觉模型照着原页重新读一遍。
// ---------------------------------------------------------------------------
// 什么时候用：PDF 文字层能读、但公式结构坏掉（根号是矢量笔画、分式被拆散、
// 子集字体映射错乱）。这类情况本地规则已经尽力（见 pdf-math.js），剩下的只能看图。
//
// 三条硬约束（都是被「静默改错」逼出来的）：
//   ① **只换公式，不碰中文**：模型只返回 LaTeX 列表，中文一个字都不许它改；
//   ② **数量必须对上**：题里有 7 处公式、模型给 6 条，一律拒绝——
//      按顺序硬套会从第 3 处开始全错，而且错得看不出来；
//   ③ **不自动写库**：结果只进对照表，老师点「采用」才替换。
//
// 这里全是纯函数（好单测）；裁图、发请求在界面层。
import { mathSegments, isBlankFill, MATH_SEG_RE } from '../render/readback.js';

/** 参与替换的公式段：填空横线不算（`____`、`_{\ }` 本来就不是公式） */
export function formulaSlots(text) {
  return mathSegments(text).filter((s) => !isBlankFill(s.latex));
}

/** 带位置的真公式段：替换时按 [start,end) 换，不靠 indexOf 猜（同一公式可能出现多次） */
export function formulaSpans(text = '') {
  const src = String(text ?? '');
  const out = [];
  MATH_SEG_RE.lastIndex = 0;
  let m;
  while ((m = MATH_SEG_RE.exec(src))) {
    const latex = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').replace(/^\\displaystyle\s*/, '').trim();
    if (!latex || isBlankFill(latex)) continue;
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      raw: m[0],
      latex,
      open: /^(\\\[|\\\(|\$\$|\$)/.exec(m[0])?.[1] ?? '$',
      close: /(\\\]|\\\)|\$\$|\$)$/.exec(m[0])?.[1] ?? '$',
    });
  }
  return out;
}

export const FORMULA_PROMPT = [
  '你在帮老师校对一份数学试卷的公式排版。',
  '下面给你一页试卷的图片，以及老师现在录入的文字（公式部分可能已经损坏）。',
  '',
  '请只做一件事：把录入文字里**每一处数学公式**，照着图片重新写成标准 LaTeX。',
  '',
  '规则：',
  '1. 按公式在文字里出现的**顺序**返回，数量必须与文字里的公式个数完全一致；',
  '2. 只输出公式本身，不要 `$` 定界符，不要中文，不要序号；',
  '3. 分式用 \\frac{}{}，根号用 \\sqrt{}，上下标用 ^{} _{}，乘号用 \\times；',
  '   根号后面的系数写在根号**外面**：`2√3` 是 `2\\sqrt{3}`，不是 `\\sqrt{2}3`；',
  '   根号只罩住它横线真正压住的那一段，别把前面的数字吞进根号里；',
  '4. 图片里找不到对应内容的，把原文字里的公式原样返回，不要自己编；',
  '5. 只输出 JSON：{"formulas":["...","..."]}',
].join('\n');

/**
 * 组装多模态消息：一页图 + 现有文字（可带同类修正案例段）。
 * caseSection 默认空串——没攒够案例时 prompt 和以前一字不差，不假装用了案例。
 * @param {{pageImage?:string, text:string, caseSection?:string}} o
 */
export function buildFormulaMessages({ pageImage = '', text = '', caseSection = '' } = {}) {
  const body = `${FORMULA_PROMPT}${String(caseSection || '')}\n\n--- 老师现在录入的文字 ---\n${String(text ?? '').slice(0, 4000)}`;
  if (!pageImage) return [{ role: 'user', content: body }];
  return [{
    role: 'user',
    content: [
      { type: 'text', text: body },
      { type: 'image_url', image_url: { url: pageImage } },
    ],
  }];
}

/** 去掉模型爱加的包装：```latex 围栏、序号、$ 定界符、行首行尾空白 */
export function cleanLatex(raw = '') {
  const s = String(raw ?? '')
    .replace(/```[a-zA-Z]*/g, '')
    .replace(/^\s*(?:\d{1,2}[.)、]|[-*•])\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  // 定界符分两步剥：`/^\$+|\$+$/g` 这类交替正则在 g 下只会命中第一次，
  // 结果 `$\frac{1}{2}$` 变成 `\frac{1}{2}$`（后面那个 $ 留在公式里）
  return s
    .replace(/^\$+/, '').replace(/\$+$/, '')
    .replace(/^\\\[/, '').replace(/\\\]$/, '')
    .replace(/^\\\(/, '').replace(/\\\)$/, '')
    .trim();
}

/** JSON 里没转义的 LaTeX 反斜杠（`\frac`）会让 JSON.parse 直接报错，这里逐条还原 */
function unescapeJsonString(s = '') {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch !== '\\') { out += ch; continue; }
    const nx = s[i + 1] ?? '';
    // 合法 JSON 转义照常还原；`\f`/`\s`/`\c` 这些 LaTeX 命令保留反斜杠
    if (nx === '\\' || nx === '"' || nx === '/') { out += nx; i += 1; continue; }
    if (nx === 'n') { out += '\n'; i += 1; continue; }
    if (nx === 't') { out += '\t'; i += 1; continue; }
    out += '\\';
  }
  return out;
}

/**
 * 解析模型输出。容错三档：JSON → 每行一条 → 空。
 * 宁可解析失败（返回空）也不要瞎猜：猜错一个公式比识别失败贵得多。
 * @returns {string[]}
 */
export function parseFormulaReply(raw = '') {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fence ? fence[1].trim() : text;
  // 只在**整段就是 JSON** 时才当 JSON 解析：不能用「第一个 { 到最后一个 }」，
  // 因为 `["a+b","\sqrt{2}"]` 里的 `{2}` 也是花括号，会被切成 '{2}' 这种垃圾。
  const t = body.trim();
  let jsonText = '';
  if (/^[{[]/.test(t)) jsonText = t;
  else {
    const at = t.indexOf('{"formulas"');
    if (at >= 0) jsonText = t.slice(at, t.lastIndexOf('}') + 1);
  }
  if (jsonText) {
    try {
      const j = JSON.parse(jsonText);
      const arr = Array.isArray(j?.formulas) ? j.formulas : (Array.isArray(j) ? j : null);
      if (arr) return arr.map(cleanLatex).filter(Boolean);
    } catch {
      // 模型常把 LaTeX 原样塞进 JSON（`"\frac{1}{2}"`），`\f` 是合法转义、`\s` 不是，
      // JSON.parse 整个会炸。这时退回「逐条抓字符串」再自己还原反斜杠。
      const arr = [];
      for (const m of jsonText.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
        const v = m[1];
        if (/^formulas$/.test(v)) continue;
        arr.push(unescapeJsonString(v));
      }
      const out = arr.map(cleanLatex).filter((s) => s && s.length < 500);
      if (out.length) return out;
    }
  }
  // 没有 JSON 围栏时按行读（模型有时直接列表）
  return body.split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && (s.includes('\\') || /\^|_|\{/.test(s)))
    .map(cleanLatex)
    .filter(Boolean);
}

/**
 * 生成对照表：原公式 / AI 给的 / 有没有变。
 * @returns {{ok:boolean, reason?:string, rows:Array<{index:number, before:string, after:string, changed:boolean}>}}
 */
export function planFormulaFix(text = '', latexList = []) {
  const slots = formulaSlots(text);
  const list = (Array.isArray(latexList) ? latexList : []).map(cleanLatex).filter(Boolean);
  if (!slots.length) return { ok: false, reason: '这道题的题干里没有可识别的公式段', rows: [] };
  if (!list.length) return { ok: false, reason: 'AI 没有返回可用的公式（回复格式不对，或图片里没看清）', rows: [] };
  if (list.length !== slots.length) {
    return {
      ok: false,
      rows: [],
      reason: `数量对不上：题干里有 ${slots.length} 处公式，AI 给了 ${list.length} 条。`
        + '按顺序硬套会从中间开始全错，所以不做替换。可以只保留题干公式、再试一次。',
    };
  }
  const rows = slots.map((s, i) => {
    const after = cleanLatex(list[i]);
    return { index: i, before: s.latex, after, changed: after !== s.latex };
  });
  return { ok: true, rows, changed: rows.filter((r) => r.changed).length };
}

/**
 * 按顺序替换公式段（保留原来的定界符：`$x$` 换完还是 `$x$`）。
 * 只替换真公式；填空横线原地不动。
 * 数量不一致时**原样返回**并标 ok:false，绝不部分替换。
 * @returns {{ok:boolean, text:string, replaced:number, reason?:string}}
 */
export function replaceFormulas(text = '', latexList = []) {
  const src = String(text ?? '');
  const list = (Array.isArray(latexList) ? latexList : []).map(cleanLatex).filter(Boolean);
  const spans = formulaSpans(src);
  if (!spans.length || list.length !== spans.length) {
    return {
      ok: false,
      text: src,
      replaced: 0,
      reason: spans.length
        ? `数量对不上（题干 ${spans.length} 处 / AI ${list.length} 条），没有替换`
        : '没有可替换的公式',
    };
  }
  // 从后往前替换：前面的替换会让后面的位置整体偏移
  let out = src;
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    const sp = spans[i];
    out = out.slice(0, sp.start) + sp.open + list[i] + sp.close + out.slice(sp.end);
  }
  return { ok: true, text: out, replaced: spans.length };
}

/** 一句话结论，给 toast 用 */
export function formulaPlanLine(plan) {
  if (!plan?.ok) return plan?.reason ?? '没有可替换的公式';
  if (!plan.changed) return `${plan.rows.length} 处公式，AI 认为都对，没有改动`;
  return `${plan.rows.length} 处公式，${plan.changed} 处与现在不同`;
}
