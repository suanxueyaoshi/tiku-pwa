import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { splitPaper } from '../src/modules/importer/split-rules.js';
import { splitAnswerKey } from '../src/modules/importer/answer-split.js';
import { namedAnswerForPaper } from '../src/modules/importer/index.js';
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

// A1：独立的【答案】标题及其整行答案必须从正文摘除，不能把剩余答案误切成伪题。
const inlineAnswer = splitPaper([
  '2024年甲校数学试卷',
  '一、选择题',
  '1. 甲卷第一题题干',
  '2. 甲卷第二题题干',
  '【答案】',
  '1.A 2.B',
].join('\n'), { subject: 'math' });
assert.equal(inlineAnswer.questions.length, 2, '答案区行内的第二个答案不能残留成伪题');
assert.equal(inlineAnswer.answerKey['1'].answer, 'A', '摘除答案区后仍须保留第1题答案');
assert.equal(inlineAnswer.answerKey['2'].answer, 'B', '摘除答案区后仍须保留第2题答案');

// A2：真实卷头可能把年份/地区与学科标题分成多行，中间还有说明段。
const multiLineHeader = splitPaper([
  '2024年甲校数学试卷',
  '一、选择题',
  '1. 甲卷第一题',
  '2. 甲卷第二题',
  '山东省2025年春季高考',
  '语文试题',
  '本试卷满分 150 分，请认真作答。',
  '一、选择题',
  '1. 乙卷第一题',
  '2. 乙卷第二题',
].join('\n'), { subject: 'math' });
assert.equal(multiLineHeader.paperBoundaries.length, 1, '多行卷头必须识别为新卷');
assert.equal(multiLineHeader.questions.length, 4, '多行卷头前后题目都必须保留');

// A6：真实 OCR 卷头可能以「数 学」结束，不一定出现「试卷/试题」字样。
const spacedSubjectHeader = splitPaper([
  '山东省2026年普通高校招生（春季）考试', '语文试题', '一、阅读题', '1. 第一套卷题目',
  '2025年普通高校招生（春季）全省统一考试', '英语试题', '一、阅读题', '1. 第二套卷题目',
  '山东省2023年普通高校招生（春季）考试', '数 学', '一、选择题', '1. 第三套卷题目',
].join('\n'), { subject: 'math' });
assert.equal(spacedSubjectHeader.paperBoundaries.length, 2, '「数 学」卷头必须识别为第三套卷');
assert.equal(spacedSubjectHeader.questions.length, 3, '三套卷题目都必须保留');
assert.match(spacedSubjectHeader.paperBoundaries[1].title, /2023年.*数学/);

// A7：答案与解析分成两个独立区块时，必须按题号合并。
const separatedSolution = splitAnswerKey([
  '2026年甲校数学试卷', '1. 第一题', '2. 第二题', '参考答案', '1.A 2.B', '【解析】',
  '1. 第一题解析内容', '2. 第二题解析内容',
].join('\n'));
assert.equal(separatedSolution.answers['1'].answer, 'A');
assert.match(separatedSolution.answers['1'].solution, /第一题解析内容/);
assert.equal(separatedSolution.answers['2'].answer, 'B');
assert.match(separatedSolution.answers['2'].solution, /第二题解析内容/);
const samePaperSections = splitAnswerKey([
  '2026年甲校数学试卷', '1. 第一题', '《2026年甲校数学试卷》参考答案', '1.A',
  '《2026年甲校数学试卷》答案解析', '1. 第一题详细解析',
].join('\n'));
assert.equal(samePaperSections.answerKeys.length, 2, '同卷名的答案和解析区分别保留');
assert.equal(namedAnswerForPaper(samePaperSections.answerKeys, '2026年甲校数学试卷', '1').answer, 'A');
assert.match(namedAnswerForPaper(samePaperSections.answerKeys, '2026年甲校数学试卷', '1').solution, /第一题详细解析/);

assert.match(multiLineHeader.paperBoundaries[0].title, /山东省2025年春季高考.*语文试题/);

