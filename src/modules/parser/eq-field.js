// Word EQ 域（`eq \f(\r(x),x-3)`）→ LaTeX。
// ---------------------------------------------------------------------------
// 为什么要有这个：有些 Word 卷子的公式不是 OLE、不是 OMML、不是图形，而是
// **老式 EQ 域**（Word 6.0 时代就有，WPS 至今还在导）。它的特点：
//   · 公式内容是 `<w:instrText>` 里的域代码，**不是** `<w:t>` 文字；
//   · 域常常**没有结果缓存**（缺 `fldChar separate` 之后那段），所以文字层是空白——
//     老师看到的就是「函数f (x)＝ 的定义域是」这种断句；
//   · 上标下标不在代码里，而在每个 run 的 `<w:vertAlign>` 上
//     （`\F(x2,3)` 里的 `2` 之所以是 x 的平方，全靠 run 上的 superscript）。
//
// 实测 2023 山东春考数学解析版：148 个 eq 域、723 段 instrText、76 个 w:sym，
// 全部能解析成 LaTeX —— **纯规则，不用 AI，不花钱**。
//
// EQ 语法（只实现真见过的，认不出的原样保留，绝不瞎猜）：
//   \f(a,b)        分式
//   \r(x) \r(n,x)  根号 / n 次根
//   \s\upN(x)      上标（N 是位移，忽略）
//   \s\doN(x)      下标
//   \o(a,b)        重叠
//   \b(x)          括号组
//   \a(...)        数组（按列分隔符）
//   \i(a,b) \su()  积分 / 求和
//   \d() \x() \l() 位移 / 边框 / 列表（内容照抄）

import { decodeSymbolChars } from './symbol-font.js';

/** 域代码里表示上下标的内部分隔符（由 fieldCodeFromXml 写入） */
export const SUP = '\u0001';
export const SUP_END = '\u0002';
export const SUB = '\u0003';
export const SUB_END = '\u0004';

const CHAR_MAP = {
  '\uFF0D': '-',   // － 全角减号
  '\uFF0B': '+',   // ＋
  '\uFF1D': '=',
  '\uFF1C': '<',
  '\uFF1E': '>',
  '\uFF08': '(',
  '\uFF09': ')',
  '\uFF0C': ',',
  '\u00D7': '\\times ',
  '\u00F7': '\\div ',
  '\u2260': '\\ne ',
  '\u2264': '\\le ',
  '\u2265': '\\ge ',
  '\u00B1': '\\pm ',
  '\u221A': '\\sqrt ',
  '\u03C0': '\\pi ',
  '\u03B1': '\\alpha ', '\u03B2': '\\beta ', '\u03B3': '\\gamma ', '\u03B4': '\\delta ',
  '\u03B8': '\\theta ', '\u03BB': '\\lambda ', '\u03BC': '\\mu ', '\u03C9': '\\omega ',
  '\u03C6': '\\varphi ', '\u03C1': '\\rho ', '\u03C3': '\\sigma ', '\u0394': '\\Delta ',
  '\u2208': '\\in ', '\u2209': '\\notin ', '\u2286': '\\subseteq ', '\u2282': '\\subset ',
  '\u222A': '\\cup ', '\u2229': '\\cap ', '\u2205': '\\varnothing ',
  '\u2234': '\\therefore ', '\u2235': '\\because ',
  '\u22A5': '\\perp ', '\u2225': '\\parallel ',
  '\u2192': '\\to ', '\u21D2': '\\Rightarrow ',
  '\u2211': '\\sum ', '\u222B': '\\int ',
  '\u00B0': '^{\\circ}',
};

function mapChar(ch) {
  if (CHAR_MAP[ch]) return CHAR_MAP[ch];
  // LaTeX 特殊字符转义
  if ('%$#&_{}'.includes(ch)) return '\\' + ch;
  return ch;
}

/** 从 i 开始读一对括号里的参数，按**顶层**逗号切分（嵌套括号里的逗号不算） */
function readArgs(s, i) {
  if (s[i] !== '(') return { items: [], next: i };
  let depth = 0;
  let cur = '';
  const items = [];
  let k = i;
  for (; k < s.length; k += 1) {
    const ch = s[k];
    if (ch === '(') {
      depth += 1;
      if (depth === 1) continue;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) break;
    } else if (ch === ',' && depth === 1) {
      items.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur || items.length) items.push(cur);
  return { items, next: k + 1 };
}

// EQ 的括号字符 → LaTeX 定界符
const DELIM = { '{': '\\{', '}': '\\}', '(': '(', ')': ')', '[': '[', ']': ']', '|': '|' };

/**
 * 跳过命令后面的「修饰串」，并收集有用的信息。
 * 真见过的写法：
 *   \b\lc\{ … \rc\}     指定左右括号
 *   \a\al\co1(…)        数组：左对齐、1 列
 *   \a\vs4\al\co1(…)    再加行距 4
 * 这些修饰紧跟在 \b / \a 后面，不跳过的话后面的 `(` 就找不到了。
 */
