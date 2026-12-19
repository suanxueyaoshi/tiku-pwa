import { xmlEsc } from '../esc.js';
// LaTeX → Word 原生公式（OMML）
// 为什么需要：之前公式在 Word 里是纯文本（x²、√(5)），老师没法编辑；
// 转成 OMML 后 Word 认得，双击就能改。
//
// 覆盖范围 = 我们自己解析器会产出的那部分 LaTeX：
//   \frac \sqrt \left(...\right) ^ _ \vec \hat \tilde \bar
//   \sum \prod \int \lim 希腊字母 运算符号 \text{中文} 函数名
// 不认识的命令：退回"当文字排"，绝不吐坏 XML。

const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

const SYM = {
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡',
  infty: '∞', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cap: '∩', cup: '∪', emptyset: '∅', varnothing: '∅',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftrightarrow: '⇔',
  angle: '∠', perp: '⊥', parallel: '∥', triangle: '△', circ: '°',
  because: '∵', therefore: '∴', forall: '∀', exists: '∃',
  partial: '∂', nabla: '∇', cdots: '…', ldots: '…', dots: '…',
  langle: '⟨', rangle: '⟩',
};

const FUNCS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
  'sinh', 'cosh', 'tanh', 'log', 'ln', 'lg', 'exp', 'max', 'min', 'sup', 'inf', 'det', 'gcd', 'deg', 'dim']);

const ACCENT = { vec: '\u20D7', hat: '\u0302', tilde: '\u0303', dot: '\u0307', ddot: '\u0308' };


/** 普通字符 → OMML 文字段 */
function run(text, { upright = false } = {}) {
  if (!text) return '';
  const pr = upright ? '<m:rPr><m:sty m:val="p"/></m:rPr>' : '';
  return `<m:r>${pr}<m:t xml:space="preserve">${xmlEsc(text)}</m:t></m:r>`;
}

function takeGroup(src, i) {
  // 从 i 开始取一个 {...}；没有花括号就取一个字符
  if (src[i] !== '{') return { inner: src[i] ?? '', next: i + 1 };
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') {
      depth--;
      if (depth === 0) return { inner: src.slice(i + 1, j), next: j + 1 };
    }
  }
  return { inner: src.slice(i + 1), next: src.length };
}

/**
 * 解析一段 LaTeX 序列，返回 { xml, next, atoms }
 * atoms 是"原子"数组，方便 ^ / _ 往前挂
 */
