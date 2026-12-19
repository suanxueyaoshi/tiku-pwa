import { xmlEsc } from '../esc.js';
// 把"卷子结构"变成 .docx（Word 能直接打开）。
// 公式：LaTeX → 可读文本（latex-plain）；表格 → 真表格；图片 → 真图片（docx-media）。
import { makeZip } from './zip.js';
import { plainify } from './latex-plain.js';
import { imageXml, tableXml } from './docx-media.js';
import { latexToOmml } from './latex-omml.js';
import { pageTwips } from './layout.js';

const enc = new TextEncoder();


/** 文字 run（带字号/加粗） */
function textRunXml(text, { bold, size }) {
  return String(text).split('\n').map((line) => `
    <w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>
      <w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体"/></w:rPr>
      <w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r>`).join('<w:br/>');
}

/**
 * 一段文字 → w:p。
 * $...$ 里的公式转成 **Word 原生公式（OMML）**，双击能编辑；
 * 其余文字按普通 run 排。转不出来的公式自动退回纯文本，不会吐坏 XML。
 */
function para(rawText, { bold = false, size = 21, align = 'left', spacingAfter = 60, indent = 0 } = {}) {
  const src = String(rawText ?? '');
  const opts = { bold, size };
  let runs = '';
  let idx = 0;
  const re = /\$([^$]+)\$/g;
  let m;
  while ((m = re.exec(src))) {
    if (m.index > idx) runs += textRunXml(src.slice(idx, m.index), opts);
    runs += latexToOmml(m[1]);
    idx = m.index + m[0].length;
  }
  if (idx < src.length) runs += textRunXml(src.slice(idx), opts);
  if (!runs) runs = textRunXml('', opts);

  const ind = indent ? `<w:ind w:left="${indent}" w:right="${indent}"/>` : '';
  return `<w:p><w:pPr>${ind}<w:jc w:val="${align}"/><w:spacing w:after="${spacingAfter}" w:line="360" w:lineRule="auto"/></w:pPr>${runs}</w:p>`;
}

function pageBreak() {
  return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
}

