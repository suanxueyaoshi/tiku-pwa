// Adobe Symbol 字体编码表（0x20–0xFF）→ Unicode。
//
// 为什么要这张表：WPS / MathType 把 docx 导成 PDF 时，∈ ⊆ ∅ ≤ ≥ 这类数学符号
// 不是当普通文字写的，而是写成 Symbol 字体里的一个码位。pdf.js 读出来是私用区
// U+F0xx（⊆ = U+F0CD、∈ = U+F0CE、∅ = U+F0C6），而 parser/pdf.js 的 clean()
// 以前一刀把「\uE000-\uF8FF 私用区」全删了 —— 符号直接消失，且**看不出来丢了**：
//
//   原题 a<0, b>0   →  文本层 a0, b0
//   A. N ⊆ Z        →  A. NZ
//   √2 ∈ Q          →  2Q
//
// 这比乱码更危险：乱码一眼能看出问题，丢符号是「看着通顺、意思反了」。
// 实测 2024 山东春考卷，一页就有 65 个这样的码位，全卷 1226 个。
//
// 表按 Adobe 官方 Symbol 编码（与 PDF 规范 Annex D 的 Symbol 字符集一致）。
// 只翻 0x20–0xFF，表里没有的码位原样返回，交给调用方按私用区清掉。

const SYMBOL = {
  0x20: ' ', 0x21: '!', 0x22: '∀', 0x23: '#', 0x24: '∃', 0x25: '%', 0x26: '&', 0x27: '∋',
  0x28: '(', 0x29: ')', 0x2a: '∗', 0x2b: '+', 0x2c: ',', 0x2d: '−', 0x2e: '.', 0x2f: '/',
  0x30: '0', 0x31: '1', 0x32: '2', 0x33: '3', 0x34: '4', 0x35: '5', 0x36: '6', 0x37: '7',
  0x38: '8', 0x39: '9', 0x3a: ':', 0x3b: ';', 0x3c: '<', 0x3d: '=', 0x3e: '>', 0x3f: '?',
  0x40: '≅', 0x41: 'Α', 0x42: 'Β', 0x43: 'Χ', 0x44: 'Δ', 0x45: 'Ε', 0x46: 'Φ', 0x47: 'Γ',
  0x48: 'Η', 0x49: 'Ι', 0x4a: 'ϑ', 0x4b: 'Κ', 0x4c: 'Λ', 0x4d: 'Μ', 0x4e: 'Ν', 0x4f: 'Ο',
  0x50: 'Π', 0x51: 'Θ', 0x52: 'Ρ', 0x53: 'Σ', 0x54: 'Τ', 0x55: 'Υ', 0x56: 'ς', 0x57: 'Ω',
  0x58: 'Ξ', 0x59: 'Ψ', 0x5a: 'Ζ', 0x5b: '[', 0x5c: '∴', 0x5d: ']', 0x5e: '⊥', 0x5f: '_',
  0x60: '‾', 0x61: 'α', 0x62: 'β', 0x63: 'χ', 0x64: 'δ', 0x65: 'ε', 0x66: 'φ', 0x67: 'γ',
  0x68: 'η', 0x69: 'ι', 0x6a: 'ϕ', 0x6b: 'κ', 0x6c: 'λ', 0x6d: 'μ', 0x6e: 'ν', 0x6f: 'ο',
  0x70: 'π', 0x71: 'θ', 0x72: 'ρ', 0x73: 'σ', 0x74: 'τ', 0x75: 'υ', 0x76: 'ϖ', 0x77: 'ω',
  0x78: 'ξ', 0x79: 'ψ', 0x7a: 'ζ', 0x7b: '{', 0x7c: '|', 0x7d: '}', 0x7e: '∼',
  0xa0: '€', 0xa1: 'ϒ', 0xa2: '′', 0xa3: '≤', 0xa4: '⁄', 0xa5: '∞', 0xa6: 'ƒ', 0xa7: '♣',
  0xa8: '♦', 0xa9: '♥', 0xaa: '♠', 0xab: '↔', 0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓',
  0xb0: '°', 0xb1: '±', 0xb2: '″', 0xb3: '≥', 0xb4: '×', 0xb5: '∝', 0xb6: '∂', 0xb7: '•',
  0xb8: '÷', 0xb9: '≠', 0xba: '≡', 0xbb: '≈', 0xbc: '…', 0xbd: '|', 0xbe: '‖', 0xbf: '↵',
  0xc0: 'ℵ', 0xc1: 'ℑ', 0xc2: 'ℜ', 0xc3: '℘', 0xc4: '⊗', 0xc5: '⊕', 0xc6: '∅', 0xc7: '∩',
  0xc8: '∪', 0xc9: '⊃', 0xca: '⊇', 0xcb: '⊄', 0xcc: '⊂', 0xcd: '⊆', 0xce: '∈', 0xcf: '∉',
  0xd0: '∠', 0xd1: '∇', 0xd2: '®', 0xd3: '©', 0xd4: '™', 0xd5: '∏', 0xd6: '√', 0xd7: '⋅',
  0xd8: '¬', 0xd9: '∧', 0xda: '∨', 0xdb: '⇔', 0xdc: '⇐', 0xdd: '⇑', 0xde: '⇒', 0xdf: '⇓',
  0xe0: '◊', 0xe1: '〈', 0xe5: '∑', 0xf1: '〉', 0xf2: '∫',
};

