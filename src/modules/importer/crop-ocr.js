// 用原卷切图逐题识别。
//
// 为什么单独一条路：PDF 文字层会把公式拆坏（分子分母被拆成独立文本、上下标丢失），
// 整页识别又会被长页分块切碎公式。切图已经按题边界切好，每题一张、范围干净，
// 直接拿这张图去识别，比整页文字层和整页识别都稳。
//
// 铁律：只产字段，不写库。写回草稿由调用方负责，入库仍要人工确认。
import { recognizePage } from './recognize.js';

export const CROP_OCR_PROMPT = [
  '这是一道题的原卷截图。只读这一道题，不要读页眉、页脚、页码、密封线。',
  '数学公式必须用 LaTeX 并用 $ 包起来，上下标、分式、根号要还原，不要用文字描述公式。',
  '选项按 A. B. C. D. 分行；有答案就单独一行写「答案：…」，有解析就单独一行写「解析：…」。',
  '不要解释、不要总结、不要加标题。',
].join('');

const OPT_RE = /^\s*([A-H])\s*[.．、)）]\s*(.+)$/;
const ANS_RE = /^\s*(?:【答案】|答案)\s*[:：]?\s*(.+)$/;
const SOL_HEAD_RE = /^\s*(?:【解析】|【解】)\s*[:：]?\s*(.*)$/;
const SOL_LINE_RE = /^\s*(?:解析|详解|解)\s*[:：]\s*(.*)$/;

/**
 * 把单题识别文本拆成草稿字段。
 * 只有「答案：」「解析：」明确标出的行才归答案/解析，其余都算题干，
 * 不做语义猜测——猜错比不拆更糟。
 * @returns {{stem:string, options:string[], answer:string, solution:string}}
 */
export function splitCropText(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n').map((s) => s.trim()).filter(Boolean);
  const options = [];
  const stem = [];
  const answer = [];
  const solution = [];
  let bucket = 'stem';
  for (const line of lines) {
    const opt = OPT_RE.exec(line);
    if (opt && bucket !== 'solution') {
      options.push(`${opt[1]}. ${opt[2].trim()}`);
      if (bucket === 'stem') bucket = 'options';
      continue;
    }
    const ans = ANS_RE.exec(line);
    if (ans) { answer.push(ans[1].trim()); bucket = 'answer'; continue; }
    const sol = SOL_HEAD_RE.exec(line) || SOL_LINE_RE.exec(line);
    if (sol) { solution.push(String(sol[1] ?? '').trim()); bucket = 'solution'; continue; }
    if (bucket === 'answer') answer.push(line);
    else if (bucket === 'solution') solution.push(line);
    else stem.push(line);
  }
  return {
    stem: stem.join('\n').trim(),
    options,
    answer: answer.join('\n').trim(),
    solution: solution.join('\n').trim(),
  };
}

/**
 * 识别一道题的原卷切图。
 * @param {{sourceCrop?:string, no?:string}} d 草稿（只要有 sourceCrop）
 * @returns {Promise<{ok:boolean, text?:string, fields?:object, engine?:string, error?:string, tip?:string}>}
 */
export async function recognizeCrop(d, { onProgress } = {}) {
  const image = String(d?.sourceCrop ?? '');
  if (!image) return { ok: false, error: '这道题没有原卷切图，先切图再识别' };
  const r = await recognizePage(image, { onProgress, prompt: CROP_OCR_PROMPT });
  if (!r?.ok) return { ok: false, error: r?.error || '识别失败', tip: r?.tip || '' };
  const fields = splitCropText(r.text);
  if (!fields.stem && !fields.options.length) {
    return { ok: false, error: '这张切图没认出文字，可能太糊或切偏了' };
  }
  return { ok: true, text: r.text, fields, engine: r.engine || '', quality: r.quality || '' };
}
