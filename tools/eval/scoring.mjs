// 题目录入评测的打分口径（单一来源，runner 与自动诊断共用，避免两处规则分叉）。
// 2026-11-27 抽出：原逻辑在 run-ocr.mjs 里，自动诊断工具需要同一套归一化才能对得上。

export function canon(s) {
  let x = String(s ?? '');
  const pairs = [
    [/\\(?:dfrac|tfrac|frac)\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2'],
    [/\\sqrt\{([^{}]+)\}/g, '√$1'],
    [/\\(?:overrightarrow|overline|widehat|tilde|vec)\{([^{}]+)\}/g, '$1'],
    [/\\mathrm\{([^{}]+)\}/g, '$1'],
    [/\\text\{([^{}]+)\}/g, '$1'],
    [/\\alpha/g, 'α'], [/\\beta/g, 'β'], [/\\gamma/g, 'γ'], [/\\pi/g, 'π'],
    [/\\omega/g, 'ω'], [/\\varphi/g, 'φ'], [/\\theta/g, 'θ'], [/\\lambda/g, 'λ'],
    [/\\mu/g, 'μ'], [/\\sigma/g, 'σ'], [/\\Delta/g, 'Δ'], [/\\angle/g, '∠'], [/\\circ/g, '°'],
    [/\\subset/g, '⊂'], [/\\cup|\\bigcup/g, '∪'], [/\\infty/g, '∞'], [/\\in/g, '∈'], [/\\neq|\\ne/g, '≠'],
    // 注意边界：\le 不能吃掉 \left 的前两个字符（旧写法把 \left 变成 ≤ft，再被 N 剥成 ft，
    // 造成「OCR 把 \infty/\sqrt 识别成 ft」的假象）。同理 \ge 也不能误伤 \geq 之外的前缀。
    [/\\leq|\\le(?![a-z])/g, '≤'], [/\\geq|\\ge(?![a-z])/g, '≥'],
    [/\\perp/g, '⊥'], [/\\parallel/g, '∥'], [/\\mid/g, '|'],
    [/\\\^\{(\d+)\}/g, '$1'], [/\\\^(\d)/g, '$1'],
    [/\\bullet/g, '·'], [/\\cdot/g, '·'], [/\\times/g, '×'],
    [/\\log/g, 'log'], [/\\sin/g, 'sin'], [/\\cos/g, 'cos'], [/\\tan/g, 'tan'],
    [/\\left|\\right|\\quad|\\qquad|\\!|\\,/g, ''],
    [/\\([A-Za-z]+)/g, ''],
  ];
  for (const [re, to] of pairs) x = x.replace(re, to);
  return x;
}

export const N = (s) => canon(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// 虚词容错：真值 key 常写「倾斜角135」，识别文本却是「倾斜角为135」。
// 只从识别文本剥虚词再比对——不改真值、不放水。
export const FILLER_RE = /[为是的了得上个则且及与或]/g;
export function looseHas(text, key) {
  if (!key) return false;
  if (text.includes(key)) return true;
  return text.replace(FILLER_RE, '').includes(key);
}
