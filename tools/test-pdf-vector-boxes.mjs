import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePdf } from '../src/modules/parser/pdf.js';
import { UNIFIED_IMPORT_OPTIONS } from '../src/modules/importer/route.js';

assert.equal(UNIFIED_IMPORT_OPTIONS.pdfVectors, true, '默认 PDF 导入必须开启矢量图提取');
const bytes = readFileSync('tools/fixtures/s46-cross-page-vector.pdf');
const parsed = await parsePdf(new Uint8Array(bytes), { vectors: UNIFIED_IMPORT_OPTIONS.pdfVectors });
assert.equal(parsed.pages, 2);
assert.equal(parsed.pageTexts.length, 2);
assert.ok(parsed.vectorBoxes.length > 0, '矢量路径应产生可追踪的图框');
assert.ok(parsed.vectorBoxes.some((box) => box.page === 1));
console.log('PDF vector boxes: 2 pages + vector figure boxes, passed');