// A4：内部页码标记不能成为卷名。
const pageTitle = splitPaper([
  '[[PAGE:1]]',
  '2024年甲校数学试卷',
  '一、选择题',
  '1. 甲卷第一题',
].join('\n'), { subject: 'math' });
assert.doesNotMatch(pageTitle.title, /\[\[PAGE:/, '页码标记不能泄漏到卷名');

// 首套卷的年份/地区与学科标题分行时，也要组合成完整卷名。
const firstMultiLine = splitPaper([
  '山东省2024年春季高考',
  '数学试题',
  '本试卷满分 150 分。',
  '一、选择题',
  '1. 首套卷第一题题干',
].join('\n'), { subject: 'math' });
assert.match(firstMultiLine.title, /山东省2024年春季高考.*数学试题/);

// A3：明确写出卷名的答案区必须分别保留，不能让后一个同号答案覆盖前一个。
const namedAnswerKeys = splitAnswerKey([
  '2024年甲校数学试卷',
  '1. 甲卷第一题',
  '2025年乙校数学试卷',
  '1. 乙卷第一题',
  '《2024年甲校数学试卷》参考答案',
  '1.A 2.B',
  '《2025年乙校数学试卷》参考答案',
  '1.D 2.C',
].join('\n'));
assert.equal(namedAnswerKeys.answerKeys.length, 2, '两个明确卷名的答案区必须分开');
assert.equal(namedAnswerKeys.answerKeys[0].answers['1'].answer, 'A', '甲卷答案应独立保留');
assert.equal(namedAnswerKeys.answerKeys[1].answers['1'].answer, 'D', '乙卷答案不能覆盖甲卷');
assert.equal(namedAnswerForPaper(namedAnswerKeys.answerKeys, '2024年甲校数学试卷', '1').answer, 'A', '甲卷只能匹配甲卷答案');
assert.equal(namedAnswerForPaper(namedAnswerKeys.answerKeys, '2025年乙校数学试卷', '1').answer, 'D', '乙卷只能匹配乙卷答案');
assert.equal(namedAnswerForPaper(namedAnswerKeys.answerKeys, '未标明的丙卷', '1'), null, '无法唯一匹配的答案不得猜测回填');
assert.equal(namedAnswerForPaper([{ title: '数学试卷', answers: { '1': { answer: 'A' } } }], '2024年甲校数学试卷', '1'), null, '短卷名不能匹配多套同学科试卷');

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

// A2：语文专用切题器也必须识别多行卷头。
const chineseMultiLine = splitPaperChinese([
  '2024年甲校语文试卷',
  '卷一',
  '一、阅读理解',
  '1. 甲卷阅读题题干内容',
  '2025年山东省春季高考',
  '语文试题',
  '本试卷满分 150 分。',
  '卷一',
  '一、阅读理解',
  '1. 乙卷阅读题题干内容',
].join('\n'));
assert.equal(chineseMultiLine.paperBoundaries.length, 1, '语文多行卷头必须识别新卷');
assert.equal(chineseMultiLine.questions.length, 2, '语文两套卷题目不能混批');
const chineseFirstTitle = splitPaperChinese([
  '山东省2024年春季高考',
  '语文试题',
  '本试卷满分 150 分。',
  '卷一',
  '一、阅读理解',
  '1. 首套语文阅读题题干内容',
].join('\n'));
assert.match(chineseFirstTitle.title, /山东省2024年春季高考.*语文试题/);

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

// A2：英语专用切题器同样兼容年份/地区与学科标题分行。
const englishMultiLine = splitPaperEnglish([
  '2024年甲校英语试卷',
  '卷一',
  '一、单项选择',
  '1. Choose the first answer.',
  '2025年山东省春季高考',
  '英语试题',
  '本试卷共三部分。',
  '卷一',
  '一、单项选择',
  '1. Choose the second answer.',
].join('\n'));
assert.equal(englishMultiLine.paperBoundaries.length, 1, '英语多行卷头必须识别新卷');
assert.equal(englishMultiLine.questions.length, 2, '英语两套卷题目不能混批');
const englishFirstTitle = splitPaperEnglish([
  '山东省2024年春季高考',
  '英语试题',
  '本试卷共三部分。',
  '卷一',
  '一、单项选择',
  '1. First paper question.',
].join('\n'));
assert.match(englishFirstTitle.title, /山东省2024年春季高考.*英语试题/);

// 正式入库后也必须保留卷册身份和原页定位，不能只在草稿阶段显示。
const approvalSource = readFileSync(new URL('../src/modules/proof/index.js', import.meta.url), 'utf8');
const importerSource = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');
const mainSource = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const docxImporterSource = importerSource.slice(
  importerSource.indexOf('export async function importDocx(bytes'),
  importerSource.indexOf('/* ---------------- 统一入口：按文件类型分派 ---------------- */'),
);
assert.match(docxImporterSource, /return \{\s*title,\s*sourceDocId,/, 'Word 导入返回值必须提供原件编号');
assert.match(importerSource, /namedAnswerForPaper\(answerKeys, paperTitleOf\(q0\), q0\.no\)/, '粘贴/PDF导入必须按卷名匹配答案');
assert.match(importerSource, /namedAnswerForPaper\(answerKeys, q\.paperTitle, q\.no\)/, 'Word导入必须按卷名匹配答案');
assert.match(mainSource, /landingState\?\.screen === landingScreen[\s\S]{0,100}landingState\.ctx/, '刷新后必须恢复批次上下文');
assert.match(approvalSource, /paperIndex: Number\.isInteger\(merged\.paperIndex\) \? merged\.paperIndex : 0/, '确认入库时必须保存卷册编号');
assert.match(approvalSource, /paperTitle: merged\.paperTitle \?\? ''/, '确认入库时必须保存卷名');
assert.match(approvalSource, /page: merged\.page \?\? null/, '确认入库时必须保存原卷页码');
assert.match(approvalSource, /pageEnd: merged\.pageEnd \?\? merged\.page \?\? null/, '确认入库时必须保存跨页结束页');

console.log('B-3 multi-paper regression: expanded assertions passed');
