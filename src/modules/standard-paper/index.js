// 标准卷视图：一份题库数据，两种看法之一。
// 用户定稿（2026-11-20）：无论原题从哪来，题库内一律按高考卷式 A3 标准版式呈现：
//   · A3 横向一张纸分左右两半（第1、2页），卷头密封线只在第1页；
//   · 同一批题接着排第3、4页（第二张 A3）；四页同屏，不用点切换；
//   · A4 模式把每张拆成独立的纵向单页；导出/打印可选 A3、A4。
// 数据只有一份：这里只做「重排渲染」，不改题目、不存第二份。
import { mathStr, tableHtml } from '../render/index.js';
import { esc } from '../../ui/util.js';
import { htmlStyle, sealCss, sealMarkup } from '../compose/layout.js';

const TYPE = { choice: '选择题', multi: '选择题', judge: '判断题', fill: '填空题', solve: '解答题' };

/** 选项按可见长度自动排 4/2/1 列：短选项省纸，长选项不挤成一团。
 *  LaTeX 命令不算可见宽度；中文按双倍宽估（一个汉字约等于两个半角字符）。 */
export function optionCols(options = []) {
  const list = (Array.isArray(options) ? options : []).filter((x) => x != null && String(x).trim());
  if (list.length < 2) return 1;
  const widths = list.map((s) => {
    const visible = String(s).replace(/\\[A-Za-z]+/g, '').replace(/[$^{}_\\]/g, '');
    return [...visible].reduce((n, ch) => n + (/[\u4e00-\u9fa5]/.test(ch) ? 2 : 1), 0);
  });
  const longest = Math.max(...widths);
  if (list.length <= 4 && longest <= 16) return 4;
  if (longest <= 36) return 2;
  return 1;
}

/** 留白档位：数字越大每题下方空得越多；0 表示不加。单位 mm。 */
export function blankStyle(blankMm = 0) {
  const n = Math.max(0, Math.min(40, Number(blankMm) || 0));
  return n > 0 ? ` style="padding-bottom:${n}mm"` : '';
}

/** 题目是否来自整卷录入（决定默认视图：整卷→标准卷，单题→单题卡） */
export function isFromPaper(q) {
  if (!q) return false;
  if (q.paperId || q.examPaperId) return true;
  const f = String(q.source_file ?? q.sourceFile ?? q.sourceDocId ?? '');
  return /\.pdf$/i.test(f) || /\.docx?$/i.test(f) || !!q.group;
}

function groupOf(q) {
  return String(q.group ?? q.paperTitle ?? '').trim();
}

/** 把页内题按题型分组、编号，生成两栏内容
 * @param {'inline'|'none'} answers 纯试卷版正文里不出现答/解（解析单独成页）
 * @param {boolean} interactive 组卷预览专用：给题目挂拖拽标记（归档打印恒为 false） */
function bodyHtml(questions, startNo, answers = 'inline', interactive = false, blankMm = 0) {
  const groups = new Map();
  let n = startNo - 1;
  for (const q of questions) {
    const kind = TYPE[q.type] ?? '解答题';
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind).push({ q, no: ++n });
  }
  const out = [];
  for (const [kind, list] of groups) {
    out.push(`<div class="sec">${esc(kind)}（共 ${list.length} 题）</div>`);
    for (const { q, no } of list) {
      const ans = q.parts?.[0]?.answer ?? q.answer ?? '';
      const sol = q.parts?.[0]?.solution ?? q.solution ?? '';
      const opts = (q.options ?? []).map((o, i) => `<div class="opt">${String.fromCharCode(65 + i)}．${mathStr(o)}</div>`).join('');
      const optHtml = opts ? `<div class="opts cols-${optionCols(q.options)}">${opts}</div>` : '';
      const tables = (q.tables ?? []).map((tb) => tableHtml(tb.rows, {
        spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows,
      })).join('');
      const imgs = (q.images ?? []).map((src) => `<img class="qimg" src="${esc(src)}" alt="题图">`).join('');
      const showAns = answers !== 'none' && (ans || sol);
      // 组卷预览要在印出来的卷面上直接拖题：全程只加 data 属性，不改题目、不改归档打印版
      const drag = interactive
        ? ` data-drag-card data-from="paper" data-qid="${esc(q.id ?? '')}"`
          + ` data-i="${Number.isFinite(q._i) ? q._i : n - 1}" data-g="${esc(q._group || groupOf(q) || '试题')}"`
        : '';
      out.push(`<div class="q" data-qid="${esc(q.id ?? '')}"${drag}${blankStyle(blankMm)}><span class="no">${no}.</span> ${mathStr(q.stem ?? '')}
        ${optHtml}${tables}${imgs}
        ${showAns ? `<div class="ans">${ans ? `答：${mathStr(ans)}` : ''}${sol ? `<br>解：${mathStr(sol)}` : ''}</div>` : ''}
      </div>`);
    }
  }
  return out.join('\n');
}

