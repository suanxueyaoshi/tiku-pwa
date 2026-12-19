// LaTeX 规范化 / 校验：不依赖模型，专治 Word/MathType/OCR 转出来的小毛病。
// 原则：只做“几乎不改数学含义”的清洗；拿不准就保持原样，交给渲染兜底。

const SYMBOLS = {
  '×': '\\times', '÷': '\\div', '±': '\\pm', '∓': '\\mp',
  '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx',
  '∈': '\\in', '∉': '\\notin', '∩': '\\cap', '∪': '\\cup',
  '⊂': '\\subset', '⊆': '\\subseteq', '⊃': '\\supset', '⊇': '\\supseteq',
  '∅': '\\varnothing', '∞': '\\infty', '∑': '\\sum', '∏': '\\prod',
  '∫': '\\int', '√': '\\sqrt{}', '∠': '\\angle', '⊥': '\\perp',
  '∥': '\\parallel', '→': '\\to', '⇒': '\\Rightarrow', '⇔': '\\Leftrightarrow',
  'π': '\\pi', 'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta',
  'θ': '\\theta', 'λ': '\\lambda', 'μ': '\\mu', 'ρ': '\\rho', 'σ': '\\sigma',
  'φ': '\\varphi', 'ω': '\\omega', 'Δ': '\\Delta', 'Σ': '\\Sigma', 'Ω': '\\Omega',
  '−': '-', '–': '-', '—': '-', '⋯': '\\cdots', '…': '\\ldots', '°': '^{\\circ}',
  '（': '(', '）': ')', '，': ',', '：': ':', '；': ';',
  '＋': '+', '－': '-', '＝': '=', '＜': '<', '＞': '>', '　': ' ',
};

/**
 * 已知 LaTeX 命令（≥4 字母的符号/希腊/箭头/函数类）。
 * 只列长命令：短命令 le/ge/ne/in/to/left/right 会因回溯把 \left 切成 \le ft、
 * 把 \infty 切成 \in fty，一律不列；结构命令 begin/end/matrix/text 也不列。
 * 按长度降序，保证 subseteq 优先于 subset、triangle 优先于 angle。
 */
const GLUABLE_COMMAND_LIST = [
  'overleftrightarrow', 'Leftrightarrow', 'overleftarrow', 'operatorname',
  'displaystyle', 'boldsymbol', 'underbrace', 'overbrace', 'varnothing',
  'subseteq', 'supseteq', 'Rightarrow', 'Leftarrow', 'rightarrow', 'leftarrow',
  'partial', 'because', 'therefore', 'parallel', 'triangle', 'varphi', 'infty',
  'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'ldots', 'cdots',
  'boxed', 'overset', 'overline', 'widetilde', 'lfloor', 'rfloor', 'lceil',
  'rceil', 'bigcup', 'bigcap', 'coprod', 'langle', 'rangle', 'notin',
  'subset', 'supset', 'times', 'cdot', 'angle', 'perp', 'nabla', 'tilde',
  'alpha', 'beta', 'gamma', 'delta', 'theta', 'lambda', 'sigma', 'omega',
  'Delta', 'Sigma', 'Omega', 'Phi', 'Gamma', 'Theta', 'Lambda',
  'sqrt', 'frac', 'prod', 'mathrm', 'mathbf',
].sort((a, b) => b.length - a.length);

/**
 * 命令后紧粘字母/数字时补空格。
 * 背景：MathType(MTEF) 与 Word 符号转换常把「符号 + 后续字符」连写成
 *   \Rightarrowb=0、\angleSCO、\alphasin\beta、\langle0 …
 * LaTeX 会把整串当成一条不存在的命令，KaTeX 抛错后界面降级成
 * "Rightarrowb=0" / "sinalpha" 这类裸命令名（老师叫它乱码）。
 *
 * 实现刻意用「整条 \命令串 + 最长前缀」而不是 /(\\cmd1|cmd2)([A-Za-z0-9])/：
 * alternation 会回溯，把 \sin\alpha 劈成 \si n\alpha、把 \subseteq 劈成 \subset eq。
 * 这里先把整串连续字母取出来，再按长度降序找白名单前缀：
 *   · 完整串正好等于某条命令 → 原样返回，不再试更短前缀
 *   · 后面还粘着字母/数字 → 切开
 *   · 不在白名单（\begin / \left / \text）→ 原样
 */
export function spaceOutGluedCommands(latex) {
  return String(latex ?? '').replace(/\\[A-Za-z]+[A-Za-z0-9]*/g, (full) => {
    for (const cmd of GLUABLE_COMMAND_LIST) {
      if (!full.startsWith(`\\${cmd}`)) continue;
      const rest = full.slice(cmd.length + 1);
      if (!rest) return full;
      return `\\${cmd} ${rest}`;
    }
    return full;
  });
}

/**
 * 集合花括号兜底。
 * GitHub 同类坑：community/discussions/16993、github/markup#1662 —— OCR/中间层把
 * $M=\{1,2\}$ 的反斜杠吃掉后，KaTeX 把 {} 当分组符吞掉，界面只剩 M=1,2。
 * 用 \lbrace/\rbrace 而不是 \{/\}，避免再被中间层吃一次反斜杠。
 * 只认明确的集合语境：关系符后面的 {…}、{x | …} 描述法；
 * \frac{}{} 的参数和 x^{2} 的上下标都不会被命中。
 */
export function escapeSetBraces(input) {
  const s = String(input ?? '');
  return s
    .replace(/([=<∈∉⊆⊇⊂⊃∩∪])\s*\{([^{}]*)\}/g, (whole, op, inner) => {
      const body = inner.trim().replace(/^([A-Za-z])\s*\|\s*/, '$1 \\mid ');
      return `${op}\\lbrace ${body} \\rbrace`;
    })
    .replace(/(^|[\s(,=∈⊆])\{([A-Za-z])\s*(?:\||\\mid|:|：)\s*([^{}]*)\}/g,
      (whole, lead, v, rest) => `${lead}\\lbrace ${v} \\mid ${rest.trim()} \\rbrace`);
}

/** 只处理 \text{...} 以外的部分，别把中文说明改坏 */
function mapOutsideText(src, fn) {
  const s = String(src ?? '');
  const parts = s.split(/(\\text\{[^{}]*\})/);
  return parts.map((p, i) => (i % 2 === 0 ? fn(p) : p)).join('');
}

/** 把带大括号的“分段函数/不等式组”从 matrix 修成 cases，并补 & 列分隔 */
function fixCases(s) {
  return s.replace(/\\left\\\{\s*\\begin\{matrix\}([\s\S]*?)\\end\{matrix\}\s*\\right\\\}/g, (whole, inner) => {
    const rows = inner.split(/\\\\/).map((r) => r.trim()).filter(Boolean);
    if (!rows.length) return whole;
    const fixed = rows.map((row) => {
      if (row.includes('&')) return row;
      // 例：x^{2}x\le 0 → x^{2} & x\le 0；2x-1x>0 → 2x-1 & x>0
      const m = /^(.*?)([A-Za-z](?:\^\{[^{}]*\}|_\{[^{}]*\})?\s*(?:\\le|\\ge|\\ne|<=|>=|[<>=]).*)$/.exec(row);
      if (m && m[1].trim()) return `${m[1].trim()} & ${m[2].trim()}`;
      return row;
    });
    return `\\begin{cases}${fixed.join(' \\\\ ')}\\end{cases}`;
  });
}

export function stripExtraCallParens(input) {
  let s = String(input ?? '');
  // ((g(x))) / (f(x)) → g(x) / f(x)；只处理“函数调用外面多包一层括号”，不碰 (a+b)
  for (let i = 0; i < 3; i += 1) {
    const next = s.replace(/\(\(([A-Za-z]\w*\([^()]*\))\)\)/g, '$1').replace(/\(([A-Za-z]\w*\([^()]*\))\)/g, '$1');
    if (next === s) break;
    s = next;
  }
  return s;
}

export function normalizeLatex(input) {
  let s = String(input ?? '').trim();
  if (!s) return '';
  s = s.replace(/^\${1,2}|\${1,2}$/g, '').trim();
  s = s.replace(/\\displaystyle\s*/g, '');
  s = s.replace(/\\boldsymbol\s*\{/g, '\\mathbf{');
  s = s.replace(/\\bm\s*\{/g, '\\mathbf{');
  s = s.replace(/\\boldsymbol\s+([A-Za-z0-9])/g, '\\mathbf{$1}');
  s = s.replace(/\\\(/g, '(').replace(/\\\)/g, ')');
  s = stripExtraCallParens(s);
  s = mapOutsideText(s, (seg) => {
    let x = seg;
    for (const [from, to] of Object.entries(SYMBOLS)) x = x.split(from).join(to);
    return x;
  });

  // 补全常见的“单字符参数”
  s = s.replace(/\\frac\s*(\d)(\d)/g, '\\frac{$1}{$2}');
  s = s.replace(/\\sqrt\s*([0-9A-Za-z])(?![A-Za-z])/g, '\\sqrt{$1}');
  s = s.replace(/\\complement\s*([A-Za-z0-9])(?![A-Za-z0-9])/g, '\\complement_{$1}');
  s = s.replace(/\\complement_([A-Za-z0-9])(?![A-Za-z0-9])/g, '\\complement_{$1}');
  s = s.replace(/\\complement\s+([A-Za-z])/g, '\\complement_{$1}');
  // OCR/MTEF 常把 \subseteq / \supseteq 拆成 "\subset eq" / "\supset eq"，
  // 或写成 \subseteqq。两边都要对称修：只修 subset 会漏掉截图里的 "{0} ⊃ eq∅"。
  s = s.replace(/\\subset\s*eq\b/g, '\\subseteq');
  s = s.replace(/\\supset\s*eq\b/g, '\\supseteq');
  s = s.replace(/\\subseteqq\b/g, '\\subseteq');
  s = s.replace(/\\(le|ge|ne|times|div|cap|cup|in|notin|subseteq|subset|supseteq|supset|approx|pm|mp)\s*(?=[0-9])/g, '\\$1 ');

  s = fixCases(s);
  s = escapeSetBraces(s);
  // MTEF 的 ANGLE 围栏模板会把 "< 0, ... > 0" 误框成
  //   \left\langle 0,... \right\rangle 0
  // KaTeX 渲染出 ⟨⟩（老师原话「大于号、小于号不好看」），其实那是两个不等号。
  // 只在「框内以数字开头、右框后紧跟数字」时还原成 < >；
  // 真的向量夹角 \left\langle \vec{a},\vec{b}\right\rangle=90° 不命中，保持原样。
  s = s.replace(/\\left\\langle\s*(\d[\s\S]*?)\\right\\rangle\s*(\d)/g, '< $1 > $2');
  // 符号 → 命令的替换（⇒→\Rightarrow、∠→\angle）可能刚粘出 \Rightarrowb / \angleSCO，
  // 这里统一补空格，保证交给 KaTeX 的都是合法命令名。
  s = spaceOutGluedCommands(s);
  s = s.replace(/\s{2,}/g, ' ').trim();
  return s;
}

/** 括号 / \left\right / \begin\end 配平检查。返回人话错误，不抛异常。 */
export function validateLatex(input) {
  const s = String(input ?? '');
  const errors = [];
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '{') depth++;
    else if (s[i] === '}') { depth--; if (depth < 0) { errors.push('右花括号多了'); break; } }
  }
  if (depth > 0) errors.push(`左花括号少了 ${depth} 个`);
  // 只数「独立的」\left / \right 定界符，不能把 \rightarrow（= \right + arrow）、
  // \rightsquigarrow、\lefteqn 这类以它们开头的合法命令算进来。
  // 2026-11-14 实测：云端 GLM-OCR 输出的 \rightarrow 被旧正则判成「\left/\right 0/1」，
  // 把整页公式通过率从 100% 误拉到 0%，评测报告因此得出「云端不稳」的错误结论。
  const left = (s.match(/\\left(?![A-Za-z])/g) ?? []).length;
  const right = (s.match(/\\right(?![A-Za-z])/g) ?? []).length;
  if (left !== right) errors.push(`\\left 与 \\right 数量不一致（${left}/${right}）`);
  const begins = [...s.matchAll(/\\begin\{([^{}]+)\}/g)].map((m) => m[1]);
  const ends = [...s.matchAll(/\\end\{([^{}]+)\}/g)].map((m) => m[1]);
  for (const name of begins) if (!ends.includes(name)) errors.push(`\\begin{${name}} 没有对应的 \\end`);
  if (begins.length !== ends.length) errors.push('\\begin / \\end 数量不一致');
  return { ok: errors.length === 0, errors };
}

/** OCR 结果的可用性评估：只标“明显可能错”，不假装准确率 */
export function assessLatex(input) {
  const latex = normalizeLatex(input);
  const issues = [];
  if (!latex) issues.push('空公式');
  else {
    const v = validateLatex(latex);
    issues.push(...v.errors);
    if (latex.length > 400) issues.push('公式过长，可能把整段文字当成公式');
    // A4：专用模型最常见的错是「上标丢失」——把 x² 读成 \mathbf{x}2。
    // 实测 8765/8766 对 x²/a²+y²/b²=1 都输出这种结果，必须拦住，不能静默写进题库。
    if (/\\(?:mathbf|mathrm|mathit|mathsf|textit|bm)\{[^{}]{0,4}\}\s*\d/.test(latex)) {
      issues.push('可能丢了上标（字母紧跟数字）');
    }
    if (/[\u4e00-\u9fa5]/.test(latex)) issues.push('公式里混进了中文，可能把说明文字当公式了');
    if (/[\uFFFD\uE000-\uF8FF□]/.test(latex)) issues.push('含乱码或看不清的字');
    // 实测 2.png 会输出 \frac{\chi}{\sqrt{\sum_{}^{a}...}} 这种「空上下限求和」的无意义结构
    if (/\\(?:sum|prod|int|lim)_\{\}/.test(latex)) issues.push('求和/积分的上下限是空的，可能识别错了');
  }
  return { latex, ok: issues.length === 0, level: issues.length ? 'low' : 'ok', issues };
}

export function describe() {
  return { id: 'latex-normalize', implemented: true };
}
