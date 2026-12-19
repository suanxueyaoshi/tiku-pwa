// 粘贴答案文本 → 拆成答案/解析，并清洗常见 Markdown/LaTeX
import { normalizeMixedMathText } from '../../ui/clipboard.js';

export function splitAnswerText(raw) {
  let s = normalizeMixedMathText(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/```(?:latex|tex)?/gi, '')
    .replace(/```/g, '')
    .replace(/\*\*/g, '')
    .trim();
  let answer = '';
  let solution = '';
  const a = /(?:^|\n)\s*答案\s*[:：]\s*([^\n]*)/i.exec(s);
  if (a) answer = a[1].trim();
  const sMark = /(?:^|\n)\s*(?:解析|解|分析|说明)\s*[:：]?\s*/i.exec(s);
  if (sMark) solution = s.slice(sMark.index + sMark[0].length).trim();
  if (!solution) {
    if (a) solution = (s.slice(0, a.index) + s.slice(a.index + a[0].length)).trim();
    else solution = s;
  }
  if (!answer && !a) {
    const lines = s.split('\n').map((x) => x.trim()).filter(Boolean);
    if (lines.length && lines[0].length <= 80) { answer = lines[0]; solution = lines.slice(1).join('\n').trim(); }
  }
  return {
    answer: String(answer).replace(/^(答案|答)\s*[:：]\s*/i, '').trim(),
    solution: String(solution).replace(/^(解析|解|分析|说明)\s*[:：]?\s*/i, '').trim(),
    raw: s,
  };
}