/** 卷头（整份卷只出现一次，放第1页左半） */
function headHtml(title, meta) {
  return `<div class="head">
    <div class="secret">绝密 ★ 启用前</div>
    <h1>${esc(title || '试卷')}</h1>
    ${meta ? `<div class="sub">${esc(meta)}</div>` : ''}
  </div>
  <div class="notice"><b>注意事项：</b>1. 答题前请将姓名、考号填在密封线内。　2. 答案写在答题卡指定区域。　3. 考试结束后将试卷与答题卡一并交回。</div>`;
}

function sealHtml() {
  return `<div class="seal">
    <div class="v">学 校：____________</div><div class="v">班 级：____________</div>
    <div class="v">姓 名：____________</div><div class="v">考 号：____________</div>
    <div class="line"></div><div class="v" style="letter-spacing:5px">密　封　线　内　不　要　答　题</div>
  </div>`;
}

/** 把题目切成每半页一组（A3 一张=2 半页）；少于 4 半页补齐，多于 4 半页自动续张 A3。
 *  31 题的整卷以前只渲染前 24 题，预览和归档都看不到后半张卷，这里不再截断。 */
function splitHalves(questions, perHalf = 6) {
  const halves = [];
  for (let i = 0; i < questions.length; i += perHalf) halves.push(questions.slice(i, i + perHalf));
  while (halves.length < 4) halves.push([]);
  return halves;
}

/** 参考答案与解析：每半页 8 题，题目位置里绝不出现答案 */
function ansBody(list, startNo) {
  return list.map((q, i) => {
    const ans = q.parts?.[0]?.answer ?? q.answer ?? '';
    const sol = q.parts?.[0]?.solution ?? q.solution ?? '';
    if (!ans && !sol) return '';
    return `<div class="q"><span class="no">${startNo + i + 1}.</span> ${ans ? `答：${mathStr(ans)}` : ''}${sol ? `${ans ? '<br>' : ''}解：${mathStr(sol)}` : ''}</div>`;
  }).join('');
}

function answerSheets(questions, perHalf = 8) {
  if (!questions.length) return '';
  const step = perHalf * 2;
  const sheets = [];
  for (let i = 0; i < questions.length; i += step) {
    const chunk = questions.slice(i, i + step);
    const left = chunk.slice(0, perHalf);
    const right = chunk.slice(perHalf);
    const base = i;
    sheets.push(`<div class="sheet ans-sheet" data-mode="a3">
      <div class="seal ghost"></div>
      <div class="half left"><div class="pagetag">参考答案</div>
        <div class="sec">参考答案与解析</div>
        ${ansBody(left, base)}
        <div class="foot">参考答案与解析 · 单独成页</div></div>
      <div class="half right"><div class="pagetag">参考答案</div>
        <div class="sec">参考答案与解析（续）</div>
        ${ansBody(right, base + left.length)}
        <div class="foot">参考答案与解析 · 单独成页</div></div>
    </div>`);
  }
  return sheets.join('');
}

/**
 * 渲染标准卷 HTML 片段（供页面内预览）。A3 一张两栏四页；题多了自动续张，不再只显示前 24 题。
 * @param {object} o { title, meta, questions, perHalf, answers, sizeToggle }
 *   answers: 'inline'（老行为，每题下带答解）| 'none'（纯试卷）| 'appendix'（纯试卷 + 解析单独成页）
 *   sizeToggle: 是否显示「切 A4」按钮。试卷归档里恒为 A3，传 false。
 *   interactive: 组卷预览专用，给题目挂拖拽标记；默认 false，归档/打印不受影响。
 * @returns {string}
 */
