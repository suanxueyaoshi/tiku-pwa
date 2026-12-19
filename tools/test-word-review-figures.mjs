// 守卫：讲评页 Word 按题号切题，图不能丢。
// 覆盖两类真丢图场景：
//  ① Word 绘图工具画的矢量图没写「（第N题图）」题注 —— 以前直接成孤儿图；
//  ② 真还原出来的 SVG（data:image/svg+xml;name=tiku-figure）被当成 WMF 占位图过滤。
// 用法：node tools/test-word-review-figures.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import { parseDocx } from '../src/modules/parser/index.js';
import { svgDataUrl } from '../src/modules/parser/docml.js';
import { attachUrlImages, displayableImageUrl } from '../src/modules/importer/markers.js';
import { wordToReviewItems } from '../src/modules/paper/word-review.js';
import { makeZip } from '../src/modules/compose/zip.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
  + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
  + 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
  + 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" '
  + 'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" '
  + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const figureXml = (id, caption = '', label = '') => `<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" `
  + `simplePos="0" relativeHeight="0" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">`
  + `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>`
  + `<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>`
  + `<wp:extent cx="1000000" cy="800000"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>`
  + `<wp:docPr id="${id}" name="Shape ${id}"/><wp:cNvGraphicFramePr/>`
  + `<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">`
  + `<wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="800000"/></a:xfrm>`
  + `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>`
  + `<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr>`
  + `<wps:bodyPr/>`
  + (label || caption
    ? `<wps:txbx><w:txbxContent><w:p><w:r><w:t>${label || caption}</w:t></w:r></w:p></w:txbxContent></wps:txbx>`
    : '')
  + `</wps:wsp>`
  + `</a:graphicData></a:graphic></wp:anchor></w:drawing>`;

const p = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const drawingP = (xml) => `<w:p><w:r>${xml}</w:r></w:p>`;

function sampleDocx() {
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document ${NS}><w:body>`
    + p('1．如图，求阴影部分的面积。')
    + drawingP(figureXml(1, '', '图1'))            // 无题注：按正文位置归到第 1 题
    + p('2．下图是函数图像，写出解析式。')
    + drawingP(figureXml(2, '', '图2'))            // 也没题注：按位置归到第 2 题
    + p('参考答案')
    + p('1．12')
    + p('2．y=x')
    + `</w:body></w:document>`;
  const bytes = new Uint8Array(makeZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: 'word/document.xml', data: doc },
    { name: 'word/_rels/document.xml.rels', data: '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>' },
  ]));
  return bytes;
}

let pass = 0;
async function test(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await auth.createUser({ role: 'teacher', name: '张老师', account: '13800000001', password: 'zhang12345' });
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\nWord 按题号切题：矢量图/无题注图不丢\n');

const bytes = sampleDocx();

await test('parseDocx：无题注矢量图各自留位置标记，不串到别的题', async () => {
  const parsed = await parseDocx(bytes);
  assert.equal(parsed.figures.length, 2, '两张不同矢量图应各自还原');
  const marks = [...parsed.text.matchAll(/\[\[FIG:(\d+)\]\]/g)].map((m) => m[1]);
  assert.deepEqual(marks, ['0', '1'], '两张图都留位置标记，不能只留一张');
  assert.ok(parsed.figures.every((f) => !String(f.no || '').trim()), '没题注就别瞎猜题号');
});

await test('真矢量 SVG 不再被当 WMF 占位图过滤；WMF 占位仍不显示', async () => {
  const figureUrl = svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.equal(displayableImageUrl({ dataUrl: figureUrl, kind: 'figure' }), figureUrl, '真矢量图应保留');
  const got = attachUrlImages([{ stem: '看[[IMG:0]]', options: [], images: [] }], [figureUrl]);
  assert.equal(got[0].images.length, 1, '真矢量图应保留');
  assert.match(got[0].images[0], /name=tiku-figure/);
  const placeholder = 'data:image/svg+xml;charset=utf-8,%3Csvg%3EWord%20%E5%8F%A6%E5%AD%98%E4%B8%BA%20PNG%20%E5%90%8E%E5%8F%AF%E6%9B%BF%E6%8D%A2%3C%2Fsvg%3E';
  assert.equal(displayableImageUrl({ dataUrl: placeholder, kind: 'image' }), '', 'WMF 占位 SVG 仍不能挂到题面');
  const dropped = attachUrlImages([{ stem: '看[[IMG:0]]', options: [], images: [] }], [placeholder]);
  assert.equal(dropped[0].images.length, 0, 'WMF 占位 SVG 仍不能挂到题面');
});

await test('wordToReviewItems：无题注矢量图进第 1 题，讲评卷拿得到图', async () => {
  const cut = await wordToReviewItems(bytes, { fileName: '矢量图无题注.docx', subject: 'math' });
  assert.ok(cut.items.length >= 2, '应切出两道题');
  const first = cut.items.find((x) => /阴影/.test(x.question?.stem || ''));
  assert.ok(first, '第一题应被切出');
  assert.ok((first.question.images ?? []).some((u) => String(u).includes('name=tiku-figure')), '第一题应拿到矢量图');
  assert.ok(!String(first.question.stem).includes('[[FIG:'), '位置标记不能泄进题干');
  const second = cut.items.find((x) => /函数图像/.test(x.question?.stem || ''));
  assert.ok(second, '第二题应被切出');
  assert.ok((second.question.images ?? []).some((u) => String(u).includes('name=tiku-figure')), '第二题应拿到自己的矢量图');
  assert.ok(cut.warnings.some((w) => /没写题注/.test(w)), '按位置挂图要明说，让老师核对');
});

console.log(`\n通过 ${pass} 项\n`);
