import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { humanError } from '../src/ui/errors.js';
import { parseDoc } from '../src/modules/parser/doc.js';
import { detectSubjectDetailed } from '../src/modules/importer/profiles.js';
import { importFile } from '../src/modules/importer/index.js';

const manifest = JSON.parse(readFileSync('test-data/local-sample-corpus/manifest.json', 'utf8'));
const sample = manifest.samples.find((x) => x.sample_id === 'S32');
assert.ok(sample, '真实 .doc 截断样本 S32 必须存在');
const bytes = readFileSync(path.resolve('test-data/local-sample-corpus', sample.relative_path));
assert.throws(() => parseDoc(new Uint8Array(bytes)), (error) => /结构不完整或已损坏.*另存为 .docx/.test(humanError(error)));

assert.match(humanError(new Error('不是有效的 zip（找不到中央目录）')), /不是有效的 Word 文档.*另存为 .docx/);
assert.match(humanError(new Error('Unsupported ZIP encryption')), /Excel 文件受密码保护.*未加密的 .xlsx/);
assert.match(humanError(new Error('UNSUPPORTED_FORMAT')), /暂不支持这种文件格式/);
const zipSample = manifest.samples.find((x) => x.sample_id === 'S19');
assert.ok(zipSample, 'S19 ZIP compatibility fixture must exist');
const zipBytes = readFileSync(path.resolve('test-data/local-sample-corpus', zipSample.relative_path));
await assert.rejects(() => importFile(zipSample.file_name, new Uint8Array(zipBytes), { ocrBadPages: false }), /暂不支持这种文件格式/);


const mathPdfText = 'A. x = 1\nB. y = 2\nsin x + cos y = 1\n积分与函数关系';
assert.notEqual(detectSubjectDetailed(mathPdfText).id, 'english');
assert.equal(detectSubjectDetailed('Math Paper (SYNTHETIC)\\nA. x = 1\\nB. y = 2').id, 'math');
const englishText = 'Read the following passage and choose the correct answer. The students are asked to explain why the result is different from the example.';
assert.equal(detectSubjectDetailed(englishText).id, 'english');
console.log('local acceptance findings regression passed');