export function standardPaperHtml({
  title = '', meta = '', questions = [], perHalf = 6,
  answers = 'inline', sizeToggle = true, interactive = false, blankMm = 0,
} = {}) {
  const halves = splitHalves(questions, perHalf);
  const totalPages = halves.length;   // 一个半张 A3 = 一页
  const mode = answers === 'inline' ? 'inline' : 'none';
  const sheet = (a, b, seal, first) => `<div class="sheet" data-mode="a3">
    ${seal ? sealHtml() : '<div class="seal ghost"></div>'}
    <div class="half left"><div class="pagetag">第 ${first} 页</div>
      ${first === 1 ? headHtml(title, meta) : ''}
      ${bodyHtml(a, (first - 1) * perHalf + 1, mode, interactive, blankMm)}
      <div class="foot">第 ${first} 页　共 ${totalPages} 页</div></div>
    <div class="half right"><div class="pagetag">第 ${first + 1} 页</div>
      ${bodyHtml(b, first * perHalf + 1, mode, interactive, blankMm)}
      <div class="foot">第 ${first + 1} 页　共 ${totalPages} 页</div></div>
  </div>`;
  const toggle = sizeToggle
    ? `<div class="row no-print" style="gap:6px;justify-content:center;margin:0 0 8px">
      <button class="btn btn-xs" data-stdsize style="font-size:11px">切 A4 纵向单页</button>
      <span class="hint" style="margin:0;font-size:11px">A3 横向两栏 · 多页同屏</span>
    </div>`
    : `<div class="row no-print" style="gap:6px;justify-content:center;margin:0 0 8px">
      <span class="hint" style="margin:0;font-size:11px">A3 横向两栏 · 多页同屏${answers === 'appendix' ? ' · 解析另起一页' : ''}</span>
    </div>`;
  const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  const sheets = [];
  for (let i = 0; i < halves.length; i += 2) {
    const first = i + 1;
    const no = i / 2 + 1;
    sheets.push(`<div class="sheet-label">▼ 第${cn[no - 1] || no}张 A3 · 第 ${first}、${first + 1} 页 ▼</div>`);
    sheets.push(sheet(halves[i], halves[i + 1] ?? [], i === 0, first));
  }
  const hasAnswers = questions.some((q) => (q.parts?.[0]?.answer ?? q.answer ?? '') || (q.parts?.[0]?.solution ?? q.solution ?? ''));
  return `<div class="stdpaper">
    ${toggle}
    ${sheets.join('\n    ')}
    ${answers === 'appendix' && hasAnswers ? `<div class="sheet-label">▼ 参考答案与解析 · 单独一张纸 ▼</div>${answerSheets(questions)}` : ''}
  </div>`;
}

