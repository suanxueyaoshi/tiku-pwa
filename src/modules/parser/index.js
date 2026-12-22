// 解析 parser · 批 2：读 .docx
// 纯前端、零依赖：docx 本质是 zip，用项目自己的解压器读出 XML 和图片。
// 已知取舍：OMML 公式不做真正的 LaTeX 转换，只把里面的文字抽出来用 $…$ 包住（不丢内容，但不保证排版）。
import { readZip } from '../migrate/zip-read.js';
import { ommlToLatex } from './omml.js';
import { readOle } from './ole.js';
import { mtefToLatex } from './mtef.js';
import { normalizeLatex } from '../render/normalize.js';
import { vectorPlaceholder } from './wmf.js';
import { drawingToSvg, svgDataUrl, captionNo } from './docml.js';
import { answerHeadStart } from '../importer/answer-split.js';
import { scanDocxRefs, auditDocxObjects, vectorFormulaSignal } from './docx-audit.js';
import { replaceEqFields } from './eq-field.js';
import { decodeSymbolChars } from './symbol-font.js';
import { extractLiteralTables } from './literal-table.js';

export const id = 'parser';
export const label = '解析';
export const batch = 2;

const dec = new TextDecoder('utf-8');

function unescapeXml(s) {
  return String(s ?? '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

/**
 * 找出答案区标题在原始 document.xml 里的偏移。
 * 同一道题的图在 Word 里常画两遍：题干一遍、解析一遍（解析版可能多补一条辅助线/一个点），
 * 图注题号却一模一样。把图标上 section，导入时才知道哪张该进题干、哪张不能串进去。
 * 这里复用 answer-split 的标题判据，避免两边规则漂移；只把 w:t 的内容摊平成文本，
 * 同时记住每个字符来自哪个 XML 位置，不改动后续解析流程。
 */
function answerKeyXmlStart(xml) {
  let text = '';
  const offsets = [];
  const push = (s, at) => { for (const ch of String(s ?? '')) { text += ch; offsets.push(at); } };
  const re = /<w:t(?=[\s/>])(?![^>]*\/>)[^>]*>([\s\S]*?)<\/w:t>|<\/w:p>/g;
  let m;
  while ((m = re.exec(String(xml ?? '')))) {
    if (m[0] === '</w:p>') push('\n', m.index);
    else push(unescapeXml(m[1]), m.index);
  }
  const at = answerHeadStart(text);
  return at >= 0 && offsets[at] != null ? offsets[at] : Infinity;
}

/** Word 自动编号：docx 的题号常常不是文字，而是 numbering.xml 里的列表编号 */
function alphaNum(n, upper = false) {
  let s = '';
  let x = Math.max(1, n);
  while (x > 0) { x -= 1; s = String.fromCharCode(65 + (x % 26)) + s; x = Math.floor(x / 26); }
  return upper ? s : s.toLowerCase();
}
function romanNum(n) {
  const map = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let x = Math.max(1, n);
  let s = '';
  for (const [v, ch] of map) while (x >= v) { s += ch; x -= v; }
  return s;
}
function formatWordNumber(n, fmt = 'decimal') {
  if (fmt === 'lowerLetter') return alphaNum(n);
  if (fmt === 'upperLetter') return alphaNum(n, true);
  if (fmt === 'lowerRoman') return romanNum(n).toLowerCase();
  if (fmt === 'upperRoman') return romanNum(n);
  if (fmt === 'decimalEnclosedCircle' || fmt === 'decimalEnclosedCircleChinese') return String.fromCharCode(0x2460 + Math.max(0, Math.min(19, n - 1)));
  if (fmt === 'decimalEnclosedFullstop') return `${n}．`;
  if (fmt === 'decimalEnclosedParen') return `(${n})`;
  if (fmt === 'chineseCounting' || fmt === 'chineseCountingThousand' || fmt === 'ideographDigital') {
    const d = '零一二三四五六七八九';
    if (n < 10) return d[n];
    if (n < 20) return `十${n % 10 ? d[n % 10] : ''}`;
    if (n < 100) return `${d[Math.floor(n / 10)]}十${n % 10 ? d[n % 10] : ''}`;
    return String(n);
  }
  if (fmt === 'none') return '';
  if (fmt === 'bullet') return '•';
  return String(n);
}

/** 读取 numbering.xml，返回一个“给段落算编号”的函数 */
function createNumberer(xml) {
  if (!xml) return () => '';
  const abstract = new Map();
  for (const m of xml.matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
    const levels = new Map();
    for (const lv of m[2].matchAll(/<w:lvl\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) {
      const start = Number(/<w:start[^>]*w:val="(\d+)"/.exec(lv[2])?.[1] || 1);
      const fmt = /<w:numFmt[^>]*w:val="([^"]+)"/.exec(lv[2])?.[1] || 'decimal';
      const text = /<w:lvlText[^>]*w:val="([^"]*)"/.exec(lv[2])?.[1] ?? '%1.';
      levels.set(Number(lv[1]), { start, fmt, text });
    }
    abstract.set(m[1], levels);
  }
  const nums = new Map();
  for (const m of xml.matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const aid = /<w:abstractNumId[^>]*w:val="(\d+)"/.exec(m[2])?.[1];
    if (aid != null) nums.set(m[1], aid);
  }
  const counters = new Map();
  return (pXml) => {
    const block = /<w:numPr>([\s\S]*?)<\/w:numPr>/.exec(pXml)?.[1];
    if (!block) return '';
    const numId = /<w:numId[^>]*w:val="(\d+)"/.exec(block)?.[1];
    const ilvl = Number(/<w:ilvl[^>]*w:val="(\d+)"/.exec(block)?.[1] || 0);
    if (!numId || numId === '0') return '';
    const levels = abstract.get(nums.get(numId));
    if (!levels) return '';
    const key = `${numId}:${ilvl}`;
    const def = levels.get(ilvl) ?? { start: 1, fmt: 'decimal', text: '%1.' };
    const n = (counters.has(key) ? counters.get(key) : def.start - 1) + 1;
    counters.set(key, n);
    for (const k of [...counters.keys()]) {
      const [id, lv] = k.split(':').map(Number);
      if (id === Number(numId) && lv > ilvl) counters.delete(k);
    }
    const text = def.text.replace(/%(\d+)/g, (_, d) => {
      const l = Number(d) - 1;
      const dd = levels.get(l) ?? { start: 1, fmt: 'decimal' };
      const nn = counters.get(`${numId}:${l}`) ?? dd.start;
      return formatWordNumber(nn, dd.fmt);
    });
    return text ? `${text} ` : '';
  };
}

