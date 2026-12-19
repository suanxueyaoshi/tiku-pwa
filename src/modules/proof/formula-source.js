// 公式源码的纯函数：从一段混合文本里抽出 $...$ / $$...$$，供校对页单独编辑。
export function extractFormulas(text = '') {
  const src = String(text ?? '');
  const out = [];
  const re = /\$\$([\s\S]*?)\$\$|\$([^$\n]+?)\$/g;
  let m;
  while ((m = re.exec(src))) {
    const display = m[1] !== undefined;
    const body = display ? m[1] : m[2];
    out.push({
      index: out.length,
      display,
      source: body,
      raw: m[0],
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return out;
}

/** 把 formulas 里的 source 写回文本；按 start 倒序替换，避免位置偏移。 */
export function applyFormulaSources(text = '', formulas = []) {
  let out = String(text ?? '');
  const replacements = (Array.isArray(formulas) ? formulas : [])
    .filter((f) => f && Number.isFinite(Number(f.start)) && Number.isFinite(Number(f.end)))
    .sort((a, b) => Number(b.start) - Number(a.start));
  for (const f of replacements) {
    const wrapper = f.display ? '$$' : '$';
    out = out.slice(0, Number(f.start)) + wrapper + String(f.source ?? '') + wrapper + out.slice(Number(f.end));
  }
  return out;
}

/** 基础定界符校验：不判断数学对错，只挡明显会让 KaTeX 崩的输入。 */
export function validateFormula(source = '') {
  const s = String(source ?? '');
  const errors = [];
  const pair = (open, close, label) => {
    let depth = 0;
    for (const ch of s) {
      if (ch === open) depth += 1;
      if (ch === close) depth -= 1;
      if (depth < 0) { errors.push(`${label} 多了右括号`); return; }
    }
    if (depth !== 0) errors.push(`${label} 不配对`);
  };
  pair('{', '}', '花括号');
  pair('(', ')', '圆括号');
  pair('[', ']', '方括号');
  if (/\\(?:left|right)\b/.test(s)) {
    const left = (s.match(/\\left\b/g) || []).length;
    const right = (s.match(/\\right\b/g) || []).length;
    if (left !== right) errors.push('\\left / \\right 不配对');
  }
  return { ok: errors.length === 0, errors };
}
