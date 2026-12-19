// 方案 A（A1~A8）行为级回归：不依赖真实服务，mock fetch 即可跑。
// 目的是锁住「静默漏题 / CUDA 500 全挂 / 错 LaTeX 静默入库 / 质量分骗人」这几类问题。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as importer from '../src/modules/importer/index.js';
import { splitAnswerKey } from '../src/modules/importer/answer-split.js';
import { scoreText, collectSplitStats, withSplitQuality } from '../src/modules/importer/quality.js';
import { assessLatex } from '../src/modules/render/normalize.js';
import { humanError } from '../src/ui/errors.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
};
console.log('\n方案 A 行为级回归（A1~A8）\n');

const Q = (no, text) => `${no}. ${text}`;
const opts = ['A. 第一个选项内容', 'B. 第二个选项内容', 'C. 第三个选项内容', 'D. 第四个选项内容'].join('\n');
const oneQ = (no, text) => [Q(no, text), opts].join('\n');
const threeQ = [
  '2027 年模拟卷（本卷含参考答案，请先做完再核对）',
  oneQ(1, '已知集合 A={1,2}，求 A 与 B 的交集是什么'),
  oneQ(2, '已知函数 f(x)=x^2，求它的单调递增区间'),
  oneQ(3, '求不等式 x^2-3x+2<0 的解集范围'),
].join('\n');

/* ---------------- A1 ---------------- */
await test('A1 卷头出现「含参考答案」不会把整卷腰斩', () => {
  const a = splitAnswerKey(threeQ);
  assert.ok(a.body.includes('3. 求不等式'), '正文第 3 题被切掉了');
  assert.equal(importer.splitPaper(a.body, { subject: 'math' }).questions.length, 3);
});

await test('A1 独立成行的「参考答案」仍正确切出答案表', () => {
  const withKey = threeQ + '\n参考答案\n1. A 2. B 3. D';
  const a = splitAnswerKey(withKey);
  assert.ok(!a.body.includes('1. A 2. B 3. D'), '答案串没被摘出去');
  assert.ok(Object.keys(a.answers).length >= 2, '答案表没解析出来');
});

await test('A1 答案专用文档不会被通用兜底误伤', () => {
  const keyOnly = '《模拟卷》参考答案\n1. A\n2. B\n3. C\n【详解】第一题选 A\n【详解】第二题选 B';
  const a = splitAnswerKey(keyOnly);
  assert.ok(Object.keys(a.answers).length >= 2, '答案专用文档的答案解析不出来');
});

/* ---------------- A2 ---------------- */
await test('A2 shouldKeepDuplicateNos 只认题号重启', () => {
  assert.equal(importer.shouldKeepDuplicateNos(`${Q(1, '一题')}\n${Q(2, '二题')}\n${Q(3, '三题')}`), false);
  assert.equal(importer.shouldKeepDuplicateNos(`${Q(1, '一题')}\n${Q(2, '二题')}\n${Q(1, '三题')}\n${Q(2, '四题')}`), true);
});

await test('A2 splitPaper 默认保留重启题号，显式 true 仍去重', () => {
  const chapter = [
    '一、集合', oneQ(1, '已知集合 A={1,2}，求 A 与 B 的交集是什么'), oneQ(2, '求集合 A 的补集是什么'),
    '二、函数', oneQ(1, '已知函数 f(x)=x^2，求定义域是什么'), oneQ(2, '求函数的单调递增区间'),
  ].join('\n');
  assert.equal(importer.splitPaper(chapter, { subject: 'math' }).questions.length, 4);
  assert.equal(importer.splitPaper(chapter, { subject: 'math', dedupeByNo: true }).questions.length, 2);
});

await test('A2 批量入口与 UI 都传了学科 / 去重判定', () => {
  const batch = readFileSync('src/screens/import/batch.js', 'utf8');
  assert.match(batch, /subject: el\.querySelector/);
  const screen = readFileSync('src/screens/import.js', 'utf8') + readFileSync('src/screens/import/batch.js', 'utf8') + readFileSync('src/screens/import/answer-fix.js', 'utf8') + readFileSync('src/screens/import/answers-ui.js', 'utf8');
  assert.equal((screen.match(/shouldKeepDuplicateNos/g) ?? []).length, 2);
});

/* ---------------- A4 ---------------- */
await test('A4 assessLatex 拦住上标丢失 / 中文混入 / 乱码', () => {
  assert.equal(assessLatex('\\mathbf{x}2/\\mathrm{a}2=1').level, 'low');
  assert.equal(assessLatex('x^2+\\text{四四}').level, 'low');
  assert.equal(assessLatex('\\frac{\\chi}{\\sqrt{\\sum_{}^{a}}}').level, 'low');
  assert.equal(assessLatex('\\frac{1}{2}x^{2}+1').level, 'ok');
  assert.equal(assessLatex('x^{2}+1').level, 'ok');
});

/* ---------------- A5 ---------------- */
await test('A5 漏题会扣分且给出人话原因', () => {
  const source = Array.from({ length: 146 }, (_, i) => `${i + 1}. 题目内容`).join('\n');
  const questions = Array.from({ length: 8 }, (_, i) => ({ no: String(i + 1), stem: '题干', options: [] }));
  const stats = collectSplitStats(questions, source);
  assert.equal(stats.count, 8);
  assert.equal(stats.sourceNos, 146);
  const q = withSplitQuality(scoreText('正常文字'.repeat(100)), stats);
  assert.ok(q.score < 75, '漏了 138 题质量分还是高分：' + q.score);
  assert.ok(q.reasons.some((r) => r.includes('漏题')));
  assert.deepEqual(q.stats.split, stats);
});

await test('A5 正常切题不误扣分，且不传 split 时零影响', () => {
  const source = Array.from({ length: 30 }, (_, i) => `${i + 1}. 题干内容`).join('\n');
  const questions = Array.from({ length: 30 }, (_, i) => ({ no: String(i + 1), stem: '题干内容', options: [] }));
  const base = scoreText('正常文字'.repeat(100));
  assert.equal(withSplitQuality(base, collectSplitStats(questions, source)).score, base.score);
  assert.equal(withSplitQuality(base, null), base);
});

await test('A5 导入结果页直接显示三个切题指标', () => {
  const src = readFileSync('src/screens/import.js', 'utf8');
  assert.match(src, /切题体检/);
  assert.match(src, /splitStats\.sourceNos/);
  assert.match(src, /splitStats\.placeholders/);
});

/* ---------------- A6 ---------------- */
await test('A6 加密 PDF 不再抛英文原始异常', () => {
  assert.match(humanError(new Error('No password given')), /密码/);
  const src = readFileSync('src/screens/import.js', 'utf8');
  assert.match(src, /另存为无密码/);
});

/* ---------------- A7 ---------------- */
await test('A7 maxPages:0 有 20 页软上限与分批提示', () => {
  const src = readFileSync('src/modules/importer/index.js', 'utf8');
  assert.match(src, /SOFT_PAGE_CAP = 20/);
  assert.match(src, /maxPages: effectiveMax/);
  assert.match(src, /批量导入/);
});

console.log(`\n通过 ${passed} 项\n`);