/** 按标签深度切块：支持表格里再套表格，不会被内层 </w:tbl> 提前截断 */
function balancedBlocks(xml, tag) {
  const src = String(xml ?? '');
  const re = new RegExp(`<${tag}\\b[^>]*?(?:/>|>)|</${tag}>`, 'g');
  const out = [];
  let depth = 0;
  let start = -1;
  let m;
  while ((m = re.exec(src))) {
    const isClose = m[0].startsWith('</');
    const selfClose = m[0].endsWith('/>');
    if (!isClose && !selfClose) {
      if (depth === 0) start = m.index;
      depth += 1;
    } else if (isClose) {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && start >= 0) {
        out.push(src.slice(start, re.lastIndex));
        start = -1;
      }
    }
  }
  return out;
}

const MIME = {  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  bmp: 'image/bmp', webp: 'image/webp', wmf: 'image/x-wmf', emf: 'image/x-emf',
};

/** 从 rels 里读出 rId → media 路径 */
function parseRels(xml) {
  const map = {};
  for (const m of xml.matchAll(/<Relationship[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"[^>]*?\/?>/g)) {
    map[m[1]] = m[2].replace(/^\/?word\//, '');
  }
  for (const m of xml.matchAll(/<Relationship[^>]*?Target="([^"]+)"[^>]*?Id="([^"]+)"/g)) {
    map[m[2]] = m[1].replace(/^\/?word\//, '');
  }
  return map;
}

function toBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

/**
 * 解析 docx。
 * 返回 { text, images: [{ name, mime, dataUrl }] }
 * text 里图片位置用 [[IMG:n]] 占位，n 是 images 的下标。
 */
/**
 * 建「正文里独立题注」的位置索引：XML 偏移 → 题号。
 * 矢量几何图的题注有时不写在图形自己的文本框里，而是作为独立段落放在图后面。
 * 图形内题注缺失时，用它按位置就近兜底，避免图变成挂不上题的孤儿图。
 * 只收 <w:t> 里成对的「（第N题图）」，不碰图形内部文本框（那些由 drawingToSvg 自己读）。
 */
export function buildCaptionIndex(xml) {
  const out = [];
  const re = /<w:t(?:[^>]*)>（第\s*(\d{1,3})\s*题图[^）]*）<\/w:t>/g;
  let m;
  while ((m = re.exec(String(xml ?? '')))) out.push({ at: m.index, no: m[1] });
  return out;
}

/**
 * 图形内没有题注时，按图在 XML 里的位置找最近的正文题注。
 * 优先取图后面的第一条（Word 习惯「图 + 图注」顺序）；图后没有再退而取图前最后一条。
 * @returns {string} 题号，找不到返回 ''
 */
export function captionNear(xmlIndex, drawingAt, drawingLen) {
  if (!Array.isArray(xmlIndex) || !xmlIndex.length) return '';
  const after = xmlIndex.find((c) => c.at >= drawingAt + drawingLen - 1);
  if (after) return after.no;
  const before = [...xmlIndex].reverse().find((c) => c.at + 60 < drawingAt);
  return before ? before.no : '';
}

export async function parseDocx(bytes) {
  const zip = readZip(bytes);
  if (!zip.has('word/document.xml')) throw new Error('这不是 Word 文档（缺 word/document.xml）');

  const docXml = dec.decode(await zip.bytes('word/document.xml'));
  // 答案区之后的矢量图单独标记：它们和图注题号相同的题干图不是一回事。
  const answerAt = answerKeyXmlStart(docXml);
  const answerDrawings = new Set();
  for (const m of docXml.matchAll(/<w:drawing>[\s\S]*?<\/w:drawing>/g)) {
    if (m.index >= answerAt) answerDrawings.add(m[0]);
  }
  const rels = zip.has('word/_rels/document.xml.rels')
    ? parseRels(dec.decode(await zip.bytes('word/_rels/document.xml.rels')))
    : {};
  const numberer = createNumberer(
    zip.has('word/numbering.xml') ? dec.decode(await zip.bytes('word/numbering.xml')) : '',
  );

  // 对象对账用：吃了什么、故意没吃什么（见 docx-audit.js）
  const claimedPaths = new Set();
  const exemptPaths = new Set();

  // 页眉页脚里的图（学校 logo、装饰线）本来就不属于任何题，不该算「漏图」。
  // header/footer 各有自己的 rels，rId 编号和 document.xml 不共享，必须分开解析。
  for (const name of zip.names) {
    if (!/^word\/_rels\/(header|footer)\d*\.xml\.rels$/.test(name)) continue;
    try {
      for (const p of Object.values(parseRels(dec.decode(await zip.bytes(name))))) exemptPaths.add(p);
    } catch { /* 坏 rels 不影响正文 */ }
  }

  const images = [];
  const indexByPath = new Map();

  const registerImage = async (rid, kind = 'image') => {
    const path = rels[rid];
    if (!path) return null;
    const key = kind + ':' + path;
    if (indexByPath.has(key)) return indexByPath.get(key);
    if (!zip.has(`word/${path}`)) return null;
    claimedPaths.add(path);

    const ext = (path.split('.').pop() || '').toLowerCase();
    const raw = await zip.bytes(`word/${path}`);
    let dataUrl = `data:${MIME[ext] ?? 'application/octet-stream'};base64,${toBase64(raw)}`;
    let mime = MIME[ext] ?? 'application/octet-stream';
    if (ext === 'wmf' || ext === 'emf') {
      dataUrl = vectorPlaceholder(ext);
      mime = 'image/svg+xml';
    }
    const idx = images.length;
    images.push({
      name: path.split('/').pop(),
      kind,                                   // 'image' = 普通插图；'formula' = MathType 公式的预览图
      mime,
      dataUrl,
    });
    indexByPath.set(key, idx);
    return idx;
  };

  // 矢量几何图（Word 绘图工具画的，不是位图）：转成 SVG 登记成一张图。
  // 同一张图 Word 常写两遍（题干一次、解析一次），按内容去重，别重复占版面。
  const figureBySvg = new Map();
  let figureCount = 0;
  let figureFailed = 0;
  const registerFigure = (svg, no = '', section = 'question') => {
    const key = String(svg ?? '');
    if (!key) return null;
    if (figureBySvg.has(key)) {
      const old = images[figureBySvg.get(key)];
      // 同一张图常先出现在题干（没写题注）、后在解析里写「（第N题图）」。
      // 去重归去重，题号要补全，题干区身份也要留住——否则这图谁都挂不上。
      if (old && no && !old.no) old.no = no;
      if (old && section === 'question' && old.section === 'answer') old.section = 'question';
      return figureBySvg.get(key);
    }
    const idx = images.length;
    images.push({
      name: `figure-${figureCount + 1}.svg`,
      kind: 'figure',                          // 'figure' = 矢量几何图还原
      mime: 'image/svg+xml',
      dataUrl: svgDataUrl(svg),
      // 浮动图形的段落位置不可靠（Word 把 anchor 堆在一起），按图注「（第N题图）」归属
      no: String(no ?? ''),
      section,                                   // 'question' | 'answer'，同题号两张图时靠它分胜负
    });
    figureBySvg.set(key, idx);
    figureCount += 1;
    return idx;
  };

  // 先把公式统一转成 $...$，再做表格/段落处理。
  // 这样表格单元格里的公式不会丢（以前先抽表格，公式直接消失）。
  let formulaCount = 0;
  let formulaDecoded = 0;
  async function convertFormulas(xml) {
    const re = /<w:object[\s\S]*?<\/w:object>|<m:oMath[\s\S]*?<\/m:oMath>/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(xml))) {
      out += xml.slice(last, m.index);
      const block = m[0];
      if (block.startsWith('<w:object')) {
        const rid = /<o:OLEObject[^>]*?r:id="([^"]+)"/.exec(block)?.[1];
        let latex = '';
        if (rid) {
          const path = rels[rid];
          if (path && zip.has(`word/${path}`)) {
            // 读了就算消费：解不开也已经用〔公式〕占位，这是「认了但没读懂」，不是「漏了」
            claimedPaths.add(path);
            try {
              const ole = readOle(await zip.bytes(`word/${path}`));
              if (ole.has('Equation Native')) latex = mtefToLatex(ole.get('Equation Native'));
            } catch { /* 解不开就走占位 */ }
          }
        }
        latex = normalizeLatex(latex);
        const imgRid = /<v:imagedata[^>]*?r:id="([^"]+)"/.exec(block)?.[1];
        let previewIdx = null;
        if (!latex) {
          if (imgRid) previewIdx = await registerImage(imgRid, 'formula');
        } else if (imgRid && rels[imgRid]) {
          // 本体已经变成 $...$，这张预览图是**故意**不用的：记豁免，别在对账里报成漏图
          exemptPaths.add(rels[imgRid]);
        }
        const safe = latex.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        if (latex) { formulaDecoded++; out += `<w:t>$${safe}$</w:t>`; }
        else {
          formulaCount++;
          out += `<w:t>〔公式〕${previewIdx === null ? '' : `[[IMG:${previewIdx}]]`}</w:t>`;
        }
      } else {
        const latex = normalizeLatex(ommlToLatex(block));
        if (latex) {
          const safe = latex.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          formulaDecoded++;
          out += `<w:t>$${safe}$</w:t>`;
        } else {
          formulaCount++;
          out += '<w:t>〔公式〕</w:t>';
        }
      }
      last = m.index + block.length;
    }
    out += xml.slice(last);
    return out;
  }

  // 表格要单独处理：Word 的表格里每个单元格都是一个 <w:p>，
  // 直接按 </w:p> 切会把一张表切成十几行文字（分布列题就是这么坏的）。
  const tables = [];
  async function parseTable(whole) {
    const parsedRows = [];
    let headerRows = 0;
    for (const trXml of balancedBlocks(whole, 'w:tr')) {
      const isHeader = /<w:tblHeader\b/.test(trXml);
      const cells = [];
      for (const tcXml of balancedBlocks(trXml, 'w:tc')) {
        const xml = tcXml;
        const pieces = [];
        const imgs = [];
        const cellRe = /<a:blip[^>]*?r:embed="([^"]+)"[^>]*?\/?>|<v:imagedata[^>]*?r:id="([^"]+)"[^>]*?\/?>|<w:t(?=[\s/>])(?![^>]*\/>)[^>]*>([\s\S]*?)<\/w:t>|<\/w:p>/g;
        let m;
        while ((m = cellRe.exec(xml))) {
          if (m[1] || m[2]) {
            const idx = await registerImage(m[1] || m[2], 'image');
            if (idx !== null && images[idx]) imgs.push(images[idx].dataUrl);
          } else if (m[3] !== undefined) {
            pieces.push(unescapeXml(m[3]));
          } else if (m[0] === '</w:p>') {
            pieces.push('\n');
          }
        }
        let text = pieces.join('').replace(/\n{3,}/g, '\n\n').trim();
        for (const mk of [...text.matchAll(/\[\[IMG:(\d+)\]\]/g)]) {
          const img = images[Number(mk[1])];
          if (img?.dataUrl) imgs.push(img.dataUrl);
        }
        text = text.replace(/\[\[IMG:\d+\]\]/g, '');
        const span = Number(/<w:gridSpan[^>]*w:val="(\d+)"/.exec(xml)?.[1] || 1);
        const vmerge = /<w:vMerge[^>]*w:val="restart"/.test(xml) ? 'start'
          : (/<w:vMerge/.test(xml) ? 'continue' : '');
        cells.push({ text, images: imgs, colspan: Math.max(1, span), vmerge });
      }
      if (!cells.some((c) => c.text || c.images.length || c.colspan > 1 || c.vmerge)) continue;
      if (isHeader && headerRows === parsedRows.length) headerRows += 1;
      parsedRows.push({
        cells,
        spans: cells.map((c) => ({ colspan: c.colspan, skip: c.vmerge === 'continue' })),
      });
    }
    if (!parsedRows.length) return '';
    const spans = parsedRows.map((r) => r.spans);
    for (let ri = 0; ri < spans.length; ri += 1) {
      for (let ci = 0; ci < (spans[ri] ?? []).length; ci += 1) {
        if (!spans[ri][ci]?.skip && parsedRows[ri].cells[ci]?.vmerge === 'start') {
          let rowspan = 1;
          for (let rj = ri + 1; rj < spans.length; rj += 1) {
            if (!spans[rj]?.[ci]?.skip) break;
            rowspan += 1;
          }
          if (rowspan > 1) spans[ri][ci].rowspan = rowspan;
        }
      }
    }
    tables.push({
      rows: parsedRows.map((r) => r.cells.map((c) => c.text)),
      spans,
      cellImages: parsedRows.map((r) => r.cells.map((c) => c.images)),
      headerRows,
    });
    return `<w:p><w:t>[[TBL:${tables.length - 1}]]</w:t></w:p>`;
  }
  let withTables = await convertFormulas(docXml);
  // 老式 EQ 域（`eq \f(\r(x),x-3)`）→ LaTeX。必须在**切段落之前**做：
  // 域代码在 `<w:instrText>` 里，而下面的取文字逻辑只认 `<w:t>`，
  // 不先转就整段丢掉——老师看到的就是「函数f (x)＝ 的定义域是」这种断句。
  // 实测 2023 山东春考数学：151 个 eq 域全部还原（含 run 上的上标下标）。
  let eqFields = 0;
  withTables = replaceEqFields(withTables, { onFormula: () => { eqFields += 1; } });
  {
    const out = [];
    let last = 0;
    for (const block of balancedBlocks(withTables, 'w:tbl')) {
      const at = withTables.indexOf(block, last);
      if (at < 0) continue;
      out.push(withTables.slice(last, at));
      out.push(await parseTable(block));
      last = at + block.length;
    }
    out.push(withTables.slice(last));
    withTables = out.join('');
  }

  // 矢量图 / 浮动图必须先整块取出来再切段落：
  // <w:drawing> 里的文本框（wps:txbx）本身带 <w:p>，按 </w:p> 切会把 drawing
  // 从中间切成两半，正则再也匹配不到——图就这么整卷消失。
  {
    const out = [];
    let last = 0;
    // 题注索引必须建在 withTables 上：表格提取会改写文本，用 docXml 的偏移会错位，
    // 兜底时会取到相邻题的题注（实测解析区把 28 题的图错挂成 27）。
    const captionIndex = buildCaptionIndex(withTables);
    const re = /<w:drawing>[\s\S]*?<\/w:drawing>/g;
    let m;
    while ((m = re.exec(withTables))) {
      out.push(withTables.slice(last, m.index));
      const block = m[0];
      if (/<wps:wsp\b/.test(block)) {
        const r = drawingToSvg(block);
        // 题注三级取：① 图形自己的文本框（最可靠，跟着图走）；
        // ② 图形所在位置就近的正文独立题注（图形内没写题注时的兜底）；
        // ③ 实在没有就空着，宁可留孤儿图交人工，也不瞎猜题号。
        const no = (r && captionNo(r.caption)) || captionNear(captionIndex, m.index, block.length);
        const section = answerDrawings.has(block) ? 'answer' : 'question';
        const idx = r ? registerFigure(r.svg, no, section) : null;
        // 有题注：按图注题号挂（浮动 anchor 的排版位置不可靠，不按坐标猜）。
        // 没题注：只在正文里留 [[FIG:n]] 位置标记，等按题号切完题再归到那一题。
        if (idx === null) { figureFailed += 1; out.push('<w:t>〔图〕</w:t>'); }
        else if (!no && section === 'question') out.push(`<w:t>[[FIG:${idx}]]</w:t>`);
      } else {
        const rid = /<a:blip[^>]*?r:embed="([^"]+)"/.exec(block)?.[1];
        const idx = rid ? await registerImage(rid, 'image') : null;
        if (idx !== null) out.push(`<w:t>[[IMG:${idx}]]</w:t>`);
      }
      last = m.index + block.length;
    }
    out.push(withTables.slice(last));
    withTables = out.join('');
  }

  const paragraphs = withTables.split(/<\/w:p>/);
  const lines = [];

  for (const p of paragraphs) {
    /**
     * Word 里 x² 常是 "x" + "2（上标）"，以前只读 w:t → 变成 "x2"，公式就错了。
     * 只动"带 vertAlign 的 run"，而且**段落里有图片/公式对象就整段跳过**——
     * 重建 run 会把图片弄丢（真卷第 11 题就是这么丢的）。
     */
    function markSupSub(xml) {
      if (/<a:blip|<v:imagedata|<w:drawing/.test(xml)) return xml;
      return xml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (whole) => {
        const head = /^(<w:r(?:\s[^>]*)?>)([\s\S]*)(<\/w:r>)$/.exec(whole);
        if (!head) return whole;
        const inner = head[2];
        const vert = /<w:vertAlign[^>]*w:val="(superscript|subscript)"[^>]*\/>/.exec(inner)?.[1];
        if (!vert) return whole;
        const mark = vert === 'superscript' ? '^' : '_';
        const patched = inner.replace(
          /(<w:t(?=[\s/>])(?![^>]*\/>)[^>]*>)([\s\S]*?)(<\/w:t>)/g,
          (mm, open, text, close) => (text ? `${open}${mark}{${text}}${close}` : mm),
        );
        return head[1] + patched + head[3];
      });
    }

    const pieces = [];
    // Word 显式分页符（w:br type=page）计入原文页标记，供切题和校对页回查。
    let docxPage = 1;
    // 三个坑：
    //  ① <w:tabs>、<w:tab> 也以 <w:t 开头 —— 必须要求 w:t 后面紧跟空格 / > / /，否则会截错
    //  ② <w:t/>（自闭合空文本）不能进"成对匹配"，否则会把后面的 XML 一起吞掉
    //  ③ MathType 公式是 OLE 对象（<w:object><v:imagedata r:id=…/>），正文里没有任何文字
    const re = /<w:drawing>([\s\S]*?)<\/w:drawing>|<a:blip[^>]*?r:embed="([^"]+)"[^>]*?\/?>|<v:imagedata[^>]*?r:id="([^"]+)"[^>]*?\/?>|<w:t(?=[\s/>])(?![^>]*\/>)[^>]*>([\s\S]*?)<\/w:t>|<w:sym[^>]*?w:char="([^"]+)"[^>]*?\/>|(<w:br(?=[\s/>])[^>]*?\/>)/g;
    const withSupSub = markSupSub(p);
    let m;
    while ((m = re.exec(withSupSub))) {
      if (m[1] !== undefined) {
        // Word 矢量图形（几何图）：DrawingML 形状转 SVG，就地留占位 →
        // 切题时自然落在这一题的段落里，不用另做「按题号归属」。
        const block = `<w:drawing>${m[1]}</w:drawing>`;
        if (/<wps:wsp\b/.test(block)) {
          const r = drawingToSvg(block);
          // 兜底分支：正常 wsp 图在前面的整块扫描里已处理。这里优先用图形内题注，
          // 没有就用最近一次兜底题注，尽量不让题号空着。
          const no = (r && captionNo(r.caption)) || '';
          const section = answerDrawings.has(block) ? 'answer' : 'question';
          const idx = r ? registerFigure(r.svg, no, section) : null;
          if (idx !== null) pieces.push(no || section === 'answer' ? `[[IMG:${idx}]]` : `[[FIG:${idx}]]`);
          else { figureFailed += 1; pieces.push('〔图〕'); }
        } else {
          const rid = /<a:blip[^>]*?r:embed="([^"]+)"/.exec(block)?.[1];
          const idx = rid ? await registerImage(rid, 'image') : null;
          if (idx !== null) pieces.push(`[[IMG:${idx}]]`);
        }
      } else if (m[2]) {
        const idx = await registerImage(m[2], 'image');
        if (idx !== null) pieces.push(`[[IMG:${idx}]]`);
      } else if (m[3]) {
        // 公式对象：登记它的预览图，正文里留 〔公式〕 占位，不假装读到了内容
        const idx = await registerImage(m[3], 'formula');
        formulaCount++;
        pieces.push('〔公式〕');
        if (idx === null) pieces.pop(), pieces.push('〔公式〕');
      } else if (m[4] !== undefined) {
        pieces.push(unescapeXml(m[4]));
      } else if (m[5]) {
        // `<w:sym w:font="Symbol" w:char="F0CE"/>` —— Symbol 字体里的 ∈、√、α 这类。
        // 码位是 F0xx，正好是 symbol-font.js 那张表覆盖的私用区，翻回真字符。
        const code = parseInt(String(m[5]), 16);
        if (Number.isFinite(code)) {
          const ch = decodeSymbolChars(String.fromCharCode(code));
          if (ch && !/[\uE000-\uF8FF]/.test(ch)) pieces.push(ch);
        }
      } else if (m[6]) {
        if (/w:type=["']page["']/.test(m[6])) {
          docxPage += 1;
          pieces.push(`\n[[PAGE:${docxPage}]]\n`);
        } else pieces.push('\n');
      } else {
        pieces.push('\n');
      }
    }

    const line = pieces.join('').replace(/\n+/g, '\n').replace(/(?:〔公式〕\s*){2,}/g, '〔公式〕').trim();
    if (line) lines.push(numberer(p) + line);
  }

  // 字面 HTML 表格：网页复制的题目，表格常以 `<table>...</table>` 源码当文字躺在正文里
  //（2021 山东春考数学第 10 题的 x/y 对应值表就是）。摊平后整串泄进题干。
  // 转成 [[TBL:n]] + 结构化表格，下标接在原生 w:tbl 之后，走同一条渲染链。
  // 必须在这里（lines 生成完、切题之前）做，否则切题会把它切成散行。
  {
    const flat = lines.join('\n');
    const lit = extractLiteralTables(flat, tables);
    if (lit.count) {
      tables.push(...lit.tables);
      lines.length = 0;
      lines.push(...lit.text.split('\n'));
    }
  }

  // 第 1 批（替代渲页面图）：文档引用了几张图/几个公式对象，解析器吃进去几个，对一次账。
  // 用**原始** docXml：convertFormulas 之后 w:object 已经变成 w:t，公式对象就数不到了。
  const docxRefs = scanDocxRefs(docXml);
  const brokenRelationships = docxRefs.filter((r) => !rels[r.rid] || !zip.has(`word/${rels[r.rid]}`));
  const audit = auditDocxObjects({
    refs: docxRefs,
    rels,
    claimed: claimedPaths,
    exempt: exemptPaths,
    exists: (p) => zip.has(`word/${p}`),
    mediaFiles: zip.names
      .filter((n) => n.startsWith('word/media/') && !n.endsWith('/'))   // zip 里还有目录条目 media/
      .map((n) => n.slice('word/'.length)),
  });

  // 公式是不是「画」出来的：这类卷的文字层里一个公式都没有（2023 山东春考数学就是），
  // 解析器无论怎么改都拿不回来，只能请老师另存 PDF 再导。判据见 docx-audit.js。
  const formulaSignal = vectorFormulaSignal(docXml, lines.join('\n'));

  return {
    text: lines.join('\n'),
    images,
    tables,
    // 矢量几何图（按图注题号归属）：importer 建草稿时挂到对应题目。
    // section 必须带上：同题号的题干图/解析图靠它区分，否则解析补画的辅助点会串进题干。
    figures: images.filter((x) => x.kind === 'figure').map((x) => ({ no: x.no ?? '', section: x.section ?? 'question', dataUrl: x.dataUrl })),
    figureCount,
    figureFailed,
    formulaDecoded: formulaDecoded + eqFields,             // 已转成 LaTeX 的公式数（OLE 解出 + EQ 域）
    eqFields,                                              // 其中来自老式 EQ 域的几个
    formulaCount: formulaCount + formulaDecoded + eqFields, // 公式总数（OLE 占位 + OLE 解出 + EQ 域）
    formulaFailed: formulaCount,                           // 仍是〔公式〕占位的
    formulaImages: images.filter((x) => x.kind === 'formula').length,
    audit,                                                 // 对象对账（图/公式有没有漏）
    brokenRelationships,                                   // rId 缺失或目标文件断链，供导入报告提示
    // 公式是不是「画」出来的（这类卷文字层里没有公式，只能另存 PDF 再导）
    formulaSignal,
  };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
