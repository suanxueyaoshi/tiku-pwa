// 试卷归档 → Word（.docx）
//
// 为什么要单独一份（不复用 compose/docx.js）：
//   compose 的 docx 是给"自己组的卷"用的，结构是 paper.items + 题库映射；
//   归档这边手里直接就是有序题目数组，还要支持"纯试卷 / 含解析 / 只要答案"三档，
//   以及 A3 横版双栏的版面。硬套会把两边都改乱。
//
// 质量要点（这次专门补的）：
//   · 公式走 OMML（Word 原生公式，双击能改），不是纯文本凑；
//   · 表格是真表格、图片是真图片（不丢题图）；
//   · 选项按长度自适应：短的四项一行、中等两项一行、长的各占一行；
//   · 页脚有「第 X 页 · 共 Y 页」域代码，Word 里会自动更新；
//   · 解析版是**另起一页**，绝不占题目位置；
//   · A3 横版用 w:cols 双栏，不是拿窄表格假装分栏。
import { xmlEsc } from '../esc.js';
import { makeZip } from '../compose/zip.js';
import { latexToOmml } from '../compose/latex-omml.js';
import { plainify } from '../compose/latex-plain.js';
import { imageXml, tableXml } from '../compose/docx-media.js';

const enc = new TextEncoder();
const TYPE = { choice: '选择题', multi: '选择题', judge: '判断题', fill: '填空题', solve: '解答题' };

/** 纸张（twips）：A3 横 / A4 纵 / B4 横 */
const PAGE = {
  a3: { w: 16838, h: 11906, landscape: true, cols: 2, label: 'A3' },
  a4: { w: 11906, h: 16838, landscape: false, cols: 1, label: 'A4' },
  b4: { w: 20636, h: 14570, landscape: true, cols: 2, label: 'B4' },
};

const FONT = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>';

/** 正文 run（可带加粗/字号/颜色） */
function run(text, { bold = false, size = 21, color = '' } = {}) {
  return String(text).split('\n').map((line) => `<w:r><w:rPr>${bold ? '<w:b/>' : ''}${FONT}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>${color ? `<w:color w:val="${color}"/>` : ''}</w:rPr><w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r>`).join('<w:br/>');
}

/** 文本里的公式（$$..$$ / $..$ / \[..\] / \(..\)）→ OMML；其余按普通文字 */
function runs(text, opts = {}) {
  const src = String(text ?? '');
  if (!src) return run('', opts);
  const re = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  let out = '';
  let idx = 0;
  let m;
  while ((m = re.exec(src))) {
    if (m.index > idx) out += run(src.slice(idx, m.index), opts);
    const latex = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    const block = Boolean(m[1] ?? m[3]);
    out += latexToOmml(latex);
    if (block) out += '<w:r><w:br/></w:r>';
    idx = m.index + m[0].length;
  }
  if (idx < src.length) out += run(src.slice(idx), opts);
  return out || run('', opts);
}

function para(text, { bold = false, size = 21, align = 'both', after = 40, before = 0, line = 300, indent = 0, color = '' } = {}) {
  return `<w:p><w:pPr><w:jc w:val="${align}"/><w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="auto"/>${indent ? `<w:ind w:leftChars="${indent}" w:left="${indent * 210}"/>` : ''}</w:pPr>${runs(text, { bold, size, color })}</w:p>`;
}

/** 选项自适应排版：短的一行放得下就并排，别把 A/B/C/D 排成四行浪费纸 */
function optionsParas(options = []) {
  const list = options.filter((o) => String(o ?? '').trim());
  if (!list.length) return '';
  const lens = list.map((o) => String(o).replace(/\$[^$]*\$/g, '……').length);
  const longest = Math.max(...lens);
  if (longest <= 12 && list.length <= 4) {
    return para(list.join('　　'), { indent: 2, after: 30 });
  }
  if (longest <= 24) {
    const rows = [];
    for (let i = 0; i < list.length; i += 2) rows.push(list.slice(i, i + 2).join('　　'));
    return rows.map((r) => para(r, { indent: 2, after: 20 })).join('');
  }
  return list.map((o) => para(o, { indent: 2, after: 20 })).join('');
}

