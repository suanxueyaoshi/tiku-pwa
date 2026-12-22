import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parsePdf } from '../src/modules/parser/pdf.js';
import { UNIFIED_IMPORT_OPTIONS } from '../src/modules/importer/route.js';

const manifest = JSON.parse(readFileSync('test-data/local-sample-corpus/manifest.json', 'utf8'));
const sample = manifest.samples.find((x) => x.sample_id === 'S46');
assert.ok(sample);
assert.equal(UNIFIED_IMPORT_OPTIONS.pdfVectors, true, '正常 PDF 导入默认应启用矢量图提取');
const bytes = readFileSync(path.resolve('test-data/local-sample-corpus', sample.relative_path));
const parsed = await parsePdf(new Uint8Array(bytes), { vectors: true });
assert.equal(parsed.pages, 2);
assert.equal(parsed.pageTexts.length, 2, '每页文字必须独立保留，不能把第 2 页图注并到第 1 页');
assert.ok(parsed.pageTexts[0].trim().length > 0, '第 1 页文字不能丢失');
assert.ok(parsed.pageTexts[1].trim().length > 0, '第 2 页图注所在页文字不能丢失');
assert.ok(parsed.vectorBoxes.length > 0, '必须从 PDF 绘制指令中识别矢量图框');
assert.ok(parsed.vectorBoxes.some((x) => x.page === 1), '矢量图应定位到第 1 页');
console.log('S46 PDF：2 页文本隔离 + 矢量图框定位，全部通过；pageTextLengths=' + parsed.pageTexts.map(x => x.length).join(',') + '; page2Caption=' + /2\s*题\s*图/.test(parsed.pageTexts[1]));
