// 渲染 render · 批 1
// 合同：contracts/08-render.md
// 铁律：无状态、不改内容、不联网、公式错时显示原文绝不白屏。

import { latexToPlain } from '../compose/latex-plain.js';
import { normalizeLatex } from './normalize.js';

export const id = 'render';
export const label = '渲染';
export const batch = 1;

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escape(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

/** KaTeX 在不在（不在也不报错，退回纯文本显示） */
function katex() {
  return (typeof window !== 'undefined' && window.katex) || null;
}

/**
 * 把 "$...$ 与 $$...$$" 变成 HTML。
 * - 有 KaTeX：正常渲染
 * - 没 KaTeX 或渲染失败：**保留原文**并标 data-math-error，绝不吞掉
 */
/**
 * 一段 LaTeX 是不是"填空横线"（不是真公式）：纯下划线 / 下标空 / __(词)
 * ——这些一旦交给 KaTeX 会渲染失败、降级成 _(_()_) 这种乱码，老师反馈"太难看"。
 */
function isBlankMath(v) {
  const s = String(v ?? '').trim();
  return (
    /^_{2,}$/.test(s) ||                  // ___  ____
    /^_{1,}\([^()]*\)$/.test(s) ||        // ___(word)  __(word)
    /^_{\s*\\?\s*}$/.test(s) ||           // _{}  _{\ }
    /^_{[^}]*}$/.test(s)                  // 任何 _{...} 下标（兜底）
  );
}

/** 一段"公式"里是否混有填空横线标记（___ / __(词) / _{\ } / \underline{}）。
 *  英语卷里最常见的是：整句英文被误包成 $Excuse me. ______$。 */
function hasBlankMark(v) {
  const s = String(v ?? '');
  return /_{2,}/.test(s)
    || /_{1,}\([^()]*\)/.test(s)
    || /_{\s*\\?\s*}/.test(s)
    || /\\underline\s*\{/.test(s);
}

/** 填空标记里的提示词：__(they) → they；___ → ''（语法填空给个底词提示） */
function blankHint(v) {
  const m = String(v ?? '').trim().match(/^_{1,}\(([^()]*)\)$/);
  return m ? m[1] : '';
}

/** 把一段（已 escape 的）文本/伪公式里的各种填空写法统一画成干净横线。 */
function blankifyText(html) {
  return String(html ?? '')
    // LaTeX 的 \underline{\hspace{2cm}} / \underline{\quad} 就是一条填空横线
    .replace(/\\underline\s*\{\s*(?:\\hspace\s*\{[^}]*\}|\\quad|\\qquad|)\s*\}/g, '<span class="fill-blank"></span>')
    // 带提示词：__(they) / ___(word)
    .replace(/_{2,}\([^()]*\)/g, (m) => {
      const hint = m.replace(/^_+\(/, '').replace(/\)$/, '');
      return `<span class="fill-blank">${hint ? `<span class="fb-hint">${hint}</span>` : ''}</span>`;
    })
    // 空下标 _{\ } / _{}（Word 公式导出的"下标一个空格"）
    .replace(/_{\s*\\?\s*}/g, '<span class="fill-blank"></span>')
    // 连续下划线：___ / ____ / ______（作文区一整行也合并成一条）
    .replace(/_{2,}/g, '<span class="fill-blank"></span>');
}

/** "伪公式"专用：整段按正文渲染，绝不交给 KaTeX（否则降级成 _(_()) 乱码）。
 *  用于兜住历史数据里已经被包成 $...$ 的英文句子。 */
function renderBlankish(v) {
  return blankifyText(escape(v)).replace(/\n/g, '<br>');
}

/** 裸 LaTeX 兜底：识别结果里常出现没包 $...$ 的命令（截图里 "D.4\beta \beta"）。
 *  只认白名单，未知命令原样留着——正文里的路径、英文缩写绝不能被当公式吞掉。 */
const BARE_SYMBOL_COMMANDS = new Set([
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa',
  'lambda', 'mu', 'nu', 'xi', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega',
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Phi', 'Psi', 'Omega',
  'le', 'ge', 'ne', 'eq', 'approx', 'equiv', 'sim', 'cong', 'propto', 'in', 'notin', 'ni',
  'subset', 'supset', 'subseteq', 'supseteq', 'mid', 'parallel', 'perp',
  'times', 'div', 'pm', 'mp', 'cdot', 'ast', 'sum', 'prod', 'int', 'iint', 'oint',
  'partial', 'nabla', 'infty', 'angle', 'therefore', 'because', 'ldots', 'cdots', 'vdots', 'ddots',
  'to', 'rightarrow', 'leftarrow', 'leftrightarrow', 'Rightarrow', 'Leftarrow', 'Leftrightarrow',
]);
// 结构命令自己没意义，必须带完整参数才交给渲染；防止 \frac 单独露出来变裸字。
const BARE_STRUCT_COMMANDS = new Set([
  'frac', 'dfrac', 'tfrac', 'sqrt', 'overline', 'underline', 'text',
  'mathrm', 'mathbf', 'mathbb', 'mathcal', 'boxed', 'binom',
]);

