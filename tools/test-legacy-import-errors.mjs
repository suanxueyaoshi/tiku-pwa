import assert from 'node:assert/strict';
import { humanError } from '../src/ui/errors.js';
import { parseDoc } from '../src/modules/parser/doc.js';
import { importFile } from '../src/modules/importer/index.js';
import { detectSubjectDetailed } from '../src/modules/importer/profiles.js';

const truncatedOle = new Uint8Array(512);
truncatedOle.set([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
assert.throws(() => parseDoc(truncatedOle), (error) => /结构不完整或已损坏.*另存为 .docx/.test(humanError(error)));

assert.match(humanError(new Error('不是有效的 zip（找不到中央目录）')), /不是有效的 Word 文档.*另存为 .docx/);
assert.match(humanError(new Error('Unsupported ZIP encryption')), /Excel 文件受密码保护.*未加密的 .xlsx/);
assert.match(humanError(new Error('UNSUPPORTED_FORMAT')), /暂不支持这种文件格式/);
await assert.rejects(
  () => importFile('generic.zip', new Uint8Array([0x50,0x4b,0x03,0x04]), { ocrBadPages: false }),
  /暂不支持这种文件格式/,
);

assert.equal(detectSubjectDetailed('Math Paper (SYNTHETIC)\nA. x = 1\nB. y = 2').id, 'math');
const englishText = 'Choose the best answer. 1. I ___ to school yesterday. A. go B. went C. goes D. going';
assert.equal(detectSubjectDetailed(englishText).id, 'english');
console.log('legacy import errors and Math Paper subject regression passed');
