// Word 自动编号回归：题号不是文字，而是 numbering.xml 里的列表编号
import assert from 'node:assert/strict';
import { makeZip } from '../src/modules/compose/zip.js';
import { parseDocx } from '../src/modules/parser/index.js';
import { splitPaper } from '../src/modules/importer/index.js';

const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>第一题</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>第二题</w:t></w:r></w:p>
</w:body></w:document>`;

const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`;

const bytes = makeZip([
  { name: 'word/document.xml', data: doc },
  { name: 'word/numbering.xml', data: numbering },
]);
const out = await parseDocx(bytes);
assert.match(out.text, /1\. 第一题/);
assert.match(out.text, /2\. 第二题/);
const sp = splitPaper(out.text);
assert.equal(sp.questions.length, 2);
assert.deepEqual(sp.questions.map((q) => q.no), ['1', '2']);
console.log('\nWord 自动编号：通过\n');