function pageBreak() {
  return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
}

function documentXml({ title, meta, questions, size, withAnswers, answersOnly, blankMm = 0 }, media) {
  const body = [];

  if (!answersOnly) {
    body.push(para(title || '试卷', { bold: true, size: 44, align: 'center', after: 80 }));
    if (meta) body.push(para(meta, { size: 21, align: 'center', after: 120 }));
    body.push(para('注意事项：1.答题前请将姓名、考号填在密封线内。　2.答案写在答题卡指定区域。　3.考试结束后将试卷与答题卡一并交回。', {
      size: 19, align: 'left', after: 160,
    }));

    const groups = new Map();
    let n = 0;
    for (const q of questions) {
      const kind = TYPE[q.type] ?? '解答题';
      if (!groups.has(kind)) groups.set(kind, []);
      groups.get(kind).push({ q, no: ++n });
    }

    for (const [kind, list] of groups) {
      body.push(para(`${kind}（共 ${list.length} 题）`, { bold: true, size: 24, before: 160, after: 60 }));
      for (const { q, no } of list) {
        body.push(para(`${no}. ${q.stem ?? ''}`, { size: 21, after: 20 }));
        // 表格（分布列之类）画成真表格
        for (const tb of q.tables ?? []) {
          if (!tb?.rows?.length) continue;
          body.push(tableXml(tb.rows.map((r) => r.map((c) => plainify(c))), { header: tb.headerRows > 0, spans: tb.spans, colWidths: tb.colWidths }));
          body.push(para('', { size: 12, after: 20 }));
        }
        // 题图：真插进 Word（以前只留文字，图全丢）
        for (const src of q.images ?? []) {
          if (!String(src).startsWith('data:')) continue;
          const mime = String(src).slice(5).split(';')[0] || 'image/png';
          const ext = mime.includes('jpeg') ? 'jpeg' : mime.includes('gif') ? 'gif' : 'png';
          const idx = media.images.length;
          const relId = `rIdImg${idx + 1}`;
          const pic = imageXml({ dataUrl: src, mime, index: idx, relId, name: `image${idx + 1}.${ext}` });
          media.images.push({ ...pic, ext });
          body.push(pic.xml);
        }
        body.push(optionsParas(q.options ?? []));
        // 留白档位：1mm ≈ 56 twips，用空段落的段后距撑出来，不改题目内容
        if (blankMm > 0) body.push(para('', { size: 12, after: Math.round(Number(blankMm) * 56) }));
      }
    }
  }

  if (withAnswers || answersOnly) {
    if (!answersOnly) body.push(pageBreak());
    body.push(para(`${title || '试卷'} · 参考答案与解析`, { bold: true, size: 32, align: 'center', after: 120 }));
    if (meta) body.push(para(meta, { size: 20, align: 'center', after: 160 }));
    questions.forEach((q, i) => {
      const ans = q.parts?.[0]?.answer ?? q.answer ?? '';
      const sol = q.parts?.[0]?.solution ?? q.solution ?? '';
      if (!ans && !sol) {
        body.push(para(`${i + 1}. （未录答案）`, { size: 20, after: 20, color: '999999' }));
        return;
      }
      if (ans) body.push(para(`${i + 1}. 答：${ans}`, { size: 20, after: 10 }));
      if (sol) body.push(para(`${ans ? '　' : `${i + 1}. `}解：${sol}`, { size: 20, after: 40, color: '333333' }));
    });
  }

  const p = PAGE[size] ?? PAGE.a3;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <w:body>
    ${body.join('\n    ')}
    <w:sectPr>
      ${answersOnly ? '' : '<w:headerReference w:type="default" r:id="rIdHdr1"/>'}
      <w:footerReference w:type="default" r:id="rIdFtr1"/>
      <w:pgSz w:w="${p.w}" w:h="${p.h}"${p.landscape ? ' w:orient="landscape"' : ''}/>
      <w:pgMar w:top="680" w:right="680" w:bottom="680" w:left="907" w:header="340" w:footer="340"/>
      <w:cols w:num="${p.cols}"${p.cols === 2 ? ' w:space="425"' : ''}/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

/** 密封线：页眉里一个竖排单元格，靠页边、高度铺满整页 */
function headerXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:tbl>
    <w:tblPr>
      <w:tblpPr w:vertAnchor="page" w:horzAnchor="page" w:tblpX="170" w:tblpY="0"/>
      <w:tblW w:w="680" w:type="dxa"/>
      <w:tblBorders><w:right w:val="dashed" w:sz="6" w:space="0" w:color="AAAAAA"/></w:tblBorders>
      <w:tblLayout w:type="fixed"/>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="680"/></w:tblGrid>
    <w:tr>
      <w:trPr><w:trHeight w:val="15000" w:hRule="atLeast"/></w:trPr>
      <w:tc>
        <w:tcPr><w:tcW w:w="680" w:type="dxa"/><w:textDirection w:val="tbRlV"/><w:vAlign w:val="center"/></w:tcPr>
        <w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0"/></w:pPr>
          <w:r><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/><w:color w:val="888888"/></w:rPr>
            <w:t xml:space="preserve">学校：________　班级：________　姓名：________　考号：________　密 封 线 内 不 要 答 题</w:t></w:r>
        </w:p>
      </w:tc>
    </w:tr>
  </w:tbl>
</w:hdr>`;
}

/** 页脚：第 X 页 · 共 Y 页（PAGE / NUMPAGES 域，Word 打开自动算） */
function footerXml() {
  const r = (t) => `<w:r><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/><w:color w:val="666666"/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`;
  const fld = (instr) => `<w:fldSimple w:instr=" ${instr} "><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0"/></w:pPr>
    ${r('第 ')}${fld('PAGE')}${r(' 页 · 共 ')}${fld('NUMPAGES')}${r(' 页')}
  </w:p>
</w:ftr>`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function contentTypes(images) {
  const defaults = [...new Set(images.map((x) => x.ext))].map((e) => {
    const mime = e === 'jpeg' ? 'image/jpeg' : e === 'gif' ? 'image/gif' : 'image/png';
    return `  <Default Extension="${e}" ContentType="${mime}"/>`;
  }).join('\n');
  return CONTENT_TYPES.replace('</Types>', `${defaults}\n</Types>`);
}

function documentRels(images, withHeader) {
  const rels = images.map((img, i) => `  <Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.${img.ext}"/>`);
  if (withHeader) rels.push('  <Relationship Id="rIdHdr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>');
  rels.push('  <Relationship Id="rIdFtr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels.join('\n')}
</Relationships>`;
}

/**
 * 整卷 → .docx 字节
 * @param {object} o { title, meta, questions, size, withAnswers, answersOnly, blankMm }
 * @returns {Uint8Array}
 */
export function buildArchiveDocx({
  title = '', meta = '', questions = [], size = 'a3', withAnswers = false, answersOnly = false, blankMm = 0,
} = {}) {
  const media = { images: [] };
  const docXml = documentXml({ title, meta, questions, size, withAnswers, answersOnly, blankMm }, media);
  const withHeader = !answersOnly;
  const parts = [
    { name: '[Content_Types].xml', data: enc.encode(contentTypes(media.images)) },
    { name: '_rels/.rels', data: enc.encode(ROOT_RELS) },
    { name: 'word/document.xml', data: enc.encode(docXml) },
    { name: 'word/footer1.xml', data: enc.encode(footerXml()) },
  ];
  if (withHeader) parts.push({ name: 'word/header1.xml', data: enc.encode(headerXml()) });
  parts.push({ name: 'word/_rels/document.xml.rels', data: enc.encode(documentRels(media.images, withHeader)) });
  media.images.forEach((img, i) => {
    parts.push({ name: `word/media/image${i + 1}.${img.ext}`, data: img.data });
  });
  return makeZip(parts);
}

export function archiveDocxName(title, { size = 'a3', withAnswers = false, answersOnly = false } = {}) {
  const safe = String(title || '试卷').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  const tag = answersOnly ? '答案解析' : withAnswers ? '含解析' : '纯试卷';
  const paper = (PAGE[size] ?? PAGE.a3).label;
  return `${safe}-${tag}-${paper}.docx`;
}
