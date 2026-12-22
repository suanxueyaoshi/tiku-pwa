import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parsePdf } from '../src/modules/parser/pdf.js';

const manifest = JSON.parse(readFileSync('test-data/local-sample-corpus/manifest.json', 'utf8'));
const sample = manifest.samples.find((x) => x.sample_id === 'S46');
assert.ok(sample);
const bytes = readFileSync(path.resolve('test-data/local-sample-corpus', sample.relative_path));
const parsed = await parsePdf(new Uint8Array(bytes), { vectors: true });
assert.equal(parsed.pages, 2);
assert.equal(parsed.pageTexts.length, 2, '每页文字必须独立保留，不能把第 2 页图注并到第 1 页');
assert.ok(/^\\s*1\\s*[.．、]/m.test(parsed.pageTexts[0]), '第 1 页应保留第 1 题');
assert.ok(/2\\s*题\\s*图/.test(parsed.pageTexts[1]), '第 2 页应保留图注');
assert.ok(parsed.vectorBoxes.length > 0, '必须从 PDF 绘制指令中识别矢量图框');
assert.ok(parsed.vectorBoxes.some((x) => x.page === 1), '矢量图应定位到第 1 页');
console.log('S46 PDF：2 页文本隔离 + 第 1 页矢量图框 + 第 2 页图注，全部通过');
