// MTEF（MathType 公式的二进制格式）→ LaTeX
// 依据 MTEF v5 公开文档的记录结构实现：记录类型取 tag 的低 5 位。
// 认不出的记录一律跳过，绝不"猜"出错误公式：解析失败时上层会退回〔公式〕占位。

import { spaceOutGluedCommands } from '../render/normalize.js';

/* ---------------- 字节流（MTEF 的几种特殊编码） ---------------- */
class ByteStream {
  constructor(data) { this.d = data; this.p = 0; this.nib = null; }
  get remaining() { return this.d.length - this.p; }
  uint8() {
    if (this.nib !== null) { const low = this.nib; this.nib = null; const high = this.d[this.p++] ?? 0; return (high << 4) | low; }
    return this.d[this.p++] ?? 0;
  }
  int8() { const v = this.uint8(); return v >= 128 ? v - 256 : v; }
  uint16le() { const lo = this.uint8(); const hi = this.uint8(); return (hi << 8) | lo; }
  mtef16() { return this.uint16le(); }
  mtUint() { const f = this.uint8(); if (f < 0xff) return f; const lo = this.uint8(); const hi = this.uint8(); return (hi << 8) | lo; }
  bytes(n) { const out = this.d.subarray(this.p, this.p + n); this.p += n; return out; }
  nibble() {
    if (this.nib !== null) { const v = this.nib; this.nib = null; return v; }
    const b = this.d[this.p++] ?? 0; this.nib = b & 0x0f; return (b >> 4) & 0x0f;
  }
  alignByte() { this.nib = null; }
  unread() { if (this.p > 0) { this.p -= 1; this.nib = null; } }
}

const RT = {
  END: 0, LINE: 1, CHAR: 2, TMPL: 3, PILE: 4, MATRIX: 5, EMBELL: 6, RULER: 7,
  FONT_STYLE_DEF: 8, SIZE: 9, FULL: 10, SUB: 11, SUB2: 12, SYM: 13, SUBSYM: 14,
  COLOR: 15, COLOR_DEF: 16, FONT_DEF: 17, EQN_PREFS: 18, ENCODING_DEF: 19,
};

const OPT_NUDGE = 0x08;
const OPT_CHAR_EMBELL = 0x01;
const OPT_CHAR_ENC_8 = 0x04;
const OPT_CHAR_ENC_16 = 0x10;
const OPT_CHAR_NO_MT = 0x20;

const SELECTOR = {
  0: 'ANGLE', 1: 'PAREN', 2: 'BRACE', 3: 'BRACK', 4: 'BAR', 5: 'DBAR',
  6: 'FLOOR', 7: 'CEILING', 8: 'OBRACK', 9: 'INTERVAL', 10: 'ROOT',
  11: 'FRACT', 12: 'UBAR', 13: 'OBAR', 14: 'ARROW', 15: 'INTEG',
  16: 'SUM', 17: 'PROD', 18: 'COPROD', 19: 'UNION', 20: 'INTER',
  21: 'INTOP', 22: 'SUMOP', 23: 'LIM', 24: 'HBRACE', 25: 'HBRACK',
  26: 'LDIV', 27: 'SUB', 28: 'SUP', 29: 'SUBSUP', 30: 'DIRAC',
  31: 'VEC', 32: 'TILDE', 33: 'HAT', 34: 'ARC', 35: 'JSTATUS',
  36: 'STRIKE', 37: 'BOX',
};

/* ---------------- 记录解析 ---------------- */

function nudge(s) {
  const dx = s.int8(); const dy = s.int8();
  if (dx === -128 && dy === -128) { s.mtef16(); s.mtef16(); }
}

function readRuler(s) {
  let n = s.int8(); if (n < 0 || n > 20) return;
  for (let i = 0; i < n; i++) { s.int8(); s.mtef16(); }
}

function parseList(s, depth = 0) {
  const out = [];
  if (depth > 30) return out;
  while (s.remaining > 0) {
    const tag = s.uint8();
    const t = tag & 0x1f;
    if (t === RT.END) break;
    const rec = parseRecord(s, t, depth);
    if (rec) out.push(rec);
  }
  return out;
}

