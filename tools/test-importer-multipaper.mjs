import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { splitPaper } from '../src/modules/importer/split-rules.js';
import { splitPaperChinese } from '../src/modules/importer/chinese.js';
import { splitPaperEnglish } from '../src/modules/importer/english.js';
import { pageTextMarker } from '../src/modules/importer/retry-pages.js';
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


// 语文专用管线：重复题号的两卷必须识别为不同卷；无明确卷册映射的集中答案不能串填。
const chinese = splitPaperChinese([
  pageTextMarker(2, '2024年甲校语文试卷'),
  '卷一',
  '一、阅读理解',
  '1. 甲卷阅读题题干内容',
  pageTextMarker(4, '甲卷题目续页内容'),
  '【答案】',
  '1.A',
  pageTextMarker(6, '2025年乙校语文试卷'),
  '卷一',
  '一、阅读理解',
  '1. 乙卷阅读题题干内容',
  '【答案】',
  '1.B',
].join('\n'));
assert.equal(chinese.paperBoundaries.length, 1, '语文专用管线应识别第二套试卷边界');
assert.equal(chinese.questions.length, 2, '语文两套卷的同号题都应保留');
assert.ok(chinese.questions.every((q) => !q.answer && !q.solution), '语文多卷集中答案/解析不得按重复题号串填');
assert.deepEqual(chinese.questions.map((q) => q.page), [2, 6], '语文题目必须保留原 PDF 页码');
assert.equal(chinese.questions[0].pageEnd, 4, '语文跨页题必须记录结束页');

// 英语专用管线：卷末答案表没有逐卷归属时必须停止自动回填。
const english = splitPaperEnglish([
  pageTextMarker(3, '2024年甲校英语试卷'),
  '卷一',
  '一、单项选择',
  '1. Choose the correct answer.',
  'A. first',
  pageTextMarker(4, 'B. second'),
  pageTextMarker(8, '2025年乙校英语试卷'),
  '卷一',
  '一、单项选择',
  '1. Choose another correct answer.',
  'A. third',
  'B. fourth',
  '【答案】',
  '1.A',
].join('\n'));
assert.equal(english.paperBoundaries.length, 1, '英语专用管线应识别第二套试卷边界');
assert.equal(english.questions.length, 2, '英语两套卷的同号题都应保留');
assert.ok(english.questions.every((q) => !q.answer && !q.solution), '英语多卷卷末答案/解析不得按重复题号串填');
assert.deepEqual(english.questions.map((q) => q.page), [3, 8], '英语题目必须保留原 PDF 页码');
assert.equal(english.questions[0].pageEnd, 4, '英语跨页题必须记录结束页');
assert.ok(english.questions.every((q) => !/\[\[PAGE:\d+\]\]/.test(q.stem)), '内部页码标记不能泄漏到英语题干');

// 正式入库后也必须保留卷册身份和原页定位，不能只在草稿阶段显示。
const approvalSource = readFileSync(new URL('../src/modules/proof/index.js', import.meta.url), 'utf8');
assert.match(approvalSource, /paperIndex: Number\.isInteger\(merged\.paperIndex\) \? merged\.paperIndex : 0/, '确认入库时必须保存卷册编号');
assert.match(approvalSource, /paperTitle: merged\.paperTitle \?\? ''/, '确认入库时必须保存卷名');
assert.match(approvalSource, /page: merged\.page \?\? null/, '确认入库时必须保存原卷页码');
assert.match(approvalSource, /pageEnd: merged\.pageEnd \?\? merged\.page \?\? null/, '确认入库时必须保存跨页结束页');

console.log('B-3 multi-paper regression: 21 assertions passed');