function parseSeq(src, pos = 0, stopAt = null) {
  const atoms = [];
  let i = pos;

  const push = (xml) => { if (xml) atoms.push(xml); };

  while (i < src.length) {
    const c = src[i];
    if (StopCheck(c, stopAt, src, i)) break;

    // 花括号分组
    if (c === '{') {
      const g = takeGroup(src, i);
      push(parseSeq(g.inner, 0).xml);
      i = g.next;
      continue;
    }
    if (c === '}') { i++; continue; }

    // 上下标：挂到前一个原子
    if (c === '^' || c === '_') {
      const g = takeGroup(src, i + 1);
      const sub = parseSeq(g.inner, 0).xml;
      const base = atoms.pop() ?? '';
      if (c === '^') push(`<m:sSup><m:e>${base}</m:e><m:sup>${sub}</m:sup></m:sSup>`);
      else push(`<m:sSub><m:e>${base}</m:e><m:sub>${sub}</m:sub></m:sSub>`);
      i = g.next;
      continue;
    }

    // 命令
    if (c === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
      const name = m ? m[1] : '';
      let j = i + 1 + name.length;

      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const a = takeGroup(src, j);
        const b = takeGroup(src, a.next);
        push(`<m:f><m:num>${parseSeq(a.inner, 0).xml}</m:num><m:den>${parseSeq(b.inner, 0).xml}</m:den></m:f>`);
        i = b.next;
        continue;
      }

      if (name === 'sqrt') {
        let k = j;
        let deg = '';
        if (src[k] === '[') {
          const close = src.indexOf(']', k);
          if (close > 0) { deg = src.slice(k + 1, close); k = close + 1; }
        }
        const g = takeGroup(src, k);
        const e = parseSeq(g.inner, 0).xml;
        push(deg
          ? `<m:rad><m:radPr><m:degHide m:val="0"/></m:radPr><m:deg>${parseSeq(deg, 0).xml}</m:deg><m:e>${e}</m:e></m:rad>`
          : `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${e}</m:e></m:rad>`);
        i = g.next;
        continue;
      }

      if (name === 'text' || name === 'mathrm' || name === 'operatorname' || name === 'mathbb') {
        const g = takeGroup(src, j);
        push(`<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">${xmlEsc(g.inner)}</m:t></m:r>`);
        i = g.next;
        continue;
      }

      // 定界符：\left( ... \right)
      if (name === 'left') {
        const open = src[j] === '\\' ? (/^\\([A-Za-z]+|.)/.exec(src.slice(j))?.[1] ?? '') : src[j];
        const afterOpen = src[j] === '\\' ? j + 1 + open.length : j + 1;
        const inner = parseSeq(src, afterOpen, 'right');
        const endPos = inner.next;
        // 跳过 \right 与其后的结束符
        let k = endPos;
        const rm = /^\\([A-Za-z]+|.)/.exec(src.slice(k));
        if (rm && rm[1] === 'right') {
          k += 1 + rm[1].length;
          const close = src[k] === '\\' ? (/^\\([A-Za-z]+|.)/.exec(src.slice(k))?.[1] ?? '') : src[k];
          k += src[k] === '\\' ? 1 + close.length : 1;
          push(delim(open, close, inner.xml));
          i = k;
          continue;
        }
        push(delim(open, '', inner.xml));
        i = endPos;
        continue;
      }

      if (name === 'right') { i = j; continue; }

      // 字母上的标
      if (ACCENT[name]) {
        const g = takeGroup(src, j);
        push(`<m:acc><m:accPr><m:chr m:val="${ACCENT[name]}"/></m:accPr><m:e>${parseSeq(g.inner, 0).xml}</m:e></m:acc>`);
        i = g.next;
        continue;
      }
      if (name === 'bar' || name === 'overline') {
        const g = takeGroup(src, j);
        push(`<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${parseSeq(g.inner, 0).xml}</m:e></m:bar>`);
        i = g.next;
        continue;
      }
      if (name === 'underline') {
        const g = takeGroup(src, j);
        push(`<m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e>${parseSeq(g.inner, 0).xml}</m:e></m:bar>`);
        i = g.next;
        continue;
      }

      // 求和 / 连乘 / 积分
      if (name === 'sum' || name === 'prod' || name === 'int' || name === 'iint') {
        const chr = name === 'sum' ? '∑' : name === 'prod' ? '∏' : '∫';
        let k = j;
        let sub = '';
        let sup = '';
        if (src[k] === '_') { const g = takeGroup(src, k + 1); sub = parseSeq(g.inner, 0).xml; k = g.next; }
        if (src[k] === '^') { const g = takeGroup(src, k + 1); sup = parseSeq(g.inner, 0).xml; k = g.next; }
        // 被求和的表达式：取下一个原子
        const rest = parseSeq(src, k);
        const first = (rest.xml.match(/<m:oMath>|./) ? rest.xml : '');
        push(`<m:nary><m:naryPr><m:chr m:val="${chr}"/><m:limLoc m:val="${name === 'int' ? 'subSup' : 'undOvr'}"/>${sub ? '' : '<m:subHide m:val="1"/>'}${sup ? '' : '<m:supHide m:val="1"/>'}</m:naryPr><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup><m:e>${first}</m:e></m:nary>`);
        i = rest.next;
        continue;
      }

      if (name === 'lim') {
        let k = j;
        let sub = '';
        if (src[k] === '_') { const g = takeGroup(src, k + 1); sub = parseSeq(g.inner, 0).xml; k = g.next; }
        push(`<m:func><m:fName><m:limLow><m:e><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>lim</m:t></m:r></m:e><m:lim>${sub}</m:lim></m:limLow></m:fName><m:e>${parseSeq(src, k).xml}</m:e></m:func>`);
        i = src.length;
        continue;
      }

      // 函数名：sin/cos/log…
      if (FUNCS.has(name)) { push(run(name, { upright: true })); i = j; continue; }

      // 希腊字母 / 符号
      if (GREEK[name]) { push(run(GREEK[name])); i = j; continue; }
      if (SYM[name] !== undefined) { push(run(SYM[name])); i = j; continue; }

      if ('{}%$#&_'.includes(name)) { push(run(name)); i = j; continue; }
      if (name === ',' || name === ';' || name === ' ') { push(run(' ')); i = j; continue; }

      // 不认识：当普通文字（去掉反斜杠），绝不吐坏 XML
      push(run(name));
      i = j;
      continue;
    }

    // 普通字符
    push(run(c));
    i++;
  }

  return { xml: atoms.join(''), next: i, atoms };
}

function StopCheck(c, stopAt, src, i) {
  if (!stopAt) return false;
  if (stopAt === 'right' && c === '\\') {
    const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
    return m && m[1] === 'right';
  }
  return false;
}

const DELIM_MAP = {
  '(': '(', ')': ')', '[': '[', ']': ']', '\\{': '{', '\\}': '}',
  '|': '|', '\\|': '‖', '.': '', '<': '⟨', '>': '⟩',
  '\\langle': '⟨', '\\rangle': '⟩', '\\lfloor': '⌊', '\\rfloor': '⌋',
  '\\lceil': '⌈', '\\rceil': '⌉',
};

function delim(open, close, inner) {
  const o = DELIM_MAP[open] ?? open ?? '';
  const c = DELIM_MAP[close] ?? close ?? '';
  const pr = [];
  if (o !== '(') pr.push(`<m:begChr m:val="${xmlEsc(o)}"/>`);
  if (c !== ')') pr.push(`<m:endChr m:val="${xmlEsc(c)}"/>`);
  return `<m:d>${pr.length ? `<m:dPr>${pr.join('')}</m:dPr>` : ''}<m:e>${inner}</m:e></m:d>`;
}

/** 一段 LaTeX（不含 $）→ <m:oMath> */
export function latexToOmml(latex) {
  const src = String(latex ?? '').trim();
  if (!src) return '';
  try {
    return `<m:oMath>${parseSeq(src, 0).xml}</m:oMath>`;
  } catch {
    return `<m:oMath>${run(src, { upright: true })}</m:oMath>`;
  }
}

/**
 * 混合文本 → 段落内容：$...$ 变原生公式，其余变文字 run。
 * 返回 { xml, hasMath }
 */
export function mixedRuns(text) {
  const src = String(text ?? '');
  let out = '';
  let hasMath = false;
  let idx = 0;
  const re = /\$([^$]+)\$/g;
  let m;
  while ((m = re.exec(src))) {
    if (m.index > idx) out += textRun(src.slice(idx, m.index));
    out += latexToOmml(m[1]);
    hasMath = true;
    idx = m.index + m[0].length;
  }
  if (idx < src.length) out += textRun(src.slice(idx));
  return { xml: out, hasMath };
}

function textRun(text) {
  if (!text) return '';
  return String(text).split('\n').map((line) => `<w:r><w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r>`).join('<w:br/>');
}
