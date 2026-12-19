// 导入归一化：把"人敲出来的乱格式"收拾成统一形状。
// 目标：不同学校、不同老师的卷子，进题库后长得一样、判断得准。
// 原则：只做"低风险、可解释"的改动。上标转换已在识别阶段自动完成（autoSuperscript），
// 本文件保留「给建议」版本供诊断/测试用；真正的 DB 写入始终由老师在校对页人工确认。

/**
 * 全角 → 半角：只换"数学用得上的"（数字、字母、运算符），
 * 中文标点（，。：；！？（））一律保留——否则题干会变得很丑。
 */
export function toHalfWidth(s) {
  return String(s ?? '')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))   // ０-９
    .replace(/[Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)) // Ａ-Ｚ ａ-ｚ
    .replace(/[－＋＝＜＞／％]/g, (ch) => ({ '－': '-', '＋': '+', '＝': '=', '＜': '<', '＞': '>', '／': '/', '％': '%' }[ch]))
    .replace(/\u3000/g, ' ')
    .replace(/[−–—]/g, '-');    // 各种减号/破折号统一成 -
}

/** 清掉零宽字符、软连字符、多余空白 */
export function cleanInvisible(s) {
  return String(s ?? '')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/** 选项统一成 "A. 内容" 的形式 */
export function normalizeOptions(options = []) {
  return options.map((o) => {
    const s = String(o ?? '').trim();
    const m = /^([A-H])\s*[.．、:：)）]\s*([\s\S]*)$/.exec(s);
    if (!m) return s;
    const body = m[2].trim();
    return body ? `${m[1]}. ${body}` : `${m[1]}. （空）`;
  });
}

/**
 * 智能指数：把 "x2"、"sin2 a"、"5100" 这类**纯文字**猜成上标。
 * 只生成"建议"，不直接改内容——误判代价高（a2 可能是变量名）。
 * @returns {Array<{from:string,to:string,why:string}>}
 */
export function superscriptSuggestions(text) {
  const s = String(text ?? '');
  const out = [];
  const push = (from, to, why) => {
    if (!out.some((x) => x.from === from)) out.push({ from, to, why });
  };

  // 函数名的指数：sin2 / cos2 / log2（后者常是底数，不动）
  for (const m of s.matchAll(/\b(sin|cos|tan)\s?([2-9])(?![\d.])/g)) {
    push(m[0], `\\${m[1]}^{${m[2]}}`, '三角函数的指数');
  }
  // 字母后面的数字指数：x2、b2、m3（后面不能接数字/小数点，避免把 x23 当 x^23 之外的误判）
  for (const m of s.matchAll(/([a-zA-Z])([2-9])(?![\d.])/g)) {
    const before = s[m.index - 1] ?? '';
    if (/[a-zA-Z]/.test(before)) continue;      // ab2 这种别乱猜
    push(m[0], `${m[1]}^{${m[2]}}`, '字母右上角的数字');
  }
  // 角度：361°、5100（少数卷子把上标 0 打成 00）
  for (const m of s.matchAll(/(\d{2,3})00(?![\d])/g)) {
    push(m[0], `${m[1]}^{0}`, '角度的上标 0 被敲成了 00');
  }
  return out.slice(0, 12);
}

/**
 * 智能指数（识别阶段自动应用，2026-11-20 用户拍板揉进识别过程）。
 * 与 superscriptSuggestions 同源，但只做低风险的两条：sin/cos/tan 的指数、字母右上角数字。
 * 角度那种「5100 被当成 51⁰」交给 autoDegree() 用紧邻语境判断，避免把"全校 5100 人"改坏。
 * 输出不带反斜杠：交给后面的 normalizeMath 补 \sin / \cos，避免 \\sin 双反斜杠。
 */
export function autoSuperscript(text) {
  let s = String(text ?? '');
  if (!s) return s;
  s = s.replace(/\b(sin|cos|tan)\s?([2-9])(?![\d.])/g, '$1^{$2}');
  s = s.replace(/([a-zA-Z])([2-9])(?![0-9A-Za-z.])/g, (m, a, n, off, full) => {
    if (/[a-zA-Z]/.test(full[off - 1] ?? '')) return m;   // ab2 可能是变量名，不动
    return `${a}^{${n}}`;
  });
  return s;
}

