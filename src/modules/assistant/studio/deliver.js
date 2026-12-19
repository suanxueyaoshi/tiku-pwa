// AI 工作台 · ⑨ 能直接用：Word / 试卷 HTML / 答题纸 / 答案解析分开 / 一键打印 / 发给学生
// 复用组卷页成熟的导出能力，这里只做「一个地方全拿到」和「答案单独一份」这两件缺的事。
import * as compose from '../../compose/index.js';
import * as data from '../../data/index.js';
import { plainify } from '../../compose/latex-plain.js';
import { esc } from '../../../ui/util.js';

export const FORMATS = [
  { id: 'docx', label: 'Word（.docx）', desc: '带版式、公式可编辑，能直接印' },
  { id: 'html', label: '试卷网页', desc: '单文件 HTML，双击就能看' },
  { id: 'sheet', label: '答题卡', desc: '只有题号和作答区，发给学生' },
  { id: 'bundle', label: '试卷＋答题卡', desc: '一份文件，中间自动分页' },
  { id: 'answers', label: '参考答案与解析', desc: '单独一份，不混在学生卷里' },
  { id: 'text', label: '纯文本 / 发给学生', desc: '复制进微信群、作业通知' },
];

const p = (s) => esc(plainify(String(s ?? '')));

async function paperWithQuestions(paperId) {
  const paper = await compose.get(paperId);
  if (!paper) { const e = new Error('找不到这张卷子'); e.code = 'E_NOT_FOUND'; throw e; }
  const rows = [];
  for (const it of paper.items ?? []) {
    const q = await data.get('question', it.questionId).catch(() => null);
    rows.push({ it, q });
  }
  return { paper, rows };
}

/** ⑨ 答案与解析单独一份（产品原来只有「卷末附答案」的开关，这里做成独立文件）。 */
export async function answerKeyHtml(paperId) {
  const { paper, rows } = await paperWithQuestions(paperId);
  const body = rows.map(({ it, q }, i) => {
    const n = i + 1;
    const answer = q?.parts?.[0]?.answer ?? '';
    const solution = q?.parts?.[0]?.solution ?? '';
    return `<div class="q"><b>${n}.</b> ${p(q?.stem ?? '（题目已删除）')}
      <div class="ans"><b>答案：</b>${answer ? p(answer) : '<i>待补（这道题还没录答案）</i>'}</div>
      ${solution ? `<div class="sol"><b>解析：</b>${p(solution)}</div>` : ''}
      <div class="score">（${Number(it.score ?? 5)} 分）</div></div>`;
  }).join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(paper.title ?? '试卷')} · 参考答案</title>
<style>body{font:16px/1.85 -apple-system,"Microsoft YaHei",sans-serif;max-width:800px;margin:24px auto;padding:0 18px;color:#101828}
h1{font-size:24px;border-bottom:2px solid #3538cd;padding-bottom:8px}.q{margin:16px 0;break-inside:avoid}
.ans{color:#067647}.sol{color:#475467;font-size:15px}.score{color:#98a2b3;font-size:13px}
@media print{body{margin:0}.q{box-shadow:none}}</style></head><body>
<h1>${esc(paper.title ?? '试卷')} · 参考答案与解析</h1>
<p style="color:#667085;font-size:13px">共 ${rows.length} 题 ｜ 答案以题库录入为准，没录答案的题需老师补齐</p>
${body || '<p>这张卷子还没有题目。</p>'}</body></html>`;
  return { text: html, fileName: `${safeName(paper.title)}-参考答案.html` };
}

function safeName(s) {
  return String(s ?? '试卷').replace(/[\\/:*?"<>|]/g, '_');
}

/** ⑨ 发给学生：一段可复制的纯文本（不含答案）。 */
export async function shareText(paperId) {
  const { paper, rows } = await paperWithQuestions(paperId);
  const lines = [`${paper.title ?? '练习卷'}（共 ${rows.length} 题）`, ''];
  rows.forEach(({ it, q }, i) => {
    lines.push(`${i + 1}. ${plainify(q?.stem ?? '（题目已删除）')}　(${Number(it.score ?? 5)} 分)`);
    for (const o of q?.options ?? []) lines.push(`   ${plainify(o)}`);
  });
  lines.push('', '请把答案写在答题纸上，写清题号。');
  return { text: lines.join('\n'), fileName: `${safeName(paper.title)}-发给学生.txt` };
}

/** ⑨ 统一的导出调度：返回一个可下载 / 可打印的结果。 */
export async function deliver(paperId, format) {
  switch (format) {
    case 'docx': {
      const r = await compose.exportDocx(paperId);
      return { kind: 'bytes', bytes: r.bytes, fileName: r.fileName, missing: r.missing ?? [] };
    }
    case 'html': return { kind: 'text', ...(await compose.exportHtml(paperId)) };
    case 'sheet': return { kind: 'text', ...(await compose.exportAnswerSheet(paperId)) };
    case 'bundle': return { kind: 'text', ...(await compose.exportBundle(paperId)) };
    case 'answers': return { kind: 'text', ...(await answerKeyHtml(paperId)) };
    case 'text': return { kind: 'text', ...(await shareText(paperId)) };
    default: { const e = new Error('不支持的导出格式'); e.code = 'E_BAD_FORMAT'; throw e; }
  }
}

/** ⑨ 一键打印：与组卷页同一套 window.open + print 定式。 */
export function printHtml(html, { onBlocked = null } = {}) {
  const w = window.open('', '_blank');
  if (!w) { onBlocked?.('浏览器拦住了打印窗口，请先允许弹窗，或改用「下载」'); return false; }
  w.document.write(html);
  w.document.close();
  setTimeout(() => { w.focus(); w.print(); }, 400);
  return true;
}
