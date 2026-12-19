import { xmlEsc } from '../esc.js';
// 生成"按模板出卷"的 Word 模板：老师照着填，我们就能 100% 读进来。
import { makeZip } from '../compose/zip.js';

const enc = new TextEncoder();

/** 一段文字 → <w:p>（支持粗体和字号） */
function para(text, { bold = false, size = 22, color = null, spaceAfter = 120 } = {}) {
  const rPr = [
    '<w:rPr>',
    `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`,
    bold ? '<w:b/>' : '',
    color ? `<w:color w:val="${color}"/>` : '',
    '<w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体" w:hAnsi="Times New Roman"/>',
    '</w:rPr>',
  ].join('');
  return `<w:p><w:pPr><w:spacing w:after="${spaceAfter}"/></w:pPr><w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`;
}

/**
 * 生成模板 docx。
 * @returns {Promise<Uint8Array>}
 */
export async function buildTemplateDocx() {
  const body = [
    para('提库 · 题目录入模板', { bold: true, size: 36, spaceAfter: 200 }),
    para('照着下面的格式写，导入时不用识别、不花钱，也不会认错。', { size: 20, color: '555555', spaceAfter: 240 }),

    para('一、每题这样写（题号 + 题干，一行一题）', { bold: true, size: 24 }),
    para('1. 已知集合 A={1,2}，B={2,3}，则 A∩B=（　）'),
    para('A. {2}　　B. {1}　　C. {3}　　D. {1,2}'),
    para('答案：A', { size: 20, color: '555555', spaceAfter: 240 }),

    para('二、选项写在题干下面一行', { bold: true, size: 24 }),
    para('A、B、C、D 各自写出来，用空格或制表符隔开都行。'),
    para('四个选项写在一行、或分两行都可以。', { size: 20, color: '555555', spaceAfter: 240 }),

    para('三、答案的三种写法（任选一种）', { bold: true, size: 24 }),
    para('① 每题后面跟着写：答案：B'),
    para('② 卷子最后集中写：1.B 2.A 3.C'),
    para('③ 卷子最后写区间：1-5 BCDAB', { spaceAfter: 240 }),

    para('四、公式怎么写', { bold: true, size: 24 }),
    para('直接敲字符就行，我们会自动认：x^2、√(x+1)、log2 8、≤、≥、∩、∪'),
    para('如果你会用 Word 公式（插入→公式），那更好，导入时直接转成 LaTeX。', { size: 20, color: '555555', spaceAfter: 240 }),

    para('五、填空题', { bold: true, size: 24 }),
    para('21. 把 120° 转化为弧度是 ______'),
    para('答案：2π/3', { size: 20, color: '555555', spaceAfter: 240 }),

    para('六、解答题（有小问就写 (1)(2)）', { bold: true, size: 24 }),
    para('26. 已知函数 f(x)=x^2-2x+3'),
    para('(1) 求它的对称轴；'),
    para('(2) 求它在区间 [0,3] 上的最值。'),
    para('答案：(1) x=1；(2) 最小值 2，最大值 6', { size: 20, color: '555555', spaceAfter: 240 }),

    para('七、一些建议', { bold: true, size: 24 }),
    para('· 一份文档一份卷子；题号从 1 开始连续写，不要跳号。'),
    para('· 图片直接插在题里就行，会跟着题走。'),
    para('· 表格（答案表）也认得，放在"参考答案"下面最稳。'),
  ].join('');

  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  return makeZip([
    { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
    { name: '_rels/.rels', data: enc.encode(rels) },
    { name: 'word/document.xml', data: enc.encode(document) },
  ]);
}

export function describe() {
  return { id: 'template', implemented: true };
}