function readModifiers(s, i) {
  const mods = { lc: '', rc: '', cols: 0 };
  let k = i;
  while (s[k] === '\\') {
    let j = k + 1;
    let word = '';
    while (j < s.length && /[a-zA-Z]/.test(s[j])) { word += s[j]; j += 1; }
    const low = word.toLowerCase();
    if (low === 'lc' || low === 'rc') {
      // 括号本身可能写成 `\{`（转义）或 `(`，取真正那个字符
      let ch = s[j] ?? '';
      if (ch === '\\') { ch = s[j + 1] ?? ''; j += 1; }
      mods[low] = DELIM[ch] ?? '';
      k = j + 1;
      continue;
    }
    if (low.startsWith('co')) {
      // \co1 = 1 列；也见过连写成 \col 的（\a\al\col(...)），后面没有数字就当 1 列
      let num = '';
      while (j < s.length && /\d/.test(s[j])) { num += s[j]; j += 1; }
      mods.cols = Number(num) || 0;
      k = j;
      continue;
    }
    if (['al', 'ac', 'ar', 'vs', 'hs'].includes(low)) {
      while (j < s.length && /\d/.test(s[j])) j += 1;
      k = j;
      continue;
    }
    break;                                  // 不是修饰，交回主循环
  }
  return { mods, next: k };
}

/** 解析一段 EQ 代码 → LaTeX */
export function eqToLatex(code = '') {
  const src = String(code ?? '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === SUP || ch === SUB) {
      const endMark = ch === SUP ? SUP_END : SUB_END;
      const end = src.indexOf(endMark, i + 1);
      const body = end < 0 ? src.slice(i + 1) : src.slice(i + 1, end);
      const mark = ch === SUP ? '^' : '_';
      out += `${mark}{${eqToLatex(body)}}`;
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    if (ch !== '\\') { out += mapChar(ch); i += 1; continue; }

    // 读命令：字母（含 \s\up 这种二级指令）
    let j = i + 1;
    let cmd = '';
    while (j < src.length && /[a-zA-Z]/.test(src[j])) { cmd += src[j]; j += 1; }
    const low = cmd.toLowerCase();

    // \s\up8(x) / \s\do8(x)：先吃掉 \s 后面的 \upN / \doN
    if (low === 's' && src[j] === '\\') {
      let k = j + 1;
      let sub = '';
      while (k < src.length && /[a-zA-Z]/.test(src[k])) { sub += src[k]; k += 1; }
      // 位移量可以写成 `\up8` 也可以写成 `\up 8`（中间带空格），两种都要跳过
      while (k < src.length && /[ \t]/.test(src[k])) k += 1;
      while (k < src.length && /[-\d]/.test(src[k])) k += 1;
      while (k < src.length && /[ \t]/.test(src[k])) k += 1;
      const { items, next } = readArgs(src, k);
      const inner = eqToLatex(items.join(','));
      const subLow = sub.toLowerCase();
      if (subLow === 'up') out += `^{${inner}}`;
      else if (subLow === 'do') out += `_{${inner}}`;
      else out += inner;
      i = next;
      continue;
    }

    // 修饰串（\b\lc\{、\a\al\co1、\a\vs4\al\co1）要先跳过去，否则找不到后面的 `(`
    const { mods, next: afterMods } = readModifiers(src, j);
    const { items, next } = readArgs(src, afterMods);
    const arg = (n) => eqToLatex(items[n] ?? '');
    const joined = () => items.map((_, n) => arg(n)).join('');
    switch (low) {
      case 'f':
        out += `\\frac{${arg(0)}}{${arg(1)}}`;
        break;
      case 'r':
        // \r(x) 平方根；\r(n,x) n 次根
        out += items.length >= 2 ? `\\sqrt[${arg(0)}]{${arg(1)}}` : `\\sqrt{${arg(0)}}`;
        break;
      case 'o':
        // 重叠（少见）：退化成并列
        out += joined();
        break;
      case 'b': {
        // \b(x) 自动括号；\b\lc\{…\rc\} 指定括号。
        // 只给左边时右边按左边推断：`\b\lc\{(…)` 的右括号就是 `}`，不是 `)`。
        const CLOSE_OF = { '\\{': '\\}', '(': ')', '[': ']', '|': '|' };
        const body = items.length > 1 ? joined() : arg(0);
        const l = mods.lc || '(';
        const r = mods.rc || CLOSE_OF[l] || ')';
        out += body ? `\\left${l}${body}\\right${r}` : '';
        break;
      }
      case 'a': {
        // 数组/方程组。`\a(2,2)`、`\a(3,6)` 这种**两个小纯数字**是原卷的表格尺寸
        // （几行几列），不是内容，吐一个空 cases 会把题干弄脏。
        const bare = items.length === 2 && items.every((x) => /^\d{1,2}$/.test(String(x).trim()));
        const cells = items
          .map((_, n) => arg(n).replace(/[，,]+\s*$/, '').trim())
          .filter((x) => x);
        out += bare || !cells.length
          ? ''
          : `\\begin{cases}${cells.join(' \\\\ ')}\\end{cases}`;
        break;
      }
      case 'i':
      case 'su': {
        // \i\su(下限,上限,主体)：EQ 里是三段
        const body = arg(items.length - 1);
        const lo = items.length >= 3 ? arg(0) : '';
        const hi = items.length >= 3 ? arg(1) : (items.length === 2 ? arg(1) : '');
        const op = low === 'i' ? '\\int' : '\\sum';
        out += `${op}${lo ? `_{${lo}}` : ''}${hi ? `^{${hi}}` : ''} ${body}`;
        break;
      }
      case 'd':
      case 'x':
      case 'l':
      case 's':
      case 'co':
      case 'up':
      case 'do':
        out += items.length > 1 ? arg(items.length - 1) : arg(0);
        break;
      default:
        // 认不出的命令：把参数原样摊开，不带反斜杠（宁可少一层结构，不要吐出假命令）
        out += joined();
        break;
    }
    i = next;
  }
  // 域代码常写成 ` eq \f(...)`，去掉 `eq` 后前面还留一个空格，开头的要清掉。
  // 结尾的空格**不能**清：`\theta ` 后面那个空格是 LaTeX 命令的终止符，
  // 去掉就变成 `\theta`，紧接着别的字母会被读成未知命令（`\thetax`）。
  return out.replace(/^\s+/, '');
}

