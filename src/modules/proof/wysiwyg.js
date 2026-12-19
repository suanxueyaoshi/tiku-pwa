// 入库前改题用的「看得懂」编辑器：公式渲染成符号，不把 LaTeX 源码摆给老师。
// ---------------------------------------------------------------------------
// 铁律：这里只做显示与还原，绝不写库。
//   · 进入编辑：把 $...$ 之类换成不可编辑的公式块，里面是渲染后的样子；
//   · 采用时：按公式块原样把定界符写回去，老师打的中文一字不丢。
// ---------------------------------------------------------------------------
import { mathStr } from '../render/index.js';

const MATH_RE = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;

function escapeHtml(s = '') {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function nl2br(s = '') {
  return String(s ?? '').replace(/\r?\n/g, '<br>');
}

const SUBS = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', a: 'ₐ', e: 'ₑ' };
const SUPS = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', n: 'ⁿ' };

/** 给人看的写法：log_8a → log₈a，x^{2} → x²，不露下划线和花括号 */
export function humanize(s = '') {
  return String(s ?? '')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
    .replace(/\^\{?([0-9a-zA-Z])\}?/g, (m, x) => SUPS[x] ?? m)
    .replace(/_\{?([0-9a-zA-Z])\}?/g, (m, x) => SUBS[x] ?? m)
    .replace(/\\/g, '');
}

/** raw → 可编辑 HTML：公式是原子块，中文照常可改 */
export function toEditableHtml(raw = '') {
  const src = String(raw ?? '');
  const out = [];
  let i = 0;
  let m;
  MATH_RE.lastIndex = 0;
  while ((m = MATH_RE.exec(src))) {
    if (m.index > i) out.push(nl2br(escapeHtml(src.slice(i, m.index))));
    const tex = m[0];
    out.push(`<span class="math-atom" contenteditable="false" data-tex="${escapeHtml(tex)}">${mathStr(tex)}</span>`);
    i = m.index + tex.length;
  }
  if (i < src.length) out.push(nl2br(escapeHtml(src.slice(i))));
  return out.join('');
}

/**
 * 可编辑节点 → raw。不用正则切 HTML（KaTeX 内部有很多 span），直接走 DOM：
 * 公式块取原始定界符，换行取 <br>/块级标签，其余取文本。
 */
export function readEditable(node) {
  if (!node) return '';
  let out = '';
  const walk = (n) => {
    if (n.nodeType === 3) { out += n.nodeValue ?? ''; return; }   // 文本
    if (n.nodeType !== 1) return;
    if (n.classList?.contains('math-atom')) {
      out += n.getAttribute('data-tex') ?? '';
      return;
    }
    const tag = String(n.tagName || '').toLowerCase();
    if (tag === 'br') { out += '\n'; return; }
    const block = tag === 'div' || tag === 'p';
    if (block && out && !out.endsWith('\n')) out += '\n';
    for (const child of n.childNodes) walk(child);
  };
  for (const child of node.childNodes) walk(child);
  return out;
}
