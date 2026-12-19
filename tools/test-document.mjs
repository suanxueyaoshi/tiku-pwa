import assert from 'node:assert/strict';
import { makeDocument, documentStats } from '../src/modules/importer/document.js';
import { scoreText, qualityLabel } from '../src/modules/importer/quality.js';
import { detectSubject, profileOf } from '../src/modules/importer/profiles.js';
import { tableRows, tableSpans, mergeTableText } from '../src/modules/parser/pdf.js';
import { attachTables } from '../src/modules/importer/markers.js';
import { enhanceForOcr } from '../src/modules/ocr/preprocess.js';
import { splitImageBlocks, mergeBlockText } from '../src/modules/ocr/blocks.js';
import { readFileSync } from 'node:fs';

console.log('\n文档中间层 / 质量评分 / 分块 OCR\n');

const good = scoreText(Array.from({ length: 30 }, (_, i) => `${i + 1}. 题目内容`).join('\n'), { pages: 1 });
assert.equal(good.level, 'good');
const bad = scoreText('��□', { pages: 1, hasTextLayer: false });
assert.equal(bad.level, 'poor');

const doc = makeDocument({ sourceType: 'docx', title: '测试', text: '1. A\n2. B', images: [], tables: [] });
assert.equal(doc.blocks.length, 2);
assert.equal(documentStats(doc).blocks, 2);
assert.ok(doc.quality.score >= 0);
assert.equal(qualityLabel({ level: 'good' }), '文本提取较好');
assert.equal(detectSubject('英语 阅读理解'), 'english');
assert.equal(profileOf('english').minStem, 20);

const viewport = { convertToViewportPoint: (x, y) => [x, y] };
const content = { items: [
  { str: 'A', transform: [1, 0, 0, 1, 3, 3] },
  { str: 'B', transform: [1, 0, 0, 1, 13, 3] },
  { str: 'C', transform: [1, 0, 0, 1, 3, 13] },
  { str: 'D', transform: [1, 0, 0, 1, 13, 13] },
] };
const rows = tableRows(content, { x: 0, y: 0, w: 20, h: 20, xs: [0, 10, 20], ys: [0, 10, 20] }, viewport);
assert.deepEqual(rows, [['A', 'B'], ['C', 'D']]);
const spans = tableSpans(rows, {
  xs: [0, 10, 20], ys: [0, 10, 20],
  vLines: [{ x: 10, y: 0, w: 1, h: 20 }, { x: 20, y: 0, w: 1, h: 20 }],
  hLines: [{ x: 0, y: 10, w: 20, h: 1 }],
});
assert.equal(spans[0][0].colspan, 1);
const merged = tableSpans(rows, {
  xs: [0, 10, 20], ys: [0, 10, 20],
  vLines: [{ x: 20, y: 0, w: 1, h: 20 }],
  hLines: [{ x: 0, y: 10, w: 20, h: 1 }],
});
assert.equal(merged[0][0].colspan, 2);
assert.deepEqual(mergeTableText([['', '成绩'], ['姓名', '语文']], [[{ rowspan: 2 }, {}], [{ skip: true }, {}]]), [['姓名', '成绩'], ['', '语文']]);
const withTable = attachTables([{ stem: '[[TBL:0]] 题干' }], [{ rows: [['A']] }]);
assert.equal(withTable[0].stem, '题干');
assert.equal(withTable[0].tables.length, 1);
assert.equal(await enhanceForOcr('data:image/png;base64,abc'), 'data:image/png;base64,abc');

assert.equal(mergeBlockText(['第一行\n第二行', '第二行\n第三行']), '第一行\n第二行\n第三行');
const blocks = await splitImageBlocks('data:image/png;base64,abc');
assert.deepEqual(blocks, ['data:image/png;base64,abc']);
const src = readFileSync('src/modules/ocr/blocks.js', 'utf8');
assert.match(src, /findGutter/);
assert.match(src, /sliceColumnBlocks/);
assert.match(src, /findBands/);

const importer = readFileSync('src/modules/importer/index.js', 'utf8');
assert.match(importer, /pageStarts/);
assert.match(importer, /sourceText/);
const proof = readFileSync('src/screens/proof.js', 'utf8') + readFileSync('src/screens/proof/toolbar.js', 'utf8') + readFileSync('src/screens/proof/batch-result.js', 'utf8') + readFileSync('src/screens/proof/dialogs.js', 'utf8') + readFileSync('src/screens/proof/fragments.js', 'utf8');
assert.match(proof, /d\.page/);

console.log('通过 5 项\n');
