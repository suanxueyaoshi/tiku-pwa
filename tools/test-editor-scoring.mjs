// 录入界面接通 scoring-rules / 一空多答案（editor-model.js + question-editor.js）
// 用法：node tools/test-editor-scoring.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { answersFromEditor, collectQuestion } from '../src/screens/bank/editor-model.js';
import { newQuestion } from '../src/screens/bank/question-editor.js';
import { scoringRuleFor, MODES } from '../src/modules/practice/scoring-rules.js';
import { acceptedAnswers, gradeFill, gradeQuestion } from '../src/modules/practice/index.js';
import { acceptedFromVariants } from '../src/modules/importer/variants.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n录入界面判分设置\n');

await test('单答案：主答案就是答案，不带多余变体', () => {
  const r = answersFromEditor('  A  ');
  assert.equal(r.answer, 'A');
  assert.deepEqual(r.answers, [{ value: 'A', primary: true, source: 'manual', note: '' }]);
  assert.equal(r.blanks, 1);
});

await test('一空多写法：甲|乙 拼成「甲或乙」，主答案恰好一个', () => {
  const r = answersFromEditor('甲|乙|丙');
  assert.equal(r.answer, '甲');
  assert.equal(r.answerFull, '甲或乙或丙');
  assert.equal(r.answers.length, 1);
  assert.equal(r.answers[0].primary, true);
  assert.equal(r.blanks, 1);
  assert.deepEqual(acceptedAnswers('甲或乙或丙'), ['甲', '乙', '丙']);
});

await test('多空：一行一个空，第 2 空带备选写法', () => {
  const r = answersFromEditor('3\n-3|±3\n4');
  assert.equal(r.answer, '3');
  assert.equal(r.blanks, 3);
  assert.equal(r.answerFull, '3\n-3或±3\n4');
  assert.equal(r.answers.length, 3);
  assert.equal(r.answers[1].value, '-3或±3');
});

await test('空答案：不生成变体，不报空壳', () => {
  const r = answersFromEditor('  \n  ');
  assert.equal(r.answer, '');
  assert.deepEqual(r.answers, []);
  assert.equal(r.blanks, 0);
});

await test('collectQuestion：多空题带 answers 变体 + scoring 按空计分', () => {
  const e = { ...newQuestion('math'), type: 'fill', answer: '3\n-3|±3', score: 6 };
  const q = collectQuestion(e, []);
  assert.equal(q.answer, '3');
  assert.equal(q.answers.length, 2);
  assert.equal(q.blanks, 2);
  assert.equal(q.parts[0].answer, '3\n-3或±3');
  assert.equal(q.scoring.mode, MODES.PER_BLANK);
  assert.equal(q.scoring.points, 6);
  assert.equal(q.scoring.blankCount, 2);
});

await test('collectQuestion：老师显式填空数优先于答案行数', () => {
  const e = { ...newQuestion('math'), type: 'fill', answer: '3\n-3', blanks: 3, score: 9 };
  const q = collectQuestion(e, []);
  assert.equal(q.blanks, 3);
  assert.equal(q.scoring.blankCount, 3);
});

await test('collectQuestion：主观题 scoring.auto=false，不自动判', () => {
  const e = { ...newQuestion('math'), type: 'solve', answer: '略', score: 12 };
  const q = collectQuestion(e, []);
  assert.equal(q.scoring.mode, MODES.SUBJECTIVE);
  assert.equal(q.scoring.auto, false);
});

await test('判分闭环：录入的一空多写法真能被判分引擎接受', () => {
  const q = collectQuestion({ ...newQuestion('math'), answer: '甲|乙', score: 5 }, []);
  assert.equal(gradeFill(q, '乙').ratio, 1);
  assert.equal(gradeFill(q, '甲').ratio, 1);
  assert.equal(gradeFill(q, '丙').ratio, 0);
});

await test('判分闭环：多空的每一空独立判', () => {
  const q = collectQuestion({ ...newQuestion('math'), answer: '3\n4', score: 6 }, []);
  // 用判分引擎逐空比对 parts[0].answer 的每一行
  const lines = q.parts[0].answer.split('\n');
  assert.equal(gradeFill({ parts: [{ answer: lines[0] }] }, '3').ratio, 1);
  assert.equal(gradeFill({ parts: [{ answer: lines[1] }] }, '4').ratio, 1);
  assert.equal(gradeFill({ parts: [{ answer: lines[1] }] }, '5').ratio, 0);
});

await test('回归：多空题某空多写法（甲|乙）走真实 gradeQuestion 也能判对——修口径分裂 bug', () => {
  // 老师输入「甲|乙\n3」→ 编辑器规范化成 parts[0].answer =「甲或乙\n3」。
  // 旧代码里单空 gradeFill 认「或」判对，多空 gradeByRule 只认「|」把「甲或乙」当整串判错。
  const q = collectQuestion({ ...newQuestion('math'), answer: '甲|乙\n3', score: 6 }, []);
  assert.equal(q.parts[0].answer, '甲或乙\n3');
  assert.equal(q.scoring.mode, MODES.PER_BLANK);
  // 真实判分入口：两空的两种写法都该判对
  assert.equal(gradeQuestion(q, '甲\n3').ratio, 1, '第一空填「甲」');
  assert.equal(gradeQuestion(q, '乙\n3').ratio, 1, '第一空填「乙」');
  assert.equal(gradeQuestion(q, '丙\n3').ratio, 0.5, '第一空填错「丙」，第二空对，按空给一半');
  assert.equal(gradeQuestion(q, '乙\n4').ratio, 0.5, '第二空错，第一空对');
});

await test('回归：acceptedFromVariants 认编辑器写入的「或」，不再把「甲或乙」当单个答案', () => {
  const q = { answer: '甲', answers: [{ value: '甲或乙或丙', primary: true, source: 'manual', note: '' }] };
  assert.deepEqual(acceptedFromVariants(q), ['甲', '乙', '丙']);
  // 导入口径的 |｜ 仍要认
  assert.deepEqual(acceptedFromVariants({ answer: 'A', answers: [{ value: 'A|B｜C', primary: true }] }), ['A', 'B', 'C']);
  // 「或者」不能拆出个「者」
  assert.deepEqual(acceptedFromVariants({ answers: [{ value: '甲或者乙', primary: true }] }), ['甲', '乙']);
});

await test('接线：编辑器渲染判分说明与多答案预览，答案框可换行', () => {
  const src = readFileSync('src/screens/bank/question-editor.js', 'utf8');
  assert.match(src, /data-scoring-desc/);
  assert.match(src, /data-answer-preview/);
  assert.match(src, /data-e="answer" rows="2"/);
  assert.match(src, /describeRule\(scoringRuleFor/);
  assert.match(src, /data-e="blanks"/);
  assert.equal(newQuestion('math').blanks, '');
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
