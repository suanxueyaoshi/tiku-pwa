// LaTeX → Word 里能看的纯文本
// 为什么需要：Word 不认 LaTeX，直接塞进去老师会看到 $\frac{1}{2}$。
// 这里把常见写法换成 Unicode（½ 不行就用 1/2，√、≤、α 这些直接换字符）。
// 说明：这是"能看懂"级别，不是排版级别；要做到 Word 原生公式得转 OMML（后续可做）。

const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

const SYMBOLS = {
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡',
  infty: '∞', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cap: '∩', cup: '∪', emptyset: '∅', varnothing: '∅',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftrightarrow: '⇔',
  angle: '∠', perp: '⊥', parallel: '∥', triangle: '△', circ: '°',
  because: '∵', therefore: '∴', forall: '∀', exists: '∃',
  sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
  cdots: '…', ldots: '…', dots: '…',
  left: '', right: '', quad: ' ', qquad: '  ',
  sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc',
  log: 'log', ln: 'ln', lg: 'lg', lim: 'lim', max: 'max', min: 'min',
  arcsin: 'arcsin', arccos: 'arccos', arctan: 'arctan',
  vec: '', overline: '', bar: '', hat: '', tilde: '',
  mathrm: '', text: '', mathbb: '', operatorname: '',
};

const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', n: 'ⁿ', i: 'ⁱ', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', x: 'ˣ', y: 'ʸ' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', n: 'ₙ', i: 'ᵢ', a: 'ₐ', x: 'ₓ', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎' };

const toSup = (s) => (/^[\d0-9nixy+\-=()]+$/.test(s) ? [...s].map((c) => SUP[c] ?? c).join('') : `^(${s})`);
const toSub = (s) => (/^[\d0-9niax+\-=()]+$/.test(s) ? [...s].map((c) => SUB[c] ?? c).join('') : `_(${s})`);

/** 取一个 {...} 组（支持嵌套） */
function takeGroup(s, i) {
  if (s[i] !== '{') return { inner: s[i] ?? '', next: i + 1 };
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '{') depth++;
    else if (s[j] === '}') {
      depth--;
      if (depth === 0) return { inner: s.slice(i + 1, j), next: j + 1 };
    }
  }
  return { inner: s.slice(i + 1), next: s.length };
}

export function latexToPlain(input) {
  let s = String(input ?? '');
  // $...$ 与 $$...$$ 的分隔符直接去掉，但里面的内容继续转换
  s = s.replace(/\${1,2}/g, '');

  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
      const name = m ? m[1] : '';
      if (!name) { out += c; i++; continue; }
      let j = i + 1 + name.length;

      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const a = takeGroup(s, j);
        const b = takeGroup(s, a.next);
        const num = latexToPlain(a.inner);
        const den = latexToPlain(b.inner);
        const simple = /^[\w.]+$/.test(num) && /^[\w.]+$/.test(den);
        out += simple ? `${num}/${den}` : `(${num})/(${den})`;
        i = b.next;
        continue;
      }
      if (name === 'sqrt') {
        let next = j;
        let deg = '';
        if (s[next] === '[') {
          const close = s.indexOf(']', next);
          if (close > 0) { deg = latexToPlain(s.slice(next + 1, close)); next = close + 1; }
        }
        const g = takeGroup(s, next);
        out += deg ? `${deg}√(${latexToPlain(g.inner)})` : `√(${latexToPlain(g.inner)})`;
        i = g.next;
        continue;
      }
      if (name === 'text' || name === 'mathrm' || name === 'operatorname') {
        const g = takeGroup(s, j);
        out += latexToPlain(g.inner);
        i = g.next;
        continue;
      }
      if (name === 'begin' || name === 'end') {
        const g = takeGroup(s, j);
        i = g.next;
        continue;
      }
      if (name === '\\') { out += '\n'; i = j; continue; }

      const mapped = SYMBOLS[name] ?? GREEK[name];
      if (mapped !== undefined) { out += mapped; i = j; continue; }
      if ('{}%$#&_'.includes(name)) { out += name; i = j; continue; }
      // 不认识的命令：只留名字，别把反斜杠露出来
      out += name;
      i = j;
      continue;
    }

    if (c === '^' || c === '_') {
      let j = i + 1;
      let inner;
      if (s[j] === '{') {
        const g = takeGroup(s, j);
        inner = g.inner;
        j = g.next;
      } else {
        inner = s[j] ?? '';
        j += 1;
      }
      const txt = latexToPlain(inner);
      out += c === '^' ? toSup(txt) : toSub(txt);
      i = j;
      continue;
    }

    if (c === '{' || c === '}') { i++; continue; }
    if (c === '\\') { i++; continue; }
    out += c;
    i++;
  }

  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([，。、；：）】])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 一段文字里混着 $...$ 时：只换公式部分，其它原样 */
export function plainify(text) {
  const src = String(text ?? '');
  let result = '';
  let idx = 0;
  const re = /\$([^$]+)\$/g;
  let m;
  while ((m = re.exec(src))) {
    result += src.slice(idx, m.index);
    result += latexToPlain(m[1]);
    idx = m.index + m[0].length;
  }
  result += src.slice(idx);
  return result;
}