function parseRecord(s, t, depth) {
  switch (t) {
    case RT.LINE: {
      const opt = s.uint8();
      if (opt & OPT_NUDGE) nudge(s);
      if (opt & 0x04) s.mtef16();
      if (opt & 0x02) readRuler(s);
      const objs = (opt & 0x01) ? [] : parseList(s, depth + 1);
      return { t: 'line', objs };
    }
    case RT.CHAR: {
      const opt = s.uint8();
      if (opt & OPT_NUDGE) nudge(s);
      const tf = s.int8() + 128;
      let code = 0;
      if (!(opt & OPT_CHAR_NO_MT)) code = s.mtef16();
      if (opt & OPT_CHAR_ENC_8) s.uint8();
      else if (opt & OPT_CHAR_ENC_16) s.mtef16();
      let embell = null;
      if (opt & OPT_CHAR_EMBELL) embell = parseList(s, depth + 1);
      return { t: 'char', code, tf, embell };
    }
    case RT.TMPL: {
      const opt = s.uint8();
      if (opt & OPT_NUDGE) nudge(s);
      const sel = s.int8();
      let varCode = s.uint8();
      if (varCode & 0x80) varCode = (varCode & 0x7f) | (s.uint8() << 8);
      s.uint8(); // template specific options
      const objs = parseList(s, depth + 1);
      return { t: 'tmpl', sel: SELECTOR[sel] ?? `SEL${sel}`, varCode, objs };
    }
    case RT.PILE: {
      const opt = s.uint8();
      if (opt & OPT_NUDGE) nudge(s);
      s.int8(); s.int8();
      if (opt & 0x02) readRuler(s);
      return { t: 'pile', objs: parseList(s, depth + 1) };
    }
    case RT.MATRIX: {
      const opt = s.uint8();
      if (opt & OPT_NUDGE) nudge(s);
      s.int8(); s.int8(); s.int8();
      const rows = s.int8(); const cols = s.int8();
      s.bytes(Math.max(0, Math.ceil((rows + 1) / 4)));
      s.bytes(Math.max(0, Math.ceil((cols + 1) / 4)));
      return { t: 'matrix', rows: Math.max(0, rows), cols: Math.max(0, cols), objs: parseList(s, depth + 1) };
    }
    case RT.EMBELL: {
      s.uint8();
      const code = s.uint8();
      return { t: 'embell', code };
    }
    case RT.RULER: readRuler(s); return null;
    case RT.FONT_STYLE_DEF: s.mtUint(); s.int8(); return null;
    case RT.SIZE: {
      const sel = s.int8();
      if (sel === 101) s.mtef16();
      else if (sel === 100) { s.uint8(); s.mtef16(); }
      else s.uint8();
      return null;
    }
    case RT.FULL: case RT.SUB: case RT.SUB2: case RT.SYM: case RT.SUBSYM:
      return null;
    case RT.COLOR: s.mtUint(); return null;
    case RT.COLOR_DEF: {
      const opt = s.uint8();
      if (opt & 0x01) { s.mtef16(); s.mtef16(); s.mtef16(); s.mtef16(); }
      else { s.mtef16(); s.mtef16(); s.mtef16(); }
      if (opt & 0x04) readName(s);
      return null;
    }
    case RT.FONT_DEF: s.mtUint(); readName(s); return null;
    case RT.ENCODING_DEF: readName(s); return null;
    case RT.EQN_PREFS: skipPrefs(s); return null;
    default: {
      // 未来记录 / 未知记录：可能带 mt_uint 长度
      if (t >= 20) { const len = s.mtUint(); s.bytes(Math.min(len, s.remaining)); return null; }
      return null;
    }
  }
}

function readName(s) {
  let bytes = [];
  while (s.remaining > 0) { const b = s.uint8(); if (b === 0) break; bytes.push(b); }
  return String.fromCharCode(...bytes);
}

/** EQN_PREFS 是半字节打包的，直接扫到"正文开始"最稳 */
function skipPrefs(s) {
  s.uint8(); // options
  // 经验做法：跳过一段，然后找 LINE/FULL 作为正文起点
  const start = s.p;
  for (let i = start; i < Math.min(start + 160, s.d.length - 2); i++) {
    const t = s.d[i] & 0x1f;
    if (t === RT.FULL || t === RT.LINE) { s.p = i; s.nib = null; return; }
  }
  s.p = Math.min(start + 80, s.d.length);
}

/* ---------------- 组装成 LaTeX ---------------- */