/** 私用区里 Symbol 码位所在区间（U+F020–U+F0FF） */
const LO = 0xf020;
const HI = 0xf0ff;

/** 这段文字里是否带 Symbol 私用区码位（给调用方判断要不要翻、要不要留痕） */
export function hasSymbolPua(s) {
  const src = String(s ?? '');
  for (const ch of src) {
    const cp = ch.codePointAt(0);
    if (cp >= LO && cp <= HI) return true;
  }
  return false;
}

/**
 * 把 Symbol 私用区码位翻回真字符。
 * 表里没有的码位**原样返回**（仍是私用区），由调用方决定是否当噪声删——
 * 这样「认不出的仍然清掉」的老行为不变，只是认得出的不再被误杀。
 */
export function decodeSymbolChars(s) {
  const src = String(s ?? '');
  if (!src || !hasSymbolPua(src)) return src;
  let out = '';
  for (const ch of src) {
    const cp = ch.codePointAt(0);
    if (cp >= LO && cp <= HI) out += SYMBOL[cp - 0xf000] ?? ch;
    else out += ch;
  }
  return out;
}

/** 表里有几个码位（测试用，防止以后有人手滑删表） */
export function symbolTableSize() {
  return Object.keys(SYMBOL).length;
}

/**
 * 补充平面数学字母 → ASCII（U+1D400 起的那批 𝐀 𝐁 𝐂 / 𝐚 𝐛 / 𝟏 𝟐）。
 *
 * Word / WPS 排数学时经常把变量写成「数学字母表」里的字符：`𝐀𝐁=𝟐√𝟐`。
 * pdf.js 原样读成补充平面码位，而 parser/pdf.js 的 clean() 有一条
 * `[\u{10000}-\u{10FFFF}]` 兜底删除，于是这些字母凭空消失：
 *
 *   原题  AB=2√2   →  文本层  =2√2（左边少了两个字母，看着还通顺）
 *
 * 这和 Symbol 私用区是同一类问题：删掉的是真内容，不是噪声。
 * 所以要在「删」之前把它们折回普通 ASCII。
 */
const ALNUM_STARTS = [
  // 拉丁大写 / 小写，每组连续 26 个
  [0x1d400, 65], [0x1d41a, 97],   // bold
  [0x1d434, 65], [0x1d44e, 97],   // italic
  [0x1d468, 65], [0x1d482, 97],   // bold italic
  [0x1d49c, 65], [0x1d4b6, 97],   // script
  [0x1d4d0, 65], [0x1d4ea, 97],   // bold script
  [0x1d504, 65], [0x1d51e, 97],   // fraktur
  [0x1d538, 65], [0x1d552, 97],   // double-struck
  [0x1d56c, 65], [0x1d586, 97],   // bold fraktur
  [0x1d5a0, 65], [0x1d5ba, 97],   // sans-serif
  [0x1d5d4, 65], [0x1d5ee, 97],   // sans-serif bold
  [0x1d608, 65], [0x1d622, 97],   // sans-serif italic
  [0x1d63c, 65], [0x1d656, 97],   // sans-serif bold italic
  [0x1d670, 65], [0x1d68a, 97],   // monospace
  // 数字 0-9，每组连续 10 个
  [0x1d7ce, 48], [0x1d7d8, 48], [0x1d7e2, 48], [0x1d7ec, 48], [0x1d7f6, 48],
];

// double-struck / script 里有几个字母落在「字母表外」（Unicode 为兼容旧编码单独放了）：
// ℂ ℍ ℕ ℙ ℚ ℝ ℤ ℬ ℰ ℱ ℋ ℐ ℒ ℳ ℛ ℭ ℘ ℎ ℓ ℯ
const ALNUM_SINGLE = {
  0x2102: 'C', 0x210b: 'H', 0x2115: 'N', 0x2119: 'P', 0x211a: 'Q', 0x211d: 'R',
  0x2124: 'Z', 0x212c: 'B', 0x2130: 'E', 0x2131: 'F', 0x2110: 'I', 0x2112: 'L',
  0x2133: 'M', 0x211b: 'R', 0x212d: 'C', 0x210e: 'h', 0x2113: 'l', 0x212f: 'e',
};

/** 这个码位是否是数学字母表里的字符 */
export function isMathAlnum(cp) {
  if (ALNUM_SINGLE[cp]) return true;
  for (const [start, base] of ALNUM_STARTS) {
    const len = base >= 97 || base === 65 ? 26 : 10;
    if (cp >= start && cp < start + len) return true;
  }
  return false;
}

/** 数学字母折回 ASCII；不在表里的字符原样保留 */
export function foldMathAlnum(s) {
  const src = String(s ?? '');
  if (!src) return src;
  let out = '';
  let touched = false;
  for (const ch of src) {
    const cp = ch.codePointAt(0);
    if (ALNUM_SINGLE[cp]) { out += ALNUM_SINGLE[cp]; touched = true; continue; }
    let mapped = '';
    for (const [start, base] of ALNUM_STARTS) {
      const len = base === 65 || base === 97 ? 26 : 10;
      if (cp >= start && cp < start + len) { mapped = String.fromCharCode(base + (cp - start)); break; }
    }
    if (mapped) { out += mapped; touched = true; } else out += ch;
  }
  return touched ? out : src;
}
