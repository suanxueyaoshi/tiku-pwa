import { xmlEsc } from '../esc.js';
// 讲义 → Word（.docx）
// 复用 compose 的 zip 打包器；这里只负责把"块"翻译成 OOXML。
import { makeZip } from '../compose/zip.js';
import { plainify } from '../compose/latex-plain.js';
import { latexToOmml } from '../compose/latex-omml.js';
import { tableXml } from '../compose/docx-media.js';

const enc = new TextEncoder();

function para(rawText, { bold = false, size = 21, align = 'left', after = 60 } = {}) {
  // $...$ → Word 原生公式（不要先 plainify，否则公式会被抹成文字）
  const src2 = String(rawText ?? '');
  let runs2 = '';
  let idx2 = 0;
  const re2 = /\$([^$]+)\$/g;
  let m2;
  while ((m2 = re2.exec(src2))) {
    if (m2.index > idx2) runs2 += textRunXml(src2.slice(idx2, m2.index), { bold, size });
    runs2 += latexToOmml(m2[1]);
    idx2 = m2.index + m2[0].length;
  }
  if (idx2 < src2.length) runs2 += textRunXml(src2.slice(idx2), { bold, size });
  return `<w:p><w:pPr><w:jc w:val="${align}"/><w:spacing w:after="${after}" w:line="360" w:lineRule="auto"/></w:pPr>${runs2 || textRunXml('', { bold, size })}</w:p>`;
}

function textRunXml(text, { bold = false, size = 21 } = {}) {
  return String(text).split('\n').map((line) => `
    <w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>
      <w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体"/></w:rPr>
      <w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r>`).join('<w:br/>');
}



/** blocks + 题目数据 → document.xml */
export function lectureXml(lecture, questions = {}) {
  const body = [];
  body.push(para(lecture.title || '未命名讲义', { bold: true, size: 32, align: 'center', after: 160 }));

  let qNo = 0;
  for (const b of lecture.blocks ?? []) {
    if (b.type === 'heading') {
      body.push(para(b.text || '', { bold: true, size: 26, after: 100 }));
    } else if (b.type === 'text') {
      body.push(para(b.text || '', { size: 21, after: 80 }));
    } else if (b.type === 'material') {
      if (b.title) body.push(para(b.title, { bold: true, size: 22, after: 60 }));
      body.push(para(b.text || '', { size: 21, after: 120 }));
    } else if (b.type === 'question') {
      const q = questions[b.questionId];
      if (!q) { body.push(para('（题目已删除）', { size: 21 })); continue; }
      qNo++;
      body.push(para(`${qNo}. ${q.stem ?? ''}`, { size: 21, after: 40 }));
      for (const o of q.options ?? []) body.push(para(o, { size: 21, after: 20 }));
      if (b.showAnswer) {
        body.push(para(`答案：${q.parts?.[0]?.answer ?? '（无）'}`, { size: 20, after: 20 }));
        if (q.parts?.[0]?.solution) body.push(para(`解析：${q.parts[0].solution}`, { size: 20, after: 60 }));
      }
      body.push(para('', { size: 12, after: 60 }));
    } else if (b.type === 'image') {
      body.push(para(b.caption ? `［图］${b.caption}` : '［此处有板书图，请在原黑板查看］', { size: 20, color: 'gray', after: 60 }));
    } else if (b.type === 'table') {
      if (b.rows?.length) {
        body.push(tableXml(b.rows.map((r) => r.map((c) => plainify(c))), {
          header: true, spans: b.spans, colWidths: b.colWidths, cellStyles: b.cellStyles,
        }));
        body.push(para('', { size: 12, after: 60 }));
      }
    }
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <w:body>
    ${body.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/>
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

export function buildLectureDocx(lecture, questions) {
  return makeZip([
    { name: '[Content_Types].xml', data: enc.encode(CONTENT_TYPES) },
    { name: '_rels/.rels', data: enc.encode(RELS) },
    { name: 'word/document.xml', data: enc.encode(lectureXml(lecture, questions)) },
  ]);
}

export function lectureFileName(lecture) {
  const safe = String(lecture.title || '讲义').replace(/[\\/:*?"<>|]/g, '_');
  return `${safe}.docx`;
}
