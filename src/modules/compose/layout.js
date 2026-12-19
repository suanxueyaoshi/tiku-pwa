// 组卷的"版式"层：卷头、排版选项、答题卡、水印
// 原则：只算文字/结构，不碰数据；导出时各格式自己取需要的东西。

export const DEFAULT_LAYOUT = {
  columns: 1,        // 1 或 2 栏
  fontSize: 10.5,    // 正文字号（磅）
  lineHeight: 1.6,   // 行距倍数
  answerSpace: 0,    // 每题后留多少行答题空（0=不留）
  watermark: '',     // 水印文字（空=不加）
  showScoreBox: true, // 每题是否标分值
  paper: 'A4',       // 纸张：A4 / A3 / B4（8K/16K 用户明确不做）
  orientation: 'portrait', // portrait 竖版 / landscape 横版
};

/** 纸张基准尺寸（毫米，**纵向**）；横版由 pageSize 对调宽高。B4 按 257×364 纵向存 */
const PAPER_MM = {
  A3: { w: 297, h: 420 },
  A4: { w: 210, h: 297 },
  B4: { w: 257, h: 364 },
};

/** 纸张尺寸（毫米）；横版就是把宽高对调 */
export function pageSize(layout) {
  const l = normalizeLayout(layout);
  const base = PAPER_MM[l.paper] ?? PAPER_MM.A4;
  return l.orientation === 'landscape'
    ? { w: base.h, h: base.w, landscape: true }
    : { w: base.w, h: base.h, landscape: false };
}

/** Word 用的 twips（1 英寸 = 1440 twips；1 毫米 ≈ 56.6929 twips） */
export function pageTwips(layout) {
  const s = pageSize(layout);
  return { w: Math.round(s.w * 56.6929), h: Math.round(s.h * 56.6929) };
}

export const DEFAULT_HEADER = {
  school: '',
  grade: '',
  className: '',
  subject: '数学',
  examName: '',
  duration: 120,
  totalScore: 150,
  byline: '姓名：______　　班级：______　　考号：______',
  sealLine: false,   // 试卷的密封线（默认不要）
  sheetSeal: true,   // 答题卡的密封线（默认要）
  sealText: '密封线内不要答题', // 密封线上印什么字
  sealSide: 'left',  // 密封线在哪边：left / right
  sealOffset: 6,     // 离纸边多少毫米（可拖动调）
};

export function normalizeLayout(raw) {
  const l = { ...DEFAULT_LAYOUT, ...(raw ?? {}) };
  l.columns = Number(l.columns) === 2 ? 2 : 1;
  l.fontSize = clamp(Number(l.fontSize) || DEFAULT_LAYOUT.fontSize, 8, 16);
  l.lineHeight = clamp(Number(l.lineHeight) || DEFAULT_LAYOUT.lineHeight, 1.2, 2.5);
  l.answerSpace = clamp(Math.round(Number(l.answerSpace) || 0), 0, 12);
  l.watermark = String(l.watermark ?? '').slice(0, 40);
  l.showScoreBox = l.showScoreBox !== false;
  l.paper = PAPER_MM[String(l.paper ?? 'A4').toUpperCase()] ? String(l.paper).toUpperCase() : 'A4';
  l.orientation = String(l.orientation ?? '').toLowerCase() === 'landscape' ? 'landscape' : 'portrait';
  return l;
}

