// 组卷导出：**唯一**入口（用户 2026-11-20 拍板：列表行 / 详情 / AI 区三处收敛成一个）。
//
// 两条定死的规矩：
//   1. 纸张、内容只作用于这一次导出——走 compose.effectivePaper 的内存副本，卷子一个字不改；
//   2. 内容四档（纯试卷 / 学生卷 / 教师卷 / 只要答案）全部如实可用，不放置灰占位的假选项。
import { toast } from '../../modules/shell/index.js';
import * as compose from '../../modules/compose/index.js';
import * as bank from '../../modules/bank/index.js';
import { humanError } from '../../ui/errors.js';
import { openExportPanel } from '../../ui/export-panel.js';
import { saveFile, canPickSaveLocation, saveLocationHint } from '../../ui/save-file.js';
import { precheck } from '../../modules/compose/precheck.js';

/** 纸张档位（8K/16K 用户明确不做） */
export const PAPER_OPTS = [
  { v: 'a3', label: 'A3 横向两栏', sub: '归档标准 · 420×297' },
  { v: 'a4', label: 'A4 纵向单栏', sub: '普通打印机 · 210×297' },
  { v: 'b4', label: 'B4 横向两栏', sub: '常见试卷纸 · 364×257' },
];
const PAPER_LABEL = { a3: 'A3', a4: 'A4', b4: 'B4' };

/** 内容档位：答案放在哪（教师卷第二批已上线） */
export const CONTENT_OPTS = [
  { v: 'plain', label: '纯试卷', sub: '学生用 · 正文不含答案' },
  { v: 'student', label: '学生卷', sub: '解析另起一页放卷末' },
  { v: 'teacher', label: '教师卷', sub: '解析跟在每题后' },
  { v: 'key', label: '只要答案解析', sub: '不印题目' },
];
const CONTENT_LABEL = { plain: '纯试卷', student: '学生卷（卷末解析）', teacher: '教师卷（每题后解析）', key: '只有答案' };

/** 呈现方式（P1-4）：要保真选原图卷，要改题选可编辑卷 */
export const RENDER_OPTS = [
  { v: 'editable', label: '可编辑卷', sub: '文字为主，原图对照；可继续改题' },
  { v: 'original', label: '原图卷', sub: '只印原页切图；一字不改，最保真' },
];

export const FORMAT_OPTS = [
  { v: 'docx', label: 'Word (.docx)', sub: '公式可编辑，双击就能开' },
  { v: 'html', label: 'HTML', sub: '排版最稳，可打印存 PDF' },
  { v: 'pdf', label: 'PDF', sub: '走打印对话框另存为' },
  { v: 'txt', label: '纯文本', sub: '贴微信、邮件用' },
];

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 打开打印窗口（PDF 档走这条：浏览器打印对话框里选「另存为 PDF」） */
export function printHtml(html, tip) {
  const w = window.open('', '_blank');
  if (!w) { toast('浏览器拦了新窗口，允许弹出后重试', 5000); return false; }
  w.document.open();
  w.document.write(html);
  w.document.close();
  const go = () => { try { w.focus(); w.print(); } catch { /* 用户取消打印 */ } };
  if (w.document.readyState === 'complete') setTimeout(go, 250);
  else w.onload = () => setTimeout(go, 250);
  if (tip) toast(tip, 6000);
  return true;
}

/**
 * 打开组卷的导出面板。
 * @param {string} paperId
 * @param {object} o { host }  挂载点，默认 document.body
 */
