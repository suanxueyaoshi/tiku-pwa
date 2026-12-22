import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePdf } from '../src/modules/parser/pdf.js';
import { UNIFIED_IMPORT_OPTIONS } from '../src/modules/importer/route.js';
import { detectSubjectDetailed } from '../src/modules/importer/profiles.js';

assert.equal(UNIFIED_IMPORT_OPTIONS.pdfVectors, true, '默认 PDF 导入必须开启矢量图提取');
const bytes = readFileSync('tools/fixtures/s46-cross-page-vector.pdf');
const parsed = await parsePdf(new Uint8Array(bytes), { vectors: UNIFIED_IMPORT_OPTIONS.pdfVectors });
assert.equal(parsed.pages, 2);
assert.equal(parsed.pageTexts.length, 2);
assert.ok(parsed.pageTexts.every((page) => /^\s*\d{1,3}\s*[.．、]/m.test(page)), '每页题号必须留在本页');
assert.notEqual(detectSubjectDetailed(parsed.pageTexts.join('\n')).id, 'english', '数学 PDF 的公式变量不得触发英语学科识别');
assert.ok(parsed.vectorBoxes.length > 0, '矢量路径应产生可追踪的图框');
assert.ok(parsed.vectorBoxes.some((box) => box.page === 1));
console.log('PDF vector boxes: 2 pages + vector figure boxes, passed');