const SYMBOL = {
  0x00d7: '\\times', 0x00b7: '\\cdot', 0x00b1: '\\pm',
  0x2264: '\\le', 0x2265: '\\ge', 0x2260: '\\ne', 0x00b0: '^{\\circ}',
  0x221a: '\\sqrt{}', 0x2032: "'", 0x2033: "''", 0x2192: '\\to',
  0x21d2: '\\Rightarrow', 0x21d4: '\\Leftrightarrow', 0x2208: '\\in',
  0x2209: '\\notin', 0x2229: '\\cap', 0x222a: '\\cup', 0x2286: '\\subseteq',
  0x2282: '\\subset', 0x2287: '\\supseteq', 0x2283: '\\supset',
  0x2205: '\\varnothing', 0x221e: '\\infty', 0x2211: '\\sum', 0x222b: '\\int',
  0x03b1: '\\alpha', 0x03b2: '\\beta', 0x03b3: '\\gamma', 0x03b4: '\\delta',
  0x03b8: '\\theta', 0x03bb: '\\lambda', 0x03bc: '\\mu', 0x03c0: '\\pi',
  0x03c1: '\\rho', 0x03c3: '\\sigma', 0x03c6: '\\varphi', 0x03c9: '\\omega',
  0x0394: '\\Delta', 0x03a3: '\\Sigma', 0x03a9: '\\Omega', 0x03a6: '\\Phi',
};

// 这些码位几乎不可能是数学内容，基本是解析偏移读到的垃圾字节 —— 直接丢掉，不要污染公式
function isGarbageCode(c) {
  if (c >= 0x100 && c <= 0x17f) return true;    // 拉丁扩展（ā ī …）
  if (c >= 0x2c00 && c <= 0x2fff) return true;
  if (c >= 0xe000 && c <= 0xf8ff) return true;  // 私用区
  return false;
}

