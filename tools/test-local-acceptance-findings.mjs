import assert from 'node:assert/strict';
import { humanError } from '../src/ui/errors.js';
import { parseDoc } from '../src/modules/parser/doc.js';
import { detectSubjectDetailed } from '../src/modules/importer/profiles.js';

const truncatedOle = new Uint8Array(512);
truncatedOle.set([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
assert.throws(() => parseDoc(truncatedOle), /结构不完整或已损坏.*另存为 .docx/);
assert.match(humanError(new Error('不是有效的 zip（找不到中央目录）')), /不是有效的 Word 文档.*另存为 .docx/);
assert.match(humanError(new Error('Unsupported ZIP encryption')), /Excel 文件受密码保护.*未加密的 .xlsx/);
assert.match(humanError(Object.assign(new Error('UNSUPPORTED_FORMAT'), { code: 'UNSUPPORTED_FORMAT' })), /暂不支持这种文件格式/);

const mathPdfText = 'A. x = 1\nB. y = 2\nsin x + cos y = 1\n积分与函数关系';
assert.notEqual(detectSubjectDetailed(mathPdfText).id, 'english');
const englishText = 'Read the following passage and choose the correct answer. The students are asked to explain why the result is different from the example.';
assert.equal(detectSubjectDetailed(englishText).id, 'english');
console.log('local acceptance findings regression passed');
