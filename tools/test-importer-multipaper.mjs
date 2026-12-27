import assert from 'node:assert/strict';
import { splitPaper } from '../src/modules/importer/split-rules.js';
import { mergeDuplicateDrafts } from '../src/modules/importer/index.js';
import { draftKey } from '../src/modules/proof/index.js';

const source = [
  '2024年甲校数学试卷',
  '一、选择题',
  '1. 已知函数 f(x)=x，则 f(1) 等于（ ）',
  'A. 0',
  'B. 1',
  'C. 2',
  'D. 3',
  '2. 甲卷第二题',
  '2025年乙校数学试卷',
  '一、选择题',
  '1. 已知函数 f(x)=x，则 f(1) 等于（ ）',
  'A. 0',
  'B. 1',
  'C. 2',
  'D. 3',
  '2. 乙卷第二题',
  '【答案】',
  '1.A 2.B',
].join('\n');

const split = splitPaper(source, { subject: 'math' });
assert.equal(split.paperBoundaries.length, 1, '应识别出第二套试卷边界');
assert.equal(split.questions.length, 4, '两套卷的题目都必须保留');
assert.ok(split.questions.every((q) => !q.answer), '不能把跨整份汇编的同号答案回填到不同卷册');

const merged = mergeDuplicateDrafts(split.questions, split.paperBoundaries);
assert.equal(merged.length, 4, '不同卷中相同题号、相同题干不得合并');

const first = { no: '1', stem: '相同题干', paperIndex: 0, paperTitle: '2024年甲校数学试卷' };
const second = { no: '1', stem: '相同题干', paperIndex: 1, paperTitle: '2025年乙校数学试卷' };
assert.notEqual(draftKey(first), draftKey(second), '不同卷册不得被待校对查重吞掉');
assert.equal(draftKey(second), draftKey({ ...second, batchId: 'a-different-random-batch' }), '重导同一卷时查重键必须稳定');

console.log('B-3 multi-paper regression: 5 assertions passed');
