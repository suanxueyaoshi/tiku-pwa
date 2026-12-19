// 字面 HTML 表格 → 结构化表格 + [[TBL:n]] 占位符
//
// 背景：从网页/某些编辑器粘贴的题目，表格不是 Word 原生 w:tbl，而是以
// `<table border="1"><tr><td>x</td>...` 这样的**源码文本**躺在正文里。
// 解析器原先只认 w:tbl（转成 [[TBL:n]]），这类字面表格就整串泄进题干，
// 老师看到的不是表格，而是一堆尖括号源码（2021 山东春考数学第 10 题）。
//
// 这里纯粹做文本变换：不碰 images 数组、不碰 [[IMG:n]] 下标（两套占位符
// 各走 attachUrlImages / attachTables，互不干扰）。新增表格从 tables.length
// 开始编号，追加返回，调用方把它们 push 进 tables 即可。

const TABLE_RE = /<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi;
const TR_RE = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
const TD_RE = /<(td|th)\b([^>]*)>([\s\S]*?)<\/(?:td|th)\s*>/gi;

function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/** 单元格 HTML → 纯文字。先剥标签（实体还在，&lt; 不会被当成标签），再解实体。 */
function cellText(html) {
  return decodeEntities(
    String(html ?? '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, ''),
  ).replace(/\s+/g, ' ').trim();
}

function parseRow(trHtml) {
  const cells = [];
  const re = new RegExp(TD_RE.source, TD_RE.flags);
  let m;
  while ((m = re.exec(trHtml))) {
    const attrs = m[2] || '';
    const colspan = Math.max(1, Number(/colspan\s*=\s*["']?(\d+)/i.exec(attrs)?.[1] || 1));
    const rowspan = Math.max(1, Number(/rowspan\s*=\s*["']?(\d+)/i.exec(attrs)?.[1] || 1));
    cells.push({ text: cellText(m[3]), colspan, rowspan, head: /^th$/i.test(m[1]) });
  }
  return cells;
}

/**
 * 扫描文本里的字面 <table>...</table>，转成结构化表格并把原位替换成 [[TBL:n]]。
 * @param {string} text 摊平后的正文（可能跨行）
 * @param {Array} tables 已有的表格数组（原生 w:tbl / PDF 表格）
 * @returns {{ text: string, tables: Array, count: number }} tables 只含本次新增的表格
 */
export function extractLiteralTables(text, tables = []) {
  const src = String(text ?? '');
  const added = [];
  let out = '';
  let last = 0;
  const re = new RegExp(TABLE_RE.source, TABLE_RE.flags);
  let m;
  while ((m = re.exec(src))) {
    out += src.slice(last, m.index);
    const rows = [];
    const spans = [];
    const cellImages = [];
    let headerRows = 0;
    const trRe = new RegExp(TR_RE.source, TR_RE.flags);
    let tr;
    while ((tr = trRe.exec(m[1]))) {
      const cs = parseRow(tr[1]);
      if (!cs.length) continue;
      rows.push(cs.map((c) => c.text));
      spans.push(cs.map((c) => {
        const cell = {};
        if (c.colspan > 1) cell.colspan = c.colspan;
        if (c.rowspan > 1) cell.rowspan = c.rowspan;
        return cell;
      }));
      cellImages.push(cs.map(() => []));
      // 只认开头连续的全 <th> 行为表头；中间偶发的 th 不当表头，避免错位
      if (headerRows === rows.length - 1 && cs.every((c) => c.head)) headerRows += 1;
    }
    if (rows.length) {
      const idx = (tables?.length ?? 0) + added.length;
      added.push({ rows, spans, cellImages, headerRows });
      out += `\n[[TBL:${idx}]]\n`;
    } else {
      // 没解析出任何行：原样保留，绝不吞内容
      out += m[0];
    }
    last = m.index + m[0].length;
  }
  out += src.slice(last);
  return { text: out.replace(/\n{3,}/g, '\n\n'), tables: added, count: added.length };
}