/** 预览专用 CSS（不进导出文件；导出走 compose 的 htmlStyle + sealCss） */
export const PREVIEW_CSS = `
.stdpaper{font-family:"Songti SC","SimSun",serif;color:#111}
.stdpaper .sheet-label{font-size:11px;color:#8a8478;letter-spacing:2px;text-align:center;margin:8px 0 -10px}
.stdpaper .sheet{width:420mm;height:297mm;margin:0 auto 22px;background:#fff;display:grid;grid-template-columns:23mm 1fr 1fr;
  box-shadow:0 3px 18px rgba(0,0,0,.14);border-radius:2px;font-size:12.5px;line-height:1.75;zoom:.46}
.stdpaper .sheet[data-mode="a4"]{display:contents}
.stdpaper .sheet[data-mode="a4"] .seal{display:none}
.stdpaper .sheet[data-mode="a4"] .half{width:210mm;min-height:297mm;display:block;margin:0 auto 22px;padding:12mm 11mm 10mm;
  background:#fff;box-shadow:0 3px 18px rgba(0,0,0,.14);border-radius:2px;border:0;zoom:.72}
.stdpaper .half{padding:9mm 8mm 7mm;position:relative;overflow:hidden}
.stdpaper .half.right{border-left:1px dashed #bdbdbd}
.stdpaper .seal{border-right:1px solid #999;padding:6mm 1mm;display:flex;flex-direction:column;align-items:center;gap:5mm;font-size:10px}
.stdpaper .seal.ghost{border:0}
.stdpaper .seal .v{writing-mode:vertical-rl;letter-spacing:3px;white-space:nowrap}
.stdpaper .seal .line{flex:1;border-left:1px dashed #999;margin:2mm 0}
.stdpaper .head{border-bottom:2px solid #111;padding-bottom:6px;margin-bottom:2px}
.stdpaper .head .secret{font-size:9.5px;letter-spacing:2px;text-align:right}
.stdpaper .head h1{font-size:17px;text-align:center;margin:3px 0 2px;letter-spacing:2px}
.stdpaper .head .sub{text-align:center;font-size:10.5px}
.stdpaper .notice{font-size:10.5px;line-height:1.6;margin:8px 0 10px;padding:6px 8px;border:1px solid #999;background:#fafafa}
.stdpaper .sec{font-size:12.5px;font-weight:700;margin:10px 0 4px}
.stdpaper .q{margin:5px 0;line-height:1.75;break-inside:avoid}
.stdpaper .q .no{font-weight:700}
.stdpaper .opt{margin-left:1.4em;font-size:11.5px}
.stdpaper .opts.cols-4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px 6px}
.stdpaper .opts.cols-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 6px}
.stdpaper .opts.cols-1{display:block}
.stdpaper .opts .opt{margin-left:0}
.stdpaper .ans{margin-left:1em;color:#444;font-size:11px}
.stdpaper .qimg{max-width:70%;display:block;margin:4px 0}
.stdpaper .pagetag{position:absolute;top:6mm;font-size:9.5px;color:#888}
.stdpaper .half.left .pagetag{left:8mm}
.stdpaper .half.right .pagetag{right:8mm}
.stdpaper .foot{position:absolute;left:0;right:0;bottom:3mm;text-align:center;font-size:9.5px;color:#555;border-top:1px solid #ccc;padding-top:3px}
.stdpaper.a4mode .sheet-label{display:none}
@media print{.stdpaper .sheet,.stdpaper .half{zoom:1!important;box-shadow:none!important}.stdpaper .sheet{page-break-after:always}}
`;

/** 给预览容器挂 A3/A4 切换：A4 把每张拆成独立纵向单页 */
export function bindSizeToggle(root, { onChange = null } = {}) {
  if (!root) return { mode: 'a3', toggle: () => 'a3' };
  let mode = 'a3';
  const btn = root.querySelector('[data-stdsize]');
  const apply = () => {
    root.classList.toggle('a4mode', mode === 'a4');
    root.querySelectorAll('.sheet').forEach((s) => { s.dataset.mode = mode; });
    if (btn) btn.textContent = mode === 'a3' ? '切 A4 纵向单页' : '切回 A3 横向两栏';
    const hint = root.querySelector('.hint');
    if (hint) hint.textContent = mode === 'a3' ? 'A3 横向两栏 · 四页同屏' : 'A4 纵向单页 · 四张纸';
  };
  const api = {
    get mode() { return mode; },
    toggle() { mode = mode === 'a3' ? 'a4' : 'a3'; apply(); onChange?.(mode); return mode; },
  };
  btn?.addEventListener('click', api.toggle);
  return api;
}

/** 导出可选版式：A3 横（归档标准）/ A4 纵 / B4 横，都是"一张纸两栏"的高考卷式 */
export const EXPORT_SIZES = {
  a3: { w: 420, h: 297, cols: 2, label: 'A3 横向两栏 · 归档标准版式' },
  a4: { w: 210, h: 297, cols: 1, label: 'A4 纵向单栏 · 便于普通打印机' },
  b4: { w: 364, h: 257, cols: 2, label: 'B4 横向两栏 · 常见试卷纸' },
};

/**
 * 导出：整份卷 → 可打印 HTML（复用 compose 的试卷样式与密封线）
 * @param {object} o { title, meta, questions, size, withAnswers, answersOnly }
 *   withAnswers: 解析单独起一页放卷末，不占题目位置
 *   answersOnly: 只导答案解析（不印题目）
 */
