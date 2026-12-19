// 把"纯文字数学"包成 $...$，并把常见敲法翻成 LaTeX（√ → \sqrt，lg → \lg，log_2 → \log_2）。
// 背景：模拟卷常不用 Word 公式，直接敲字符：2^{0.3}、log_{2}8、x^{2}>4、√(x+1)
// 原则：只包"能确定是数学"的片段——必须含 ^ _ √ ≤ ≥ ∩ ∪ ≠ = 之一，且整段不含中文。
import { latexToPlain } from '../compose/latex-plain.js';
import { autoSuperscript, autoDegree } from './normalize.js';

const WORD = /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/;   // 中文与全角标点
const STRONG = /[\\^_√≤≥∩∪≠=<>]/;

function isMathChar(ch) {
  if (ch === '\\') return true;
  if ('+-*/=<>^_{}().,|'.includes(ch)) return true;
  if (ch === ' ' || ch === '\t') return true;
  if ('√≤≥∩∪≠∈⊆⊂∅π°'.includes(ch)) return true;
  return /[A-Za-z0-9]/.test(ch);
}

/** 把"人敲的写法"翻成 LaTeX */
export function normalizeMath(src) {
  let s = String(src ?? '');
  // √(x+1) → \sqrt{x+1}；√x → \sqrt{x}
  s = s.replace(/√\s*\(([^()]*)\)/g, (m, inner) => `\\sqrt{${inner}}`);
  s = s.replace(/√\s*([A-Za-z0-9]+)/g, (m, x) => `\\sqrt{${x}}`);
  // 对数函数名
  s = s.replace(/\blog(?![a-z])/g, '\\log');
  s = s.replace(/\blg(?![a-z])/g, '\\lg');
  s = s.replace(/\bln(?![a-z])/g, '\\ln');
  s = s.replace(/\bsin(?![a-z])/g, '\\sin').replace(/\bcos(?![a-z])/g, '\\cos').replace(/\btan(?![a-z])/g, '\\tan');
  // ≤ ≥ 之类的符号 KaTeX 认，不用换
  return s;
}

/** 去掉结尾多余运算符（"A∩B=" 这种留着也行，但更干净） */
function balanced(s) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const stack = [];
  for (const ch of s) {
    if (pairs[ch]) stack.push(pairs[ch]);
    else if ('})]'.includes(ch)) { if (stack.pop() !== ch) return false; }
  }
  return stack.length === 0;
}

function trimEdges(core) {
  let s = core;
  // 开头不能是运算符（除了负号）
  s = s.replace(/^[=+\*/<>.]+/, '');
  // 结尾的 = < > + - * / 去掉（但保留 ">" 这种单独比较？不保留）
  s = s.replace(/[=<>+\-*/]$/, '');
  return s.trim();
}

/**
 * 把一段文字里"像数学的片段"包成 $...$。已经是 $...$ 的不动。
 */

/** 把 $...$ 里的 x2 / x3 修正成 x^{2} / x^{3}（OCR 和 Word 纯文本常见）。 */
export function fixMathPowers(text) {
  return String(text ?? '').replace(/\$([^$]+)\$/g, (m, inner) => {
    const fixed = inner.replace(/([A-Za-z])([2-9])(?![0-9A-Za-z])/g, (m2, a, n) => a + '^{' + n + '}');
    return '$' + fixed + '$';
  });
}
export function autoWrapMath(text) {
  // 智能指数揉进识别过程：x2 → x^{2}、sin2 → sin^{2}；度数 00 → ^{\circ}。老师不用再点按钮。
  let s = autoDegree(autoSuperscript(String(text ?? '')));
  if (!s) return s;
  if (s.includes('$')) return fixMathPowers(s);

  let out = '';
  let buf = '';

  const flush = () => {
    if (!buf) return;
    const core0 = trimEdges(buf);
    const lead = buf.slice(0, buf.length - buf.trimStart().length);
    const tail = buf.slice(buf.trimEnd().length);
    // 只要这段里「含」填空横线，整段都当正文留着，绝不包成 $...$。
    // 之前只判断「整段就是纯填空」，漏掉了英语卷最常见的形态——填空嵌在一整句英文里
    //（"— Excuse me. ______?"）。isMathChar 会把整句英文都吃进 buf，'_' 命中 STRONG 后
    // 整句被包成 $Excuse me. ______$，渲染时 KaTeX 失败 → 降级成 _(_()) 乱码。
    // 只认「连续 2 个以上下划线 / __(词) / 空下标」，x_{2}、log_{2}8 这类真下标不受影响。
    if (/_{2,}/.test(core0) || /_{1,}\([^()]*\)/.test(core0) || /_{\s*\\?\s*}/.test(core0)) {
      out += buf;
      buf = '';
      return;
    }
    // 括号/运算符/空白剥掉后仍要有"真数学内容"才包：避免把 cos α = ( ) 里的 "= ( )"
    // 这种纯空括号/纯运算符片段包成 $= ( )$（实测会出现）；也避免把 "()" 当公式。
    const meaningful = core0.replace(/[\s()\[\]{}=+\-*/<>.,|]/g, '');
    if (core0.length >= 2 && STRONG.test(core0) && !WORD.test(core0) && balanced(core0) && meaningful.length > 0) {
      out += `${lead}$${normalizeMath(core0)}$${tail}`;
    } else {
      out += buf;
    }
    buf = '';
  };

  for (const ch of s) {
    if (isMathChar(ch)) buf += ch;
    else { flush(); out += ch; }
  }
  flush();
  return out;
}

export { latexToPlain };