function charToLatex(rec) {
  const c = rec.code;
  if (SYMBOL[c]) return SYMBOL[c];
  if (c === 0x2212) return '-';
  if (c < 0x20) return '';
  if (isGarbageCode(c)) return '';
  if (c < 0x80) {
    const ch = String.fromCharCode(c);
    return /[\\{}_^%$#&]/.test(ch) ? `\\${ch}` : ch;
  }
  const ch = String.fromCharCode(c);
  if (/[\u4e00-\u9fa5]/.test(ch)) return `\\text{${ch}}`;
  return ch;
}

function objsToLatex(objs, opt = {}) {
  let out = '';
  for (const o of objs) out += recToLatex(o, opt);
  return out;
}

function recToLatex(rec, opt = {}) {
  switch (rec.t) {
    case 'char': {
      let s = charToLatex(rec);
      if (rec.embell?.length) {
        for (const e of rec.embell) {
          if (e.t !== 'embell') continue;
          // 11 = 右箭头 → 向量（\vec），12 = 左箭头，13 = 双向箭头；16/17 = 上划线
          const map = {
            5: "'", 6: "''", 8: '\\tilde', 9: '\\hat', 10: '\\not',
            11: '\\vec', 12: '\\overleftarrow', 13: '\\overleftrightarrow',
            14: '\\bar', 16: '\\bar', 17: '\\overline', 29: '\\overline', 30: '\\tilde',
          };
          const mark = map[e.code];
          if (mark && mark.startsWith('\\')) s = `${mark}{${s}}`;
          else if (mark) s = `${s}${mark}`;
        }
      }
      return s;
    }
    case 'line': return objsToLatex(rec.objs);
    case 'pile':
    case 'matrix': {
      const rows = rec.objs
        .filter((o) => o.t === 'line')
        .map((o) => objsToLatex(o.objs))
        .filter((r) => !/^[\s\u200b\ufeff]*$/.test(r));
      if (!rows.length) return '';
      if (rows.length === 1) return rows[0];
      return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
    }
    case 'tmpl': return template(rec);
    default: return '';
  }
}

function template(rec) {
  const kids = (rec.objs ?? []).filter((o) => o.t === 'line');
  const raw = (i) => (kids[i] ? objsToLatex(kids[i].objs) : '');
  const arg = (i) => raw(i);
  // 非空的槽位：MTEF 的上下标/根号第一格往往是"空基座"，内容在后面
  const parts = kids.map((k) => objsToLatex(k.objs)).filter((s) => !/^[\s\u200b\ufeff]*$/.test(s));
  const last = () => parts[parts.length - 1] ?? '';

  switch (rec.sel) {
    // FRACT：分子分母各占一格，两格都可能合法为空，所以按原始槽位取
    case 'FRACT': return `\\frac{${raw(0)}}{${raw(1)}}`;
    // 根号：第一格是被开方数，第二格是次数（次数为空就不写）
    case 'ROOT': return parts[1] ? `\\sqrt[${parts[1]}]{${arg(0)}}` : `\\sqrt{${arg(0)}}`;
    case 'PAREN': return `\\left(${arg(0)}\\right)`;
    case 'BRACE': return `\\left\\{${arg(0)}\\right\\}`;
    case 'BRACK': return `\\left[${arg(0)}\\right]`;
    case 'BAR': return parts[0] ? `\\left|${parts[0]}\\right|` : '';
    case 'DBAR': return parts[0] ? `\\left\\|${parts[0]}\\right\\|` : '';
    case 'ANGLE': return parts[0] ? `\\left\\langle ${parts[0]}\\right\\rangle` : '';
    case 'FLOOR': return `\\left\\lfloor ${arg(0)}\\right\\rfloor`;
    case 'CEILING': return `\\left\\lceil ${arg(0)}\\right\\rceil`;
    // 上下标：第一格常常是"空基座"，真正内容在第二格 → 取最后一个非空格
    case 'SUB': return parts.length ? `{}_{${last()}}` : '';
    case 'SUP': return parts.length ? `{}^{${last()}}` : '';
    case 'SUBSUP': return parts.length ? `{}_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}` : '';
    case 'INTEG': return `\\int_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}${parts[2] ?? ''}`;
    case 'SUM': return `\\sum_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}${parts[2] ?? ''}`;
    case 'PROD': return `\\prod_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}${parts[2] ?? ''}`;
    case 'COPROD': return `\\coprod_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}${parts[2] ?? ''}`;
    case 'UNION': return `\\bigcup_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}${parts[2] ?? ''}`;
    case 'INTER': return `\\bigcap_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}${parts[2] ?? ''}`;
    case 'INTOP': return `\\int_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}${parts[2] ?? ''}`;
    case 'SUMOP': return `\\sum_{${parts[0] ?? ''}}^{${parts[1] ?? ''}}${parts[2] ?? ''}`;
    case 'OBRACK': return parts.length ? `\\overbrace{${parts[0] ?? ''}}` : '';
    case 'OBAR': return parts.length ? `\\overline{${parts[0] ?? ''}}` : '';
    case 'LIM': return `\\lim_{${parts[0] ?? ''}}${parts[1] ?? ''}`;
    case 'VEC': return `\\vec{${arg(0)}}`;
    case 'TILDE': return `\\tilde{${arg(0)}}`;
    case 'HAT': return `\\hat{${arg(0)}}`;
    case 'ARROW': return parts.length ? `\\overset{${parts[1] ?? ''}}{${parts[0] ?? ''}}` : '';
    case 'HBRACE': return `\\overbrace{${arg(0)}}`;
    case 'HBRACK': return `\\underbrace{${arg(0)}}`;
    case 'LDIV': return parts.length ? `\\left.${parts[0] ?? ''}\\right/${parts[1] ?? ''}` : '';
    case 'DIRAC': return `\\langle ${parts[0] ?? ''} | ${parts[1] ?? ''}\\rangle`;
    case 'INTERVAL': {
      // MTEF 区间模板：正文在第一个 line，左右括号是后面的 char
      const chars = (rec.objs ?? []).filter((o) => o.t === 'char');
      const open = chars[0] ? charToLatex(chars[0]) : '[';
      const close = chars[1] ? charToLatex(chars[1]) : ']';
      return `\\left${open} ${arg(0)} \\right${close}`;
    }
    case 'BOX': return `\\boxed{${arg(0)}}`;
    default: return arg(0);
  }
}

/* ---------------- 对外接口 ---------------- */

const HEADER_LEN = 5;

/**
 * 把 "Equation Native" 流（含 28 字节 OLE 头）转成 LaTeX。
 * 返回 '' 表示解析不出（上层应保留占位，不要硬塞错误公式）。
 */
export function mtefToLatex(equationNative) {
  if (!equationNative || equationNative.length < 10) return '';
  const cbHdr = equationNative[0] | (equationNative[1] << 8);
  const body = equationNative.subarray(cbHdr > 4 && cbHdr < 64 ? cbHdr : 28);
  if (!body.length) return '';

  // 头部 5 字节：version / platform / product / productVersion / productSubVersion
  const s = new ByteStream(body);
  s.p = HEADER_LEN;

  const latex = parseBody(s);
  return cleanup(latex);
}

function parseBody(s) {
  // 正文前必然有一段"字体表 / 编码表 / 公式偏好(EQN_PREFS)"，长度不固定、还带半字节打包，
  // 与其逐条猜，不如直接找正文起点：FULL(0x0A) 紧跟 LINE(0x01) 的位置。
  const bodyStart = s.p;
  const primary = [];      // FULL + LINE：真正的正文起点
  const secondary = [];    // 只有 LINE：兜底
  for (let i = bodyStart; i < s.d.length - 2; i++) {
    if ((s.d[i] & 0x1f) === RT.FULL && (s.d[i + 1] & 0x1f) === RT.LINE) primary.push(i + 1);
  }
  for (let i = bodyStart; i < Math.min(bodyStart + 240, s.d.length - 2); i++) {
    if ((s.d[i] & 0x1f) === RT.LINE) secondary.push(i);
  }
  const candidates = primary.length ? primary : secondary;

  // 选"能一路解析到结尾"的那个起点：真正的正文会正好把剩下的字节读完
  let best = '';
  let bestClean = false;
  for (const start of candidates) {
    const trial = new ByteStream(s.d);
    trial.p = start;
    const latex = cleanup(objsToLatex(parseList(trial, 0)));
    if (!latex) continue;
    const clean = trial.remaining <= 2;
    if (clean && !bestClean) { best = latex; bestClean = true; continue; }
    if (clean === bestClean && latex.length > best.length) best = latex;
  }
  return best;
}

function cleanup(latex) {
  const out = String(latex)
    .replace(/\s+/g, ' ')
    .replace(/\\left\(\s*\\right\)/g, '')
    .replace(/\\left\|\\right\|/g, '')
    .replace(/\\left\.\\right\./g, '')
    .replace(/\\text\{\}/g, '')
    // 下标连写：S{}_{2} → S_{2}（更接近手写习惯）
    .replace(/([^\s{}^])\{\}_\{([^{}]*)\}/g, '$1_{$2}')
    .replace(/([^\s{}^])\{\}\^\{([^{}]*)\}/g, '$1^{$2}')
    // 关系符后面直接粘字母/数字时补空格：\capN → \cap N
    // 注意顺序：notin 必须在 in 前，且 in/le/ge/ne 后面不能再接小写字母（否则 \infty 会被劈成 \in fty）
    .replace(/\\(notin|subseteq|subset|supseteq|supset|varnothing|infty|times|cdot|cap|cup|pm|to(?![a-z])|in(?!fty)|le(?!ft|q)|ge(?!q)|ne(?!q))([A-Za-z0-9])/g, '\\$1 $2')
    // 只有一行/空行的矩阵没有意义：空行去掉，剩一行就拆掉矩阵外壳
    .replace(/\\begin\{matrix\}([\s\S]*?)\\end\{matrix\}/g, (whole, inner) => {
      const rows = inner.split(/\\\\/).map((r) => r.trim()).filter(Boolean);
      if (!rows.length) return '';
      if (rows.length === 1) return rows[0];
      return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
    })
    .replace(/\s{2,}/g, ' ')
    .trim();
  // 命令后紧粘字母/数字（\Rightarrowb、\alphasin、\angleSCO）会被 LaTeX 当成
  // 一条不存在的命令，KaTeX 抛错后界面降级成 "Rightarrowb" / "sinalpha" 这类裸命令名。
  // 统一按已知命令切开；必须早于 fixFunctionNames，切出来的裸 sin 才能补回 \sin。
  return fixFunctionNames(spaceOutGluedCommands(out));
}

/** 仅供调试 */
export const __objsToLatex = objsToLatex;
/* ---------------- 函数名补反斜杠 ---------------- */

const FUNC_NAMES = [
  'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
  'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'gcd', 'deg', 'dim', 'ker',
];

/**
 * MTEF 里的 sin/cos/log 只是一串普通字符，转出来是 "sin\alpha"，
 * 渲染时会变成斜体（s·i·n）。这里补成 "\sin\alpha"。
 * \text{...} 里的中文不能动，所以按 \text 切段处理。
 */
export function fixFunctionNames(latex) {
  if (!latex) return latex;
  const segs = String(latex).split(/(\\text\{[^}]*\})/);
  return segs.map((seg, i) => {
    if (i % 2 === 1) return seg;   // \text{...} 原样保留
    let out = seg;
    for (const f of FUNC_NAMES) {
      // ① 前后都是边界：sin\alpha → \sin\alpha
      out = out.replace(new RegExp(`(?<![\\\\A-Za-z])${f}(?![A-Za-z])`, 'g'), `\\${f}`);
      // ② 紧跟小写字母（手写体 sinx）：sinx → \sin x
      //    KaTeX 里 \sinx 是未定义命令会报错，必须拆成 \sin + 空格
      out = out.replace(new RegExp(`(?<![\\\\A-Za-z])${f}(?=[a-z])`, 'g'), `\\${f} `);
    }
    return out;
  }).join('');
}