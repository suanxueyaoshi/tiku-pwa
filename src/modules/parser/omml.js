// Word 公式（OMML）→ LaTeX
// 这块是从旧版 `ommlText` 搬过来并修整的：逻辑是旧的，包了一层自己的小 XML 解析器，
// 这样浏览器和 Node 都能跑（不依赖 DOMParser）。
// 只追求"能读、能排版"，不追求覆盖 OMML 全部语法；认不出的结构会退化成它的文字内容。

const LOCAL = (name) => String(name ?? '').split(':').pop();

function escapeText(s) {
  return String(s ?? '')
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/\^/g, '\\^{}')
    .replace(/~/g, '\\~{}');
}

/* ---------------- 很小的 XML → 树 ---------------- */

export function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[5] !== undefined) {
      const txt = m[5];
      if (txt.trim()) stack[stack.length - 1].text += txt;
      continue;
    }
    if (m[1] === '/') { if (stack.length > 1) stack.pop(); continue; }
    const attrs = {};
    for (const a of (m[3] || '').matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = a[2];
    const node = { name: m[2], attrs, children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!m[4]) stack.push(node);
  }
  return root;
}

const childByName = (node, name) => (node?.children ?? []).find((c) => LOCAL(c.name) === name);
const childrenByName = (node, name) => (node?.children ?? []).filter((c) => LOCAL(c.name) === name);

/* ---------------- OMML → LaTeX ---------------- */

function walk(node) {
  switch (LOCAL(node.name)) {
    case 't': return escapeText(node.text);
    case 'r': return node.children.map(walk).join('');
    case 'sSup': return `${wrap(walkNode(node, 'e'))}^{${walkNode(node, 'sup')}}`;
    case 'sSub': return `${wrap(walkNode(node, 'e'))}_{${walkNode(node, 'sub')}}`;
    case 'sSubSup':
      return `${wrap(walkNode(node, 'e'))}_{${walkNode(node, 'sub')}}^{${walkNode(node, 'sup')}}`;
    case 'sPre':
      return `{}_{${walkNode(node, 'sub')}}^{${walkNode(node, 'sup')}}${wrap(walkNode(node, 'e'))}`;
    case 'f':
      return `\\frac{${walkNode(node, 'num')}}{${walkNode(node, 'den')}}`;
    case 'rad': {
      const deg = childByName(node, 'deg');
      const e = walkNode(node, 'e');
      const d = deg ? walk(deg) : '';
      return d ? `\\sqrt[${d}]{${e}}` : `\\sqrt{${e}}`;
    }
    case 'd': {
      const beg = node.attrs['m:begChr'] ?? '(', end = node.attrs['m:endChr'] ?? ')';
      const items = childrenByName(node, 'e').map((e) => walk(e)).join('');
      return `\\left${beg === '{' ? '\\{' : beg} ${items} \\right${end === '}' ? '\\}' : end}`;
    }
    case 'nary': {
      const chr = node.attrs['m:chr'] ?? '∫';
      const op = chr === '∑' ? '\\sum' : chr === '∏' ? '\\prod' : chr === '∫' ? '\\int' : `\\mathop{${escapeText(chr)}}`;
      const sub = childByName(node, 'sub') ? `_{${walkNode(node, 'sub')}}` : '';
      const sup = childByName(node, 'sup') ? `^{${walkNode(node, 'sup')}}` : '';
      return `${op}${sub}${sup} ${walkNode(node, 'e')}`;
    }
    case 'm': {
      const rows = childrenByName(node, 'mr')
        .map((row) => childrenByName(row, 'e').map((c) => walk(c)).join(' & '))
        .filter((r) => !/^[\s&]*$/.test(r));
      if (!rows.length) return '';
      if (rows.length === 1) return rows[0];
      return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
    }
    case 'eqArr':
      return `\\begin{aligned}${childrenByName(node, 'e').map((e) => walk(e)).join(' \\\\ ')}\\end{aligned}`;
    case 'acc': {
      const chr = node.attrs['m:chr'] ?? '^';
      const map = { '^': '\\hat', '¯': '\\bar', '→': '\\vec', '~': '\\tilde', '˙': '\\dot' };
      return `${map[chr] ?? '\\hat'}{${walkNode(node, 'e')}}`;
    }
    case 'bar': return `\\overline{${walkNode(node, 'e')}}`;
    case 'limLow': return `\\underset{${walkNode(node, 'lim')}}{${walkNode(node, 'e')}}`;
    case 'limUpp': return `\\overset{${walkNode(node, 'lim')}}{${walkNode(node, 'e')}}`;
    case 'func':
      return `\\operatorname{${walkNode(node, 'fName')}}\\left(${walkNode(node, 'e')}\\right)`;
    case 'borderBox':
    case 'box':
      return `\\boxed{${walkNode(node, 'e')}}`;
    case 'groupChr': {
      const chr = node.attrs['m:chr'] ?? '⏟';
      const pos = node.attrs['m:pos'] ?? 'bot';
      const mark = chr === '⏞' || pos === 'top' ? '\\overbrace' : '\\underbrace';
      return `${mark}{${walkNode(node, 'e')}}`;
    }
    case 'phant':
      return `\\phantom{${walkNode(node, 'e')}}`;
    case 'e':
    case 'oMath':
    case 'oMathPara':
      return node.children.map(walk).join('') || escapeText(node.text);
    default:
      return node.text ? escapeText(node.text) : node.children.map(walk).join('');
  }
}

function walkNode(node, name) {
  const c = childByName(node, name);
  return c ? walk(c) : '';
}

/** 只有多字符或带上下标才加括号，避免 \frac 里出现 \left(…\right) 的噪音 */
function wrap(s) {
  return s.length > 1 && /[+\-=]/.test(s) ? `\\left(${s}\\right)` : s;
}

/** 输入 <m:oMath>…</m:oMath> 的原文，输出 LaTeX（不带定界符） */
export function ommlToLatex(xml) {
  const tree = parseXml(String(xml ?? ''));
  const math = findMath(tree);
  if (!math) return '';
  return walk(math).replace(/\s+/g, ' ').trim();
}

function findMath(node) {
  if (LOCAL(node.name) === 'oMath') return node;
  for (const c of node.children) {
    const hit = findMath(c);
    if (hit) return hit;
  }
  return null;
}