export function normalizeHeader(raw) {
  const h = { ...DEFAULT_HEADER, ...(raw ?? {}) };
  h.duration = clamp(Math.round(Number(h.duration) || 0), 0, 300);
  h.totalScore = clamp(Math.round(Number(h.totalScore) || 0), 0, 750);
  h.sealLine = Boolean(h.sealLine);
  h.sheetSeal = h.sheetSeal === undefined ? DEFAULT_HEADER.sheetSeal : Boolean(h.sheetSeal);
  h.sealOffset = clamp(Number(h.sealOffset ?? DEFAULT_HEADER.sealOffset) || 0, 0, 40);
  h.sealText = String(h.sealText ?? DEFAULT_HEADER.sealText).slice(0, 30);
  h.sealSide = String(h.sealSide ?? 'left').toLowerCase() === 'right' ? 'right' : 'left';
  for (const k of ['school', 'grade', 'className', 'subject', 'examName', 'byline']) {
    h[k] = String(h[k] ?? '').slice(0, 60);
  }
  return h;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/** 卷头几行文字（网页/文本/Word 都用同一份，保证一致） */
export function headerLines(header) {
  const h = normalizeHeader(header);
  const lines = [];
  if (h.school) lines.push(h.school);
  const title = [h.grade, h.className, h.examName].filter(Boolean).join(' ');
  lines.push(title || `${h.subject}试卷`);
  const meta = [];
  if (h.duration) meta.push(`时间：${h.duration} 分钟`);
  if (h.totalScore) meta.push(`满分：${h.totalScore} 分`);
  if (meta.length) lines.push(meta.join('　　'));
  if (h.byline) lines.push(h.byline);
  return lines;
}


/**
 * 密封线（网页/打印用）：左侧竖排文字 + 虚线。
 * 打印时 position:fixed 会在每一页重复出现——正好符合试卷要求。
 */
export function sealMarkup(header, which = 'paper') {
  const h = normalizeHeader(header);
  const on = which === 'sheet' ? h.sheetSeal : h.sealLine;
  if (!on) return '';
  const side = h.sealSide === 'right' ? 'right' : 'left';
  const chars = [...h.sealText];
  const pos = side === 'left' ? `left:${h.sealOffset}mm` : `right:${h.sealOffset}mm`;
  return `<div class="seal seal-${side}" style="${pos}">
    <div class="seal-text">${chars.map((c) => `<span>${escapeHtml(c)}</span>`).join('')}</div>
  </div>`;
}

/** 密封线的 CSS（试卷与答题卡共用） */
export function sealCss() {
  return `
  .seal{position:fixed;top:0;bottom:0;width:26mm;pointer-events:none;z-index:1}
  .seal-left{border-right:1px dashed #bbb}
  .seal-right{border-left:1px dashed #bbb}
  .seal-text{position:absolute;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;align-items:center;gap:2px;width:100%;font-size:11pt;color:#777;letter-spacing:2px}
  @media print{ .seal{position:fixed} }
`;
}
/** 网页版样式（含水印与答题空） */
export function htmlStyle(layout) {
  const l = normalizeLayout(layout);
  const wm = l.watermark
    ? `.page::before{content:"${escapeCss(l.watermark)}";position:fixed;inset:0;display:flex;align-items:center;justify-content:center;font-size:64px;color:rgba(0,0,0,.06);transform:rotate(-30deg);pointer-events:none;z-index:0}`
    : '';
  return `
  @page{size:${pageSize(l).w}mm ${pageSize(l).h}mm;margin:12mm}
  body{font-family:"Microsoft YaHei",system-ui,serif;margin:0;color:#111;font-size:${l.fontSize}pt;line-height:${l.lineHeight}}
  .page{max-width:${pageSize(l).w}mm;margin:24px auto;padding:0 24px;position:relative}
  .cols{column-count:${l.columns};column-gap:32px}
  h1{text-align:center;font-size:${(l.fontSize + 6).toFixed(1)}pt;margin:0 0 4px}
  .exam-school{text-align:center;font-size:${(l.fontSize - 1).toFixed(1)}pt;color:#555;letter-spacing:3px;margin:0 0 2px}
  .exam-title{text-align:center;font-size:${(l.fontSize + 6).toFixed(1)}pt;margin:0 0 4px}
  .exam-meta{text-align:center;color:#444;font-size:${l.fontSize}pt;margin:2px 0}
  .exam-byline{text-align:center;color:#222;margin:8px 0 14px;padding-bottom:8px;border-bottom:1px solid #bbb}
  .meta{text-align:center;color:#444;font-size:${l.fontSize}pt;margin:2px 0}
  .byline{text-align:center;color:#222;margin:8px 0 18px}
  h2{font-size:${(l.fontSize + 2).toFixed(1)}pt;margin:16px 0 6px;border-left:4px solid #172554;padding-left:8px;break-after:avoid}
  .q{margin:10px 0;break-inside:avoid}
  .stem{white-space:pre-wrap}
  .opt{margin-left:1.4em;color:#333}
  .score{color:#777;font-size:${Math.max(8, l.fontSize - 1).toFixed(1)}pt}
  .ans{margin-top:3px;color:#067647}
  .answer-page{break-before:page;page-break-before:always;margin-top:0}
  .blank{height:${(l.lineHeight * l.fontSize).toFixed(1)}pt;border-bottom:1px solid #bbb;margin:6px 0}
  img{max-width:100%;max-height:240px;height:auto;object-fit:contain;display:block;margin:6px 0}
  table.math-table{width:100%;border-collapse:collapse;margin:8px 0;page-break-inside:auto;break-inside:auto}
  table.math-table tr{page-break-inside:avoid;break-inside:avoid}
  table.math-table thead{display:table-header-group}
  ${wm}
  @media print{
    body{margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .page{padding:0;max-width:none;margin:0}
    h2{page-break-after:avoid;break-after:avoid}
    .q{page-break-inside:avoid;break-inside:avoid}
    table.math-table{page-break-inside:auto;break-inside:auto}
    table.math-table tr{page-break-inside:avoid;break-inside:avoid}
    img{max-height:180px}
  }`;
}

function escapeCss(s) {
  return String(s).replace(/["\\\n]/g, '');
}

/**
 * 答题卡三种样式（第三批，对标组卷网/优考试的「普通表格 / 标准题卡 / 选择密集型」）。
 * 默认 table：跟老版本一模一样，老导出不受影响。
 */
export const ANSWER_SHEET_STYLES = [
  { v: 'table', label: '普通表格', sub: '涂卡格 + 答题横线，最通用' },
  { v: 'standard', label: '标准题卡', sub: '选择题一行一题，大题留作答框' },
  { v: 'compact', label: '选择密集型', sub: '选择题压成多列，省纸' },
];

const LETTERS = ['A', 'B', 'C', 'D'];

/** 答题卡：选择题涂卡格 + 非选择题作答区（三种样式） */
export function answerSheetHtml(paper, questions, { style = 'table' } = {}) {
  const items = paper.items ?? [];
  const choice = [];
  const fill = [];
  let n = 0;
  for (const it of items) {
    const q = questions[it.questionId];
    if (!q) continue;
    n++;
    const isChoice = (q.options ?? []).length > 0;
    (isChoice ? choice : fill).push({ no: n, q, score: it.score ?? 5 });
  }

  const bubs = () => LETTERS.map((L) => `<span class="bub">${L}</span>`).join('');

  // ① 普通表格：方格 + 涂卡圈；非选择题一道都没有也要留几行，答题卡不能是空的
  const tableCells = choice.map(({ no }) => `
    <div class="cell"><div class="no">${no}</div>
      ${bubs()}
    </div>`).join('');
  const blanks = fill.length ? fill : [{ no: '', score: '' }, { no: '', score: '' }, { no: '', score: '' }];
  const tableLines = blanks.map(({ no, score }) => `
    <div class="line"><span class="no">${no ? `${no}.` : ''}</span><span class="fill"></span>${score ? `<span class="sc">(${score} 分)</span>` : ''}</div>`).join('');

  // ② 标准题卡：选择题一行一题（题号 | 四个格），非选择题给带边框的作答框
  const stdRows = choice.map(({ no }) => `
    <tr><td class="no">${no}</td><td class="boxes">${bubs()}</td></tr>`).join('');
  const stdBoxes = fill.length
    ? fill.map(({ no, score }) => {
      const h = Math.max(90, Math.min(260, (Number(score) || 5) * 10));
      return `<div class="box"><div class="box-h"><b>${no}.</b><span class="sc">（${score} 分）</span></div><div class="box-b" style="height:${h}px"></div></div>`;
    }).join('')
    : '<p class="tip">这张卷子没有非选择题。</p>';

  // ③ 选择密集型：一行挤四题，非选择题只留短横线
  const cmpItems = choice.map(({ no }) => `
    <div class="cmp-i"><span class="no">${no}.</span>${bubs()}</div>`).join('');
  const cmpLines = blanks.map(({ no, score }) => `
    <div class="line"><span class="no">${no ? `${no}.` : ''}</span><span class="fill"></span>${score ? `<span class="sc">(${score} 分)</span>` : ''}</div>`).join('');

  const sections = {
    table: `${choice.length ? `<h2>一、选择题（涂满所选字母）</h2><div class="grid">${tableCells}</div>` : ''}
 <h2>二、非选择题</h2>${tableLines}`,
    standard: `${choice.length ? `<h2>一、选择题（把所选字母涂黑）</h2><table class="card-tbl"><tbody>${stdRows}</tbody></table>` : ''}
 <h2>二、非选择题（在框内作答）</h2>${stdBoxes}`,
    compact: `${choice.length ? `<h2>一、选择题（涂满所选字母）</h2><div class="cmp">${cmpItems}</div>` : ''}
 <h2>二、非选择题</h2>${cmpLines}`,
  };
  const picked = sections[style] ?? sections.table;

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>答题卡 · ${escapeHtml(paper.title ?? '')}</title>
<style>
 body{font-family:"Microsoft YaHei",system-ui;margin:24px auto;max-width:820px;padding:0 20px;color:#111;line-height:1.9}
 h1{text-align:center;font-size:20px;margin-bottom:4px}
 .meta{text-align:center;color:#444;font-size:13px;margin-bottom:16px}
 h2{font-size:15px;margin:18px 0 8px;border-left:4px solid #172554;padding-left:8px}
 .grid{display:grid;grid-template-columns:repeat(5,1fr);gap:10px}
 .cell{border:1px solid #ccc;border-radius:8px;padding:8px;text-align:center}
 .no{font-weight:700;color:#172554}
 .bub{display:inline-block;width:20px;height:20px;line-height:20px;border:1px solid #bbb;border-radius:50%;margin:2px;font-size:12px;color:#666}
 .line{display:flex;align-items:flex-end;gap:6px;margin:10px 0}
 .fill{flex:1;border-bottom:1px solid #999;height:18px}
 .sc{color:#777;font-size:12px}
 .card-tbl{width:100%;border-collapse:collapse}
 .card-tbl td{border:1px solid #bbb;padding:6px 10px;vertical-align:middle}
 .card-tbl td.no{width:56px;text-align:center;background:#f6f8fb}
 .boxes .bub{width:26px;height:26px;line-height:26px;margin-right:10px;border-radius:4px}
 .box{border:1px solid #bbb;border-radius:8px;margin:12px 0;break-inside:avoid}
 .box-h{display:flex;justify-content:space-between;padding:6px 10px;border-bottom:1px dashed #ccc;background:#f6f8fb}
 .box-b{padding:0 10px}
 .tip{color:#777;font-size:13px}
 .cmp{display:grid;grid-template-columns:repeat(4,1fr);gap:6px 14px}
 .cmp-i{display:flex;align-items:center;gap:2px;border-bottom:1px dotted #ddd;padding:4px 0}
 .cmp-i .no{width:26px;font-size:13px}
 .cmp-i .bub{width:17px;height:17px;line-height:17px;font-size:11px;margin:0 1px}
 @media print{ body{margin:0;max-width:none} h1,h2{break-after:avoid} .cell,.line,.box{break-inside:avoid} 
   .cmp{grid-template-columns:repeat(4,1fr)} }${sealCss()}
</style></head><body>
 ${sealMarkup(paper.header, 'sheet')}\n <h1>答题卡</h1>
 <div class="meta">${escapeHtml(paper.title ?? '')}　　${escapeHtml(paper.header?.byline ?? '姓名：______　班级：______　考号：______')}</div>
 ${picked}
</body></html>`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