function documentXml(paper, questions, materials = {}, media = { images: [] }) {
  const body = [];

  const h = paper.header ?? {};
  const groups = new Map();
  for (const item of paper.items ?? []) {
    const g = item.group || '试题';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(item);
  }

  // answersOnly（只要答案解析）：正文一个字都不印，直接从答案开始
  if (!paper.answersOnly) {
    // 卷头：学校（小字居中）→ 标题 → 时间/满分 → 姓名班级考号 → 密封线
    if (h.school) body.push(para(h.school, { size: 24, align: 'center', spacingAfter: 60 }));
    const title = [h.grade, h.className, h.examName].filter(Boolean).join(' ') || paper.title || '试卷';
    body.push(para(title, { bold: true, size: 32, align: 'center', spacingAfter: 120 }));

    const meta = [
      h.subject ? `${h.subject}试卷` : '',
      h.duration ? `时间：${h.duration} 分钟` : '',
      h.totalScore ? `满分：${h.totalScore} 分` : '',
    ].filter(Boolean).join('　　');
    if (meta) body.push(para(meta, { size: 21, align: 'center', spacingAfter: 120 }));
    if (h.byline) body.push(para(h.byline, { size: 21, align: 'center', spacingAfter: 120 }));
    if (h.sealLine) body.push(para('——————— 密 封 线 ———————', { size: 18, align: 'center', spacingAfter: 240 }));

    let n = 0;
    const printedMaterials = new Set();
    for (const [group, items] of groups) {
      body.push(para(group, { bold: true, size: 24, spacingAfter: 80 }));
      for (const item of items) {
        n++;
        const q = questions[item.questionId];
        if (!q) { body.push(para(`${n}. （题目已删除）`, { size: 21 })); continue; }

        // 材料题：同一篇材料只印一次，小题跟在后面
        if (q.materialId && !printedMaterials.has(q.materialId)) {
          printedMaterials.add(q.materialId);
          const mat = materials[q.materialId];
          if (mat?.body) {
            body.push(para(mat.title || '阅读材料', { bold: true, size: 22, spacingAfter: 60 }));
            body.push(para(mat.body, { size: 21, spacingAfter: 120 }));
          }
        }

        // P1-4 原图卷：有原页裁图就只印原图 + 题号，不印重排文字（保真）。
        // 没原页凭证的题（Word / 粘贴）照旧走文字，绝不印一张空白卷。
        const hasCrop = typeof q.sourceCrop === 'string' && q.sourceCrop.startsWith('data:');
        const originalOnly = paper.renderMode === 'original' && paper.renderText === false && hasCrop;
        body.push(para(originalOnly ? `${n}.　(${item.score ?? 5} 分)` : `${n}. ${q.stem ?? ''}　(${item.score ?? 5} 分)`, { size: 21, spacingAfter: 40 }));

        // 表格（分布列之类）：画成真表格，别用文字凑
        if (!originalOnly) for (const tb of q.tables ?? []) {
          if (!tb?.rows?.length) continue;
          body.push(tableXml(tb.rows.map((r) => r.map((c) => plainify(c))), {
            header: true, spans: tb.spans, colWidths: tb.colWidths, cellStyles: tb.cellStyles,
          }));
          body.push(para('', { size: 10, spacingAfter: 40 }));
        }

        // 图片：真插进 Word（之前只有文字，题图全丢）
        if (!originalOnly) for (const src of q.images ?? []) {
          if (!src || !String(src).startsWith('data:')) continue;
          const mime = String(src).slice(5).split(';')[0] || 'image/png';
          const ext = mime.includes('jpeg') ? 'jpeg' : mime.includes('gif') ? 'gif' : 'png';
          const idx = media.images.length;
          const relId = `rIdImg${idx + 1}`;
          const pic = imageXml({ dataUrl: src, mime, index: idx, relId, name: `image${idx + 1}.${ext}` });
          media.images.push({ ...pic, ext });
          body.push(pic.xml);
        }

        // 原件保真：有原页裁图时一起放进 Word，避免只导出重排文字。
        if (hasCrop) {
          const mime = String(q.sourceCrop).slice(5).split(';')[0] || 'image/png';
          const ext = mime.includes('jpeg') ? 'jpeg' : 'png';
          const idx = media.images.length;
          const relId = `rIdImg${idx + 1}`;
          const pic = imageXml({ dataUrl: q.sourceCrop, mime, index: idx, relId, name: `source${idx + 1}.${ext}` });
          media.images.push({ ...pic, ext });
          body.push(pic.xml);
        }

        if (!originalOnly) for (const opt of q.options ?? []) body.push(para(opt, { size: 21, spacingAfter: 20 }));
        // 答题空：每题后留几行空白（解答题用）
        for (let k = 0; k < (paper.layout?.answerSpace ?? 0); k++) body.push(para('', { size: 21, spacingAfter: 40 }));
        if (!originalOnly) for (const part of (q.parts ?? []).slice(1)) {
          if (part.stem) body.push(para(`${part.no ?? ''} ${part.stem}`, { size: 21, spacingAfter: 20 }));
        }
        // 教师卷：解析跟在每题后面（用户 2026-11-21 拍板第二批做）。
        // 不用卷末答案页，也不占下一题的位置——老师讲题时视线不用来回跳。
        // 原图卷只印原卷那一块，不印重排解析。
        if (paper.inlineAnswers && !originalOnly) {
          const ans = q.parts?.[0]?.answer ?? q.answer ?? '';
          const sol = q.parts?.[0]?.solution ?? q.solution ?? '';
          if (ans) body.push(para(`【答】${ans}`, { size: 18, spacingAfter: 20, indent: 240 }));
          if (sol) body.push(para(`【解】${sol}`, { size: 18, spacingAfter: 60, indent: 240 }));
          if (!ans && !sol) body.push(para('【答】（未录答案）', { size: 18, spacingAfter: 40, indent: 240 }));
        }
      }
    }
  }

  // 答案与解析：**另起一页**放卷末，绝不占题目位置（用户 2026-11-20 定稿）。
  // 教师卷（inlineAnswers）已经在每题后印过，这里不再重复印一遍。
  if (paper.answersOnly || (paper.withAnswers && !paper.inlineAnswers)) {
    if (!paper.answersOnly) body.push(pageBreak());
    body.push(para(paper.answersOnly ? '参考答案与解析' : '参考答案与解析（卷末另起）', { bold: true, size: 24, spacingAfter: 80 }));
    let i = 0;
    for (const item of paper.items ?? []) {
      i += 1;
      const q = questions[item.questionId];
      if (!q) { body.push(para(`${i}. （题目已删除）`, { size: 21, spacingAfter: 20 })); continue; }
      const ans = q.parts?.[0]?.answer ?? q.answer ?? '';
      const sol = q.parts?.[0]?.solution ?? q.solution ?? '';
      if (!ans && !sol) { body.push(para(`${i}. （未录答案）`, { size: 21, spacingAfter: 20 })); continue; }
      if (ans) body.push(para(`${i}. 答：${ans}`, { size: 21, spacingAfter: 20 }));
      if (sol) body.push(para(`${ans ? '　' : `${i}. `}解：${sol}`, { size: 21, spacingAfter: 40 }));
    }
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <w:body>
    ${body.join('\n    ')}
    <w:sectPr>
      ${paper.header?.sealLine && !paper.answersOnly ? '<w:headerReference w:type="default" r:id="rIdHdr1"/>' : ''}
      <w:pgSz w:w="${pageTwips(paper.layout).w}" w:h="${pageTwips(paper.layout).h}"${paper.layout?.orientation === 'landscape' ? ' w:orient="landscape"' : ''}/>
      <w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/>
      ${paper.layout?.columns === 2 ? '<w:cols w:num="2" w:space="425"/>' : '<w:cols w:num="1"/>'}
    </w:sectPr>
  </w:body>
</w:document>`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function headerXml(paper) {
  const h = paper.header ?? {};
  const text = String(h.sealText ?? '密封线内不要答题');
  const esc2 = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const side = h.sealSide === 'right' ? 'right' : 'left';
  const borders = side === 'right'
    ? '<w:left w:val="dashed" w:sz="6" w:space="0" w:color="AAAAAA"/>'
    : '<w:right w:val="dashed" w:sz="6" w:space="0" w:color="AAAAAA"/>';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>
  <w:tbl>
    <w:tblPr>
      ${side === 'right'
        ? `<w:tblpPr w:vertAnchor="page" w:horzAnchor="page" w:tblpXSpec="right" w:tblpY="0"/>`
        : `<w:tblpPr w:vertAnchor="page" w:horzAnchor="page" w:tblpX="${Math.round((Number(h.sealOffset) || 0) * 56.6929)}" w:tblpY="0"/>`}
      <w:tblW w:w="760" w:type="dxa"/>
      <w:tblBorders>${borders}</w:tblBorders>
      <w:tblLayout w:type="fixed"/>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="760"/></w:tblGrid>
    <w:tr>
      <w:trPr><w:trHeight w:val="15000" w:hRule="atLeast"/></w:trPr>
      <w:tc>
        <w:tcPr>
          <w:tcW w:w="760" w:type="dxa"/>
          <w:textDirection w:val="tbRlV"/>
          <w:vAlign w:val="center"/>
        </w:tcPr>
        <w:p>
          <w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0"/></w:pPr>
          <w:r><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/><w:color w:val="888888"/></w:rPr><w:t xml:space="preserve">${esc2(text)}</w:t></w:r>
        </w:p>
      </w:tc>
    </w:tr>
  </w:tbl>
</w:hdr>`;
}

/** paper + {questionId: question} → .docx 字节（含表格与图片） */
export function buildDocx(paper, questions, materials = {}) {
  const media = { images: [] };
  const docXml = documentXml(paper, questions, materials, media);

  const hasSeal = Boolean(paper.header?.sealLine && !paper.answersOnly);   // 只要答案的版本不印密封线
  const parts = [
    { name: '[Content_Types].xml', data: enc.encode(contentTypes(media.images, hasSeal)) },
    { name: '_rels/.rels', data: enc.encode(RELS) },
    { name: 'word/document.xml', data: enc.encode(docXml) },
  ];

  if (hasSeal) parts.push({ name: 'word/header1.xml', data: enc.encode(headerXml(paper)) });

  if (media.images.length || hasSeal) {
    parts.push({ name: 'word/_rels/document.xml.rels', data: enc.encode(documentRels(media.images, hasSeal)) });
  }
  media.images.forEach((img, i) => {
    parts.push({ name: `word/media/image${i + 1}.${img.ext}`, data: img.data });
  });

  return makeZip(parts);
}

function contentTypes(images, hasSeal = false) {
  const exts = [...new Set(images.map((x) => x.ext))];
  const defaults = exts.map((e) => {
    const mime = e === 'jpeg' ? 'image/jpeg' : e === 'gif' ? 'image/gif' : 'image/png';
    return `  <Default Extension="${e}" ContentType="${mime}"/>`;
  }).join('\n');
  const hdr = hasSeal
    ? '  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
    : '';
  return CONTENT_TYPES.replace('</Types>', `${defaults}\n${hdr}\n</Types>`);
}

function documentRels(images, hasSeal = false) {
  const hdrRel = hasSeal
    ? '  <Relationship Id="rIdHdr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
    : '';
  const rels = images.map((img, i) => `  <Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.${img.ext}"/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${hdrRel}
${rels}
</Relationships>`;
}