export function buildPrintableHtml({
  title = '', meta = '', questions = [], size = 'a3',
  withAnswers = false, answersOnly = false, blankMm = 0,
} = {}) {
  const paper = EXPORT_SIZES[size] ?? EXPORT_SIZES.a3;
  const layout = {
    paper: size === 'a4' ? 'A4' : 'A3',
    orientation: size === 'a4' ? 'portrait' : 'landscape',
    columns: paper.cols,
    fontSize: 11,
    lineHeight: 1.8,
  };
  const header = {
    sealLine: true,
    sealText: '学校：________ 班级：________ 姓名：________ 考号：________ 密 封 线 内 不 要 答 题',
    sealSide: 'left',
    sealOffset: 4,
  };
  const entries = questions.map((q, i) => {
    const opts = (q.options ?? []).map((o, j) => `<span class="opt">${String.fromCharCode(65 + j)}．${mathStr(o)}</span>`).join('');
    const imgs = (q.images ?? []).map((src) => `<img src="${esc(src)}" alt="题图">`).join('');
    const tables = (q.tables ?? []).map((tb) => tableHtml(tb.rows, { spans: tb.spans, headerRows: tb.headerRows })).join('');
    return `<div class="q"${blankStyle(blankMm)}><span class="no">${i + 1}.</span> ${mathStr(q.stem ?? '')}
      ${opts ? `<div class="opts cols-${optionCols(q.options)}">${opts}</div>` : ''}${tables}${imgs}</div>`;
  }).join('\n');

  const answers = questions.map((q, i) => {
    const ans = q.parts?.[0]?.answer ?? q.answer ?? '';
    const sol = q.parts?.[0]?.solution ?? q.solution ?? '';
    if (!ans && !sol) return '';
    return `<div class="q"><span class="no">${i + 1}.</span> ${ans ? `答：${mathStr(ans)}` : ''}${sol ? `${ans ? '<br>' : ''}解：${mathStr(sol)}` : ''}</div>`;
  }).join('\n');

  const paperBody = answersOnly ? '' : `<div class="page">
  ${sealMarkup(header, 'paper')}
  <div class="exam-title">${esc(title || '试卷')}</div>
  ${meta ? `<div class="exam-meta">${esc(meta)}</div>` : ''}
  <div class="notice">注意事项：1.答题前请将姓名、考号填在密封线内。　2.答案写在答题卡指定区域。　3.考试结束后将试卷与答题卡一并交回。</div>
  <div class="cols">${entries || '<p class="empty">这份卷还没有题目</p>'}</div>
</div>`;

  const answerBody = (withAnswers || answersOnly)
    ? `<div class="page answer-page${answersOnly ? ' only' : ''}">
  <div class="exam-title">${esc(title || '试卷')} · 参考答案与解析</div>
  ${meta ? `<div class="exam-meta">${esc(meta)}</div>` : ''}
  <div class="cols">${answers || '<p class="empty">这份卷还没有录答案</p>'}</div>
</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title || '试卷')}</title>
<style>${htmlStyle(layout)}${sealCss()}
@page{size:${paper.w}mm ${paper.h}mm;margin:12mm}
body{font-family:"Songti SC","SimSun",serif}
.page{max-width:${paper.w}mm}
.page .cols{column-count:${paper.cols};column-gap:34px}
.notice{font-size:10.5pt;border:1px solid #999;background:#fafafa;padding:6px 8px;margin:8px 0 12px;line-height:1.7}
.opts.cols-4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px 8px}
.opts.cols-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 8px}
.opts.cols-1{display:block}
.opts .opt{display:block;min-width:0;margin-left:1em;font-size:.95em}
.q .no{font-weight:700}
.empty{color:#777}
.answer-page{break-before:page;page-break-before:always}
.answer-page.only{break-before:auto;page-break-before:auto}
.answer-page .q{margin:6px 0}
@media print{body{margin:0;max-width:none}.page{padding:0}}
</style></head><body>
${paperBody}
${answerBody}
</body></html>`;
}

/** 触发下载 */
export function downloadHtml(html, fileName) {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