/** 域代码是否是我们认识的公式域（eq / EQ） */
export function isEqField(code = '') {
  return /^\s*eq\b/i.test(String(code ?? ''));
}

/**
 * 一段域 XML（begin 到 end 之间）→ 带上下标标记的域代码。
 * 上下标信息在 run 的 `<w:vertAlign>` 上，不在代码文本里，必须逐 run 取。
 */
export function fieldCodeFromXml(inner = '') {
  let code = '';
  for (const rm of String(inner ?? '').matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g)) {
    const body = rm[1];
    // separate 之后是域的「结果」，不是代码，跳过
    if (/<w:fldChar[^>]*w:fldCharType="separate"/.test(body)) break;
    const vert = /<w:vertAlign[^>]*w:val="(superscript|subscript)"/.exec(body)?.[1];
    // 第29题图的 `eq \f(,6)`：分子 π 是 Symbol 字体的 <w:sym w:char="F070"/>，
    // 不是 instrText。旧代码只读 instrText，分子被吞成空串，图上显示 ()/(6)。
    const sym = /<w:sym\b[^>]*w:char="([0-9A-Fa-f]+)"/.exec(body);
    if (sym) {
      const charCode = parseInt(sym[1], 16);
      const ch = Number.isFinite(charCode) ? decodeSymbolChars(String.fromCharCode(charCode)) : '';
      if (ch && !/[\uE000-\uF8FF]/.test(ch)) {
        if (vert === 'superscript') code += `${SUP}${ch}${SUP_END}`;
        else if (vert === 'subscript') code += `${SUB}${ch}${SUB_END}`;
        else code += ch;
      }
      continue;
    }
    const t = /<w:instrText[^>]*>([\s\S]*?)<\/w:instrText>/.exec(body);
    if (!t) continue;
    const txt = t[1]
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
    if (vert === 'superscript') code += `${SUP}${txt}${SUP_END}`;
    else if (vert === 'subscript') code += `${SUB}${txt}${SUB_END}`;
    else code += txt;
  }
  return code;
}

/**
 * 把段落 XML 里的 EQ 域替换成 `<w:t>$$…$$</w:t>`，交给后面的通用取文字逻辑。
 * 认不出的域（PAGE、REF、TOC 等）原样留着，不吞内容。
 */
export function replaceEqFields(xml = '', { onFormula = null } = {}) {
  const src = String(xml ?? '');
  return src.replace(
    /<w:fldChar[^>]*w:fldCharType="begin"[^>]*\/>([\s\S]*?)<w:fldChar[^>]*w:fldCharType="end"[^>]*\/>/g,
    (whole, inner) => {
      const code = fieldCodeFromXml(inner);
      if (!isEqField(code)) return whole;
      const code2 = code.replace(/^\s*eq\b/i, '');
      const body = eqToLatex(code2).trim();
      // `\a(2,2)` 这种只有行列数的空数组是原卷的表格占位，不是解析失败，输出空就好
      if (!body && /^\s*\\a\s*\(\s*\d{1,2}\s*,\s*\d{1,2}\s*\)\s*$/i.test(code2)) return '';
      // 其余解析为空（命令没覆盖到）：留个占位，让老师看见这里缺东西，
      // 也让质量报告能数出来——绝不静默吞掉。
      if (!body) return '<w:t>〔公式〕</w:t>';
      onFormula?.(body);
      const safe = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `<w:t>$${safe}$</w:t>`;
    },
  );
}