function renderTextWithBareMath(v) {
  const src = String(v ?? '');
  const pieces = [];
  const re = /\\([A-Za-z]+)((?:\{[^{}]*\})*)/g;
  let m;
  let i = 0;
  while ((m = re.exec(src))) {
    const cmd = m[1];
    const args = m[2] || '';
    const allowed = BARE_SYMBOL_COMMANDS.has(cmd) || (BARE_STRUCT_COMMANDS.has(cmd) && args);
    if (!allowed) continue;                       // 白名单外：连反斜杠一起原样留给正文
    if (m.index > i) pieces.push({ math: false, value: src.slice(i, m.index) });
    pieces.push({ math: true, value: m[0] });
    i = m.index + m[0].length;
  }
  if (!pieces.length) return renderBlankish(src);
  if (i < src.length) pieces.push({ math: false, value: src.slice(i) });
  // 走一遍 mathStr 的统一渲染口径（KaTeX / 字体兜底 / 填空保护都不重复写）
  return pieces.map((p) => (p.math ? mathStr(`$${p.value}$`) : renderBlankish(p.value))).join('');
}

/**
 * 中文说明被误包进 $...$ 的兜底。
 * GLM-OCR/通用模型有时把整句中文塞进公式定界符（评测结果里 110/288 份命中），
 * KaTeX 渲染失败后只能走 latexToPlain，界面露出难读的源码。
 * 只在「确定是纯中文说明」时把定界符还原成正文：
 *   · 中文字符 ≥ 3（太短可能是变量名的中文注记）
 *   · 没有反斜杠命令（\text{（平方）} 这类真公式靠它保住）
 *   · 没有数学符号/上下标（x^2、a+b、M=\{1,2\} 靠它保住）
 * 拿不准一律保留原样，交给既有渲染/兜底处理——误伤真公式比漏修更糟。
 */
export function unwrapChineseProseMath(src) {
  return String(src ?? '').replace(/\$\$([\s\S]*?)\$\$|\$([^$\n]+?)\$/g, (whole, disp, inline) => {
    const v = String(disp ?? inline ?? '');
    const t = v.trim();
    if (!t) return whole;
    const han = (t.match(/[\u4e00-\u9fa5]/g) ?? []).length;
    if (han < 3) return whole;
    if (/\\/.test(t)) return whole;
    if (/[=<>+\-*/^_%×÷≤≥≠∈⊆⊂⊇⊃∪∩≈∝±]/.test(t)) return whole;
    return v;
  });
}

export function mathStr(s) {
  // 机器占位符只该存在于导入中间态，绝不能露出到界面上。
  // 校对页解析里见过「根据双曲线[[IMG:3]]渐近线」——solution 没走占位符替换时就会漏出来。
  const cleaned = String(s ?? '').replace(/\[\[(?:IMG|TBL|PAGE):\d+\]\]/g, '');
  const src = unwrapChineseProseMath(cleaned);
  if (!src) return '';

  // 切开公式。支持四种定界符（老卷子、别的模型输出都会混用）：
  //   $$...$$   $...$     \[...\]     \(...\)
  const parts = [];
  let i = 0;
  const re = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  let m;
  while ((m = re.exec(src))) {
    if (m.index > i) parts.push({ type: 'text', value: src.slice(i, m.index) });
    const value = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    const display = Boolean(m[1] ?? m[3]);      // \[...\] 与 $$...$$ 是行间公式
    parts.push({ type: 'math', value: value.replace(/^\\displaystyle\s*/, ''), display });
    i = m.index + m[0].length;
  }
  if (i < src.length) parts.push({ type: 'text', value: src.slice(i) });

  return parts.map((p) => {
    if (p.type === 'text') return renderTextWithBareMath(p.value);
    // 填空横线：整段纯填空画一条；混在英文句子里的（历史数据被误包成 $...$）按正文还原。
    // 绝不交给 KaTeX —— 连续下划线 / 空下标会渲染失败，降级成 _(_())_(_()) 乱码。
    if (isBlankMath(p.value)) {
      const hint = blankHint(p.value);
      return `<span class="fill-blank">${hint ? `<span class="fb-hint">${escape(hint)}</span>` : ''}</span>`;
    }
    if (hasBlankMark(p.value)) return renderBlankish(p.value);
    const K = katex();
    const normalized = normalizeLatex(p.value) || p.value;
    const candidates = normalized === p.value ? [normalized] : [normalized, p.value];
    if (K) {
      // ⚠ 用 MathML 输出，不依赖 KaTeX 自带字体。
      //   之前用默认 html 输出，但 fonts/ 目录没随 CSS 一起放进来，
      //   浏览器拿不到字形 → 括号、分数线、希腊字母全是怪符号（老师叫它"乱码"）。
      // 字体已经随包放进 src/vendor/fonts：html 输出最好看；万一字体加载失败再用 MathML 兜底
      for (const tex of candidates) {
        for (const output of ['html', 'mathml']) {
          try {
            return K.renderToString(tex, { displayMode: p.display, throwOnError: true, output, strict: false });
          } catch { /* 换一种输出/原文再试 */ }
        }
      }
      // 两种都失败：把 LaTeX 变成能读的文字（x²、√(5)、α），而不是露出源码。
      // 但含填空横线的绝不能走 latexToPlain（它会把 ___ 翻成 _(_()) 乱码）。
      if (hasBlankMark(normalized)) return renderBlankish(normalized);
      return `<span class="math-plain" data-math-error="${escape(normalized)}">${escape(latexToPlain(normalized))}</span>`;
    }
    // 没有 KaTeX：同样变成能读的文字
    if (hasBlankMark(normalized)) return renderBlankish(normalized);
    return `<span class="math-plain">${escape(latexToPlain(normalized))}</span>`;
  }).join('');
}

/** 在已有 DOM 上就地渲染（浏览器） */
export function mathEl(el) {
  if (!el) return { ok: false, errors: [] };
  const errors = [];
  el.querySelectorAll('[data-math-error]').forEach((n) => errors.push(n.getAttribute('data-math-error')));
  return { ok: errors.length === 0, errors };
}

export function imageUrl(keyOrData) {
  if (!keyOrData) return '';
  if (/^(data:|https?:|blob:)/.test(keyOrData)) return keyOrData;
  return `/img/${keyOrData}`;
}

/** 讲义/试卷共用的块模型 → 导出用的中间模型（保证"所见即所得"） */
export function toDocxModel(blocks = []) {
  return blocks.map((b) => {
    switch (b.kind) {
      case 'text': return { type: 'paragraph', html: mathStr(b.md ?? '') };
      case 'formula': return { type: 'formula', html: mathStr(`$$${b.md ?? ''}$$`) };
      case 'image': return { type: 'image', src: imageUrl(b.src) };
      case 'question': return { type: 'question', refId: b.refId };
      case 'table': return { type: 'table', rows: b.rows ?? [] };
      default: return { type: 'unknown', kind: b.kind };
    }
  });
}

export function describe() {
  return { id, label, batch, implemented: true, katex: Boolean(katex()) };
}

/* ---------------- 语文材料卡（2026-11-09 标准 E） ---------------- */

/** 材料类型徽章文案（语文 + 英语共用；英语 subKind 由 english.js 产出） */
export const MATERIAL_TYPE_LABELS = {
  poem: '古诗', classical: '文言文', modern: '现代文', literary: '文学类文本',
  applied: '应用文', info: '材料', 'essay-material': '作文材料',
  reading: '阅读理解', cloze: '完形填空', seven: '七选五', grammar: '语法填空',
  dialogue: '补全对话', passage: '阅读材料', listening: '听力材料',
};

/**
 * 语文材料组卡片（标准 E 呈现规范）：
 * - 诗/文言/短材料默认展开；现代文/文学类长文默认折叠（显示标题+作者+首行）
 * - 文言文的【参考译文】独立折叠块（默认收起）
 * - 应用文按原表格渲染；导语做灰色小字
 * 纯函数：m 来自 data.get('material')，渲染失败不抛、降级成纯文本。
 */
export function materialCardHtml(m, { open } = {}) {
  if (!m || (!m.body && !(m.tables ?? []).length && !m.translation)) return '';
  const type = MATERIAL_TYPE_LABELS[m.subKind] ?? (m.kind === 'table' ? '应用文' : '阅读材料');
  const body = String(m.body ?? '');
  const long = body.length > 300 || open === false;
  const defaultOpen = open ?? !long;    // 短材料/诗/文言默认展开
  const head = [
    `<span class="mat-badge">${escape(type)}</span>`,
    m.title ? `<b>${escape(m.title)}</b>` : '',
    m.author ? `<span class="mat-author">${escape(m.author)}</span>` : '',
    m.source ? `<span class="mat-source">${escape(m.source)}</span>` : '',
  ].filter(Boolean).join(' ');

  const bodyHtml = body
    ? `<div class="mat-body${defaultOpen ? '' : ' mat-folded'}">${mathStr(body)}</div>`
    : '';
  const tables = (m.tables ?? []).map((tb) => tableHtml(tb.rows, {
    spans: tb.spans, cellImages: tb.cellImages, headerRows: tb.headerRows ?? 0,
  })).join('');
  const images = (m.images ?? []).map((src) => `<img class="q-img" src="${escape(src)}" alt="材料配图" loading="lazy">`).join('');
  const translation = m.translation
    ? `<details class="mat-trans"><summary>参考译文</summary><div class="mat-body">${mathStr(m.translation)}</div></details>`
    : '';
  const lead = m.lead ? `<div class="mat-lead">${mathStr(m.lead)}</div>` : '';

  if (defaultOpen) {
    return `<div class="mat-card" data-material-card>
      <div class="mat-head">${head}</div>
      ${lead}${bodyHtml}${tables}${images}${translation}
    </div>`;
  }
  return `<details class="mat-card" data-material-card>
    <summary class="mat-head">${head}<span class="mat-more">展开全文（约 ${body.length} 字）</span></summary>
    ${lead}${bodyHtml}${tables}${images}${translation}
  </details>`;
}

/**
 * 语文答案分条（标准 D2/D3）：多行答案逐条渲染 + 条号徽章；单字母答案渲染成大徽章。
 */
export function chineseAnswerHtml(answer, { subject } = {}) {
  const s = String(answer ?? '').trim();
  if (!s) return '';
  if (subject !== 'chinese') return mathStr(s);
  if (/^[A-H]$/.test(s)) return `<span class="ans-letter">${escape(s)}</span>`;
  const lines = s.split('\n').map((x) => x.trim()).filter(Boolean);
  if (lines.length <= 1) return mathStr(s);
  const idx = (i) => '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮'[i] ?? `${i + 1}.`;
  return `<div class="ans-lines">${lines.map((l, i) => `<div class="ans-line"><span class="ans-idx">${idx(i)}</span><span>${mathStr(l)}</span></div>`).join('')}</div>`;
}

/**
 * 语文解析（标准 D4/D5）：【例文】块折叠、【N题详解】小标题；数学解析照旧。
 */
export function chineseSolutionHtml(solution, { subject } = {}) {
  const s = String(solution ?? '').trim();
  if (!s || subject !== 'chinese') return s ? mathStr(s) : '';
  const parts = [];
  const sample = /^【例文】\s*\n?/.exec(s);
  let rest = s;
  if (sample) {
    rest = s.slice(sample[0].length);
    const cut = rest.search(/^【(审题|解析|详解|立意)/m);
    const sampleText = cut >= 0 ? rest.slice(0, cut).trim() : rest.trim();
    rest = cut >= 0 ? rest.slice(cut).trim() : '';
    if (sampleText) {
      parts.push(`<details class="mat-trans"><summary>例文（约 ${sampleText.length} 字）</summary><div class="mat-body">${mathStr(sampleText)}</div></details>`);
    }
  }
  if (rest) parts.push(`<div class="mat-body">${mathStr(rest)}</div>`);
  return parts.join('');
}

/**
 * 英语答案分条（P0-③）：语法填空/短文改错常是「多空多答案」，
 * 用换行或分号分隔时逐条显示 + 条号徽章；单选字母仍渲染成大徽章。
 */
export function englishAnswerHtml(answer) {
  const s = String(answer ?? '').trim();
  if (!s) return '';
  if (/^[A-H]$/.test(s)) return `<span class="ans-letter">${escape(s)}</span>`;
  const lines = s.split(/\n|；|;/).map((x) => x.trim()).filter(Boolean);
  if (lines.length <= 1) return mathStr(s);
  const idx = (i) => '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮'[i] ?? `${i + 1}.`;
  return `<div class="ans-lines">${lines.map((l, i) => `<div class="ans-line"><span class="ans-idx">${idx(i)}</span><span>${mathStr(l)}</span></div>`).join('')}</div>`;
}

/**
 * 英语解析：书面表达的【范文】默认折叠（很长，别占满校对页），
 * 【N题详解】转成小标题；其余照常渲染。
 */