export async function openPaperExport(paperId, { host = document.body } = {}) {
  const paper = await compose.get(paperId);
  if (!paper) { toast('这张卷子找不到（可能已被删除）', 4200); return; }
  const questions = {};
  for (const it of paper.items ?? []) {
    try { questions[it.questionId] = await bank.get(it.questionId); } catch { questions[it.questionId] = null; }
  }

  openExportPanel({
    host,
    title: `导出「${paper.title || '未命名试卷'}」`,
    subtitle: '只影响这一次导出 · 卷子不改',
    remember: 'compose',
    groups: [
      { key: 'paperSize', title: '纸张', options: PAPER_OPTS },
      { key: 'render', title: '呈现方式（保真还是可改）', options: RENDER_OPTS },
      { key: 'content', title: '内容（答案放在哪）', options: CONTENT_OPTS },
      { key: 'format', title: '文件格式', options: FORMAT_OPTS },
      {
        key: 'where',
        title: '保存位置',
        options: [
          { v: 'pick', label: '选择文件夹', sub: canPickSaveLocation() ? '弹系统另存为' : '这台浏览器不支持', disabled: !canPickSaveLocation() },
          { v: 'download', label: '默认下载目录', sub: '最省事，一定有' },
        ],
      },
    ],
    // 体检跟着当前选择走：选「纯试卷」就不再唠叨"这几题没答案"
    warn: (st) => precheck(paper, questions, { content: st.content }).problems,
    summarize: (st) => {
      const { stats } = precheck(paper, questions, { content: st.content });
      return {
        fileName: compose.exportFileName(paper, { paperSize: st.paperSize, content: st.content, format: st.format }),
        rows: [
          ['纸张', PAPER_LABEL[st.paperSize] ?? 'A4'],
          ['呈现', st.render === 'original' ? '原图卷（只印原页）' : '可编辑卷（文字为主）'],
          ['内容', CONTENT_LABEL[st.content] ?? '纯试卷'],
          ['题数', `${stats.total} 题${stats.answered ? `（${stats.answered} 题有答案）` : ''}`],
          ['分值', stats.declared ? `${stats.scoreSum} / ${stats.declared} 分` : `${stats.scoreSum} 分`],
          ['保存', st.where === 'pick' ? '弹系统另存为' : '默认下载目录'],
        ],
        tip: st.format === 'pdf' ? 'PDF 走打印对话框另存；打印机不支持 A3 时先切 A4。' : saveLocationHint(),
      };
    },
    run: async (st) => {
      const opt = { paperSize: st.paperSize, content: st.content, render: st.render };
      const picker = st.where === 'pick';
      try {
        if (st.format === 'docx') {
          const r = await compose.exportDocx(paperId, opt);
          if (r.missing.length) toast(`有 ${r.missing.length} 道题已被删除，卷子里会印「题目已删除」`, 5200);
          const sr = await saveFile(r.bytes, r.fileName, { mime: DOCX_MIME, description: 'Word 文档', picker });
          if (sr.ok) toast(sr.where === 'picked' ? '已保存到所选位置' : '已导出 Word（在下载目录）');
          return sr;
        }
        if (st.format === 'pdf') {
          const r = await compose.exportHtml(paperId, opt);
          const ok = printHtml(r.text, '在打印对话框里把「目标」选成「另存为 PDF」即可');
          return ok ? { ok: true, where: 'print' } : { ok: false, error: '打印窗口被拦，请允许弹窗后重试' };
        }
        if (st.format === 'txt') {
          const r = await compose.exportText(paperId, opt);
          const sr = await saveFile(r.text, r.fileName, { mime: 'text/plain;charset=utf-8', description: '纯文本', picker });
          if (sr.ok) toast(sr.where === 'picked' ? '已保存到所选位置' : '已导出纯文本（在下载目录）');
          return sr;
        }
        const r = await compose.exportHtml(paperId, opt);
        const sr = await saveFile(r.text, r.fileName, { mime: 'text/html;charset=utf-8', description: '网页（可打印）', picker });
        if (sr.ok) toast(sr.where === 'picked' ? '已保存到所选位置' : '已导出 HTML（在下载目录）');
        return sr;
      } catch (err) {
        const msg = err?.code === 'E_NOT_FOUND'
          ? '导不出：这张卷子找不到（可能不是当前账号建的，或已被删除）。换个账号或新建一张试试'
          : `导出失败：${humanError(err)}`;
        toast(msg, 6000);
        return { ok: false, where: 'error' };   // 具体原因已经 toast，面板别再重复一遍
      }
    },
  });
}