/**
 * 度数符号 OCR/手敲纠错：把 "∠A=5100" / "sin5100" 里的 00 还原成标准度数 ^{\circ}。
 * 只在**紧邻**角度语境才动：三角函数名、∠、角A= 后面。
 * 绝不做"整段有 ° 就全转"——那样"某校 5100 名学生…其中角度为 30°"会被改坏。
 * 输出用 ^{\circ} 而不是 ^{0}，因为项目渲染层把 ° 也归一化成 ^{\circ}（render/normalize.js）。
 */
export function autoDegree(text) {
  let s = String(text ?? '');
  if (!s) return s;
  s = s.replace(/\b(sin|cos|tan)\s?(\d{2,3})00(?![\d])/gi,
    (m, f, n) => `${f} ${n}^{\\circ}`);
  s = s.replace(/(∠\s*[A-Za-z]?\s*[=＝]?\s*|角\s*[A-Za-z]?\s*[=＝]?\s*)(\d{2,3})00(?![\d])/g,
    (m, pre, n) => `${pre}${n}^{\\circ}`);
  return s;
}

/**
 * 给一道题打"可信度分"（0~100）。
 * 分数低 = 容易出问题，校对时排前面。
 * 语文专属规则（2026-11-09 标准 G）：$ 污染重罚、阅读题没材料重罚、
 * 默写空数≠答案条数轻罚、作文无答案是设计使然（不罚）。
 */
export function confidenceOf({ stem = '', options = [], answer = '', type = '', no = '', subject = '', materialId = null }) {
  let score = 100;
  const s = String(stem);
  const zh = subject === 'chinese' || subject === 'english';

  if (!s.trim()) score -= 60;                              // 空题干
  if (s.length < 6) score -= 20;                            // 太短
  if ((options ?? []).length && [4, 5, 6].includes((options ?? []).length) === false) score -= 25;  // 选项个数怪
  if (type === 'choice' && !(options ?? []).length) score -= 30;                                    // 说选择题却没选项
  // 没答案：语文作文、英语写作都是设计上留空，不罚；其它情况罚
  if (!answer && !((zh && type === 'essay') || (subject === 'english' && type === 'writing'))) score -= 15;
  if ((s.match(/\[\[IMG:\d+\]\]/g) ?? []).length) score -= 10;                                      // 有图片占位（可能没挂上）
  if (/（\s*）|\(\s*\)/.test(s) && type === 'fill') score -= 5;                                     // 填空却没空
  if (/\^\{\}|_\{\}/.test(s)) score -= 10;                  // 空上下标
  if (!/[\u4e00-\u9fa5]/.test(s) && s.length > 20 && subject !== 'english') score -= 15;             // 一句中文都没有，可疑（英语题干本就无中文，不罚）
  if (!no) score -= 5;                                      // 没题号

  if (subject === 'chinese') {
    if (/\$/.test(s)) score -= 40;                                            // 数学化污染（R8 老数据）
    if (['modern', 'wenyan', 'poem'].includes(type) && !materialId) score -= 30;  // 阅读题没材料
    if (type === 'dictation') {
      const blanks = (s.match(/[（(]\s*\d+\s*[）)]/g) ?? []).length;
      const ansLines = String(answer ?? '').split('\n').filter((x) => x.trim()).length;
      if (blanks && ansLines && blanks !== ansLines) score -= 15;              // 默写空数≠答案条数
    }
  } else if (subject === 'english') {
    if (/\$/.test(s)) score -= 40;                                            // 数学化污染（英语也不该有 $ 包裹）
    // 共享篇章/对话/短文材料的题型，没挂上材料组要重罚（否则篇章被丢、小题变幽灵题）
    if (['reading', 'cloze', 'seven', 'dialogue', 'grammar'].includes(type) && !materialId) score -= 30;
  }

  return Math.max(0, Math.min(100, score));
}

/** 把一道题整体归一化（不改语义） */
export function normalizeQuestion(q) {
  const stem = cleanInvisible(toHalfWidth(q.stem ?? ''));
  const options = normalizeOptions(q.options ?? []).map((o) => cleanInvisible(toHalfWidth(o)));
  const answer = cleanInvisible(toHalfWidth(q.answer ?? ''));
  const solution = cleanInvisible(toHalfWidth(q.solution ?? ''));
  const out = { ...q, stem, options, answer, solution };
  out.confidence = confidenceOf(out);
  return out;
}