export function englishSolutionHtml(solution) {
  const s = String(solution ?? '').trim();
  if (!s) return '';
  const sample = /^【(?:范文|参考范文|One possible version)】\s*\n?/i.exec(s);
  const parts = [];
  let rest = s;
  if (sample) {
    rest = s.slice(sample[0].length).trim();
    const cut = rest.search(/^【(?:解析|详解|审题|写作思路)/im);
    const sampleText = cut >= 0 ? rest.slice(0, cut).trim() : rest;
    rest = cut >= 0 ? rest.slice(cut).trim() : '';
    if (sampleText) {
      parts.push(`<details class="mat-trans"><summary>范文（约 ${sampleText.length} 字）</summary><div class="mat-body">${mathStr(sampleText)}</div></details>`);
    }
  }
  if (rest) {
    const titled = rest.replace(/^【(\d{1,3})\s*题详解】\s*/gm, '第 $1 题详解 · ');
    parts.push(`<div class="mat-body">${mathStr(titled)}</div>`);
  }
  return parts.join('');
}

/** 知识点表格（分布列之类）→ HTML 表格；公式/文字都过一遍 mathStr */
function safeTableImageSrc(value) {
  const src = String(value ?? '').trim();
  if (/^https?:\/\//i.test(src)) {
    try { const u = new URL(src); return u.protocol === 'https:' || u.protocol === 'http:' ? src : ''; } catch { return ''; }
  }
  if (/^blob:/i.test(src)) return src;
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(src)) return src;
  if (/^\/img\/[a-zA-Z0-9._/-]+$/.test(src) && !src.split('/').includes('..')) return src;
  return '';
}
function safeTableColor(value) {
  const color = String(value ?? '').trim();
  return /^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s+-]+\)|transparent|white|black|red|blue|green|yellow|gray|grey)$/i.test(color) ? color : '';
}

export function tableHtml(rows, { className = '', spans = [], cellImages = [], cellLatex = [], headerRows = 0, colWidths = [], cellStyles = [] } = {}) {
  if (!Array.isArray(rows) || !rows.length) return '';
  const safeClass = String(className ?? '').split(/\s+/).filter((x) => /^[a-zA-Z0-9_-]{1,40}$/.test(x)).join(' ');
  const cols = Math.max(...rows.map((r) => (Array.isArray(r) ? r.length : 0)), 0);
  const widths = Array.from({ length: cols }, (_, i) => {
    const value = Number(colWidths?.[i]);
    return Number.isFinite(value) && value > 0 ? Math.min(100, Math.max(1, value)) : 100 / Math.max(1, cols);
  });
  const colgroup = `<colgroup>${widths.map((w) => `<col style="width:${w}%">`).join('')}</colgroup>`;
  const renderRow = (r, ri) => `<tr>${(r ?? []).map((c, ci) => {
    const s = spans?.[ri]?.[ci] ?? {};
    if (s.skip) return '';
    const colspan = Number(s.colspan);
    const rowspan = Number(s.rowspan);
    const attrs = [
      Number.isSafeInteger(colspan) && colspan > 1 && colspan <= 100 ? ` colspan="${colspan}"` : '',
      Number.isSafeInteger(rowspan) && rowspan > 1 && rowspan <= 100 ? ` rowspan="${rowspan}"` : '',
    ].join('');
    const latex = String(cellLatex?.[ri]?.[ci] ?? '').trim();
    const content = latex ? mathStr(`$${latex}$`) : mathStr(String(c ?? ''));
    const imgs = latex ? '' : (cellImages?.[ri]?.[ci] ?? [])
      .map((src) => safeTableImageSrc(src)).filter(Boolean)
      .map((src) => `<div><img src="${escape(src)}" alt="表格图" loading="lazy" style="max-width:100%;max-height:140px;object-fit:contain"></div>`)
      .join('');
    const st = cellStyles?.[ri]?.[ci] ?? {};
    const color = safeTableColor(st.bg);
    const bg = color ? `background:${color};` : '';
    const align = st.align === 'left' || st.align === 'right' ? st.align : 'center';
    return `<td${attrs} style="border:1px solid var(--line);padding:5px 10px;text-align:${align};white-space:pre-wrap;${bg}">${content}${imgs}</td>`;
  }).join('')}</tr>`;
  const headCount = Math.max(0, Math.min(Number(headerRows) || 0, rows.length));
  const head = headCount ? `<thead style="display:table-header-group">${rows.slice(0, headCount).map((r, i) => renderRow(r, i)).join('')}</thead>` : '';
  const body = rows.slice(headCount).map((r, i) => renderRow(r, i + headCount)).join('');
  return `<table class="math-table ${safeClass}" style="border-collapse:collapse;margin:8px 0;${colWidths.length ? 'table-layout:fixed;width:100%' : ''}">${colgroup}${head}<tbody>${body}</tbody></table>`;
}
