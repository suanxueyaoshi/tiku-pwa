import { seedDemo } from './fixtures-demo.mjs';
// 只导入答案：解析 / 匹配 / 写回（待校对 + 最近一批已入库）
// 用法：node tools/test-answers.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import { parseAnswerText, pairsFromRows, matchAnswers, normalizeNo, cleanAnswer } from '../src/modules/importer/answers.js';
import { splitPaper, parseInlineAnswerBlocks } from '../src/modules/importer/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\n只导入答案\n');

/* ---------- 解析 ---------- */

await test('题号归一：第1题 / 1. / 全角１ 都能认', () => {
  assert.equal(normalizeNo('第 1 题'), '1');
  assert.equal(normalizeNo('１２'), '12');
  assert.equal(normalizeNo('1、'), '1');
  assert.equal(normalizeNo(''), '');
});

await test('答案归一：去掉"答案："和行尾标点', () => {
  assert.equal(cleanAnswer('答案：B。'), 'B');
  assert.equal(cleanAnswer(' -1<x<3，'), '-1<x<3');
});

await test('文本：每行「题号 答案」', () => {
  const r = parseAnswerText('1 B\n2 A\n21 -1<x<3');
  assert.equal(r.pairs.length, 3);
  assert.deepEqual(r.pairs[0], { no: '1', answer: 'B' });
  assert.equal(r.pairs[2].answer, '-1<x<3');
});

await test('文本：一行多组「1.B 2.A 3.C」', () => {
  const r = parseAnswerText('1.B 2.A 3.C');
  assert.deepEqual(r.pairs.map((p) => p.no + p.answer), ['1B', '2A', '3C']);
});

await test('文本：区间「1-5 BCDAB」', () => {
  const r = parseAnswerText('1-5 BCDAB');
  assert.deepEqual(r.pairs.map((p) => p.no + p.answer), ['1B', '2C', '3D', '4A', '5B']);
});

await test('文本：同一行四组区间都认（2022 山东春考真题答案表格）', () => {
  const r = parseAnswerText('1-5 ADCBC 6-10 ADBCB 11-15 CBABC 16-20 ADBDA');
  assert.equal(r.pairs.length, 20, '四组区间共 20 题，一条都不能丢');
  assert.deepEqual(r.pairs.map((p) => p.no + p.answer), [
    '1A', '2D', '3C', '4B', '5C',
    '6A', '7D', '8B', '9C', '10B',
    '11C', '12B', '13A', '14B', '15C',
    '16A', '17D', '18B', '19D', '20A',
  ]);
});

await test('文本：带冒号的同行双区间仍正常（旧格式不回归）', () => {
  const r = parseAnswerText('1-5：ACBAC 6-10：DBCDB');
  assert.equal(r.pairs.length, 10);
  assert.equal(r.pairs[9].no + r.pairs[9].answer, '10B');
});

await test('文本：题号一行、答案一行', () => {
  const r = parseAnswerText('1 2 3\nB A C');
  assert.equal(r.format, 'two-row');
  assert.deepEqual(r.pairs.map((p) => p.no + p.answer), ['1B', '2A', '3C']);
});

await test('文本：重复题号只留第一次，并给出提醒', () => {
  const r = parseAnswerText('1 A\n1 B');
  assert.deepEqual(r.pairs, [{ no: '1', answer: 'A' }]);
  assert.ok(r.warnings.some((w) => w.includes('两次')));
});

await test('表格：有「题号 / 答案」表头', () => {
  const r = pairsFromRows([
    ['题号', '答案'],
    ['1', 'B'],
    ['2', 'AC'],
  ]);
  assert.equal(r.format, 'table');
  assert.deepEqual(r.pairs.map((p) => p.no + p.answer), ['1B', '2AC']);
});

await test('表格：没有表头，两列「题号, 答案」', () => {
  const r = pairsFromRows([['1', 'B'], ['2', 'C'], ['3', 'D']]);
  assert.equal(r.pairs.length, 3);
});

await test('表格：整行粘在一起也能扫出「1.B」', () => {
  const r = pairsFromRows([['1.B 2.A 3.C']]);
  assert.equal(r.pairs.length, 3);
});

/* ---------- 匹配 ---------- */

await test('匹配：对上 / 没对上 / 重号分开报', () => {
  const m = matchAnswers(
    [{ no: '1', answer: 'B' }, { no: '2', answer: 'C' }, { no: '9', answer: 'D' }],
    [{ id: 'a', no: '1' }, { id: 'b', no: '2' }, { id: 'c', no: '2' }],
  );
  assert.equal(m.matched.length, 1);
  assert.equal(m.ambiguous.length, 1);
  assert.deepEqual(m.unmatched, ['9']);
});

await test('答案键：同题号跨试卷时不自动串填，指定批次后只写目标试卷', async () => {
  await proof.addDrafts([
    { no: '991', stem: '答案匹配测试 A', type: 'fill', answer: '', batchId: 'ANSWER-SCOPE-A' },
    { no: '991', stem: '答案匹配测试 B', type: 'fill', answer: '', batchId: 'ANSWER-SCOPE-B' },
    { no: '991', stem: '答案匹配测试无批次', type: 'fill', answer: '' },
  ]);
  const all = await proof.applyAnswerKey({ '991': { answer: 'A' } });
  assert.equal(all.filled, 0);
  assert.deepEqual(all.ambiguous, ['991']);
  const scoped = await proof.applyAnswerKey({ '991': { answer: 'A' } }, { batchId: 'ANSWER-SCOPE-A' });
  assert.equal(scoped.filled, 1);
  const unbatched = await proof.applyAnswerKey({ '991': { answer: 'B' } }, { batchId: null });
  assert.equal(unbatched.filled, 1);
  const drafts = await proof.list({ status: 'pending' });
  const testDrafts = drafts.filter((d) => String(d.stem ?? '').startsWith('答案匹配测试'));
  assert.equal(testDrafts.find((d) => d.batchId === 'ANSWER-SCOPE-A')?.answer, 'A');
  assert.equal(testDrafts.find((d) => d.batchId === 'ANSWER-SCOPE-B')?.answer, '');
  assert.equal(testDrafts.find((d) => !d.batchId)?.answer, 'B');
  await proof.removeDrafts(testDrafts.map((d) => d.id));
});

/* ---------- 写回 ---------- */

await test('写回：只填待校对的答案，不自动入库', async () => {
  await proof.addDrafts([
    { no: '1', stem: '第一题', type: 'fill', answer: '', batchId: 'B1' },
    { no: '2', stem: '第二题', type: 'fill', answer: '', batchId: 'B1' },
  ]);
  const res = await proof.applyAnswers([{ no: '1', answer: 'A' }, { no: '2', answer: 'B' }]);
  assert.equal(res.pendingMatched, 2);
  assert.equal(res.approvedMatched, 0);
  const list = await proof.list();
  assert.equal(list.find((d) => d.no === '1').answer, 'A');
  assert.equal(list.find((d) => d.no === '2').answer, 'B');
  assert.equal((await proof.stats()).pending, 2, '不该自动入库');
  assert.equal((await bank.list({})).total, 0);
});

await test('写回：已入库的只在勾选时更新，且只更新最近一批', async () => {
  // 旧批次（已入库，答案 OLD）
  await proof.addDrafts([{ no: '1', stem: '旧批次的题', type: 'fill', answer: 'OLD', batchId: 'B-OLD' }]);
  const oldDraft = (await proof.list()).find((d) => d.stem === '旧批次的题');
  const oldRes = await proof.approve(oldDraft.id);
  const oldQid = oldRes.questionId;

  await sleep(5);

  // 新批次（已入库 1 道 + 待校对 1 道）
  await proof.addDrafts([
    { no: '1', stem: '新批次的题', type: 'fill', answer: '', batchId: 'B-NEW' },
    { no: '2', stem: '新批次待校对', type: 'fill', answer: '', batchId: 'B-NEW' },
  ]);
  const newDraft = (await proof.list()).find((d) => d.stem === '新批次的题');
  const newRes = await proof.approve(newDraft.id);
  const newQid = newRes.questionId;

  const res = await proof.applyAnswers(
    [{ no: '1', answer: 'NEW' }, { no: '2', answer: 'TWO' }],
    { updateApproved: true },
  );
  assert.equal(res.pendingMatched, 1);
  assert.equal(res.approvedMatched, 1);
  assert.equal(res.approvedBatch, 'B-NEW');

  assert.equal((await bank.get(newQid)).parts[0].answer, 'NEW', '最近一批应更新');
  assert.equal((await bank.get(oldQid)).parts[0].answer, 'OLD', '旧批次不能动');
  assert.equal((await proof.get(newDraft.id)).answer, '', '草稿本身不用改');
});

const { parseCsv } = await import('../src/modules/importer/xlsx.js');
await test('CSV 文件：解析成二维表再取答案', () => {
  const rows = parseCsv('题号,答案\n1,B\n2,C');
  const r = pairsFromRows(rows);
  assert.deepEqual(r.pairs.map((p) => p.no + p.answer), ['1B', '2C']);
});

/* ---------- 界面接线 ---------- */
const screenSrc = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/batch.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/answer-fix.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/answers-ui.js', import.meta.url), 'utf8');
await test('导入页有「只导入答案」入口，且支持 3 种文件', () => {
  assert.match(screenSrc, /data-answer-file/);
  assert.match(screenSrc, /data-answer-apply/);
  assert.match(screenSrc, /\.xlsx/);
  assert.match(screenSrc, /parseAnswerText/);
  assert.match(screenSrc, /proof\.applyAnswers/);
});

await test('连续答案：同一行 1. A    2. B 也能拆', () => {
  assert.deepEqual(parseInlineAnswerBlocks('【答案】1. A    2. B'), { 1: 'A', 2: 'B' });
});
await test('连续答案：1.A 2.B 和 1.A2.B 也能拆', () => {
  assert.deepEqual(parseInlineAnswerBlocks('【答案】1.A 2.B'), { 1: 'A', 2: 'B' });
  assert.deepEqual(parseInlineAnswerBlocks('【答案】1.A2.B'), { 1: 'A', 2: 'B' });
});
await test('数学卷：同一行连续答案各归各题', () => {
  const sp = splitPaper('1. 1+1=\nA.1\nB.2\n2. 2+2=\nA.2\nB.4\n【答案】1.B 2.B', { subject: 'math' });
  assert.equal(sp.questions[0].answer, 'B');
  assert.equal(sp.questions[1].answer, 'B');
});

await test('解析里的 B./C. 不能混进上一题选项', () => {
  const sp = splitPaper('1. 1+1=（ ）\nA. 1\nB. 2\nC. 3\nD. 4\n【答案】A\n【解析】\nB. 2 错误\n2. 2+2=（ ）\nA. 2\nB. 4\nC. 6\nD. 8', { subject: 'math' });
  assert.equal(sp.questions[0].options.length, 4);
  assert.equal(sp.questions[1].options.length, 4);
  assert.ok(sp.questions[0].solution.includes('2 错误'));
});

await test('x2/x3 自动上标，x+2 不动', async () => {
  const { fixMathPowers } = await import('../src/modules/importer/mathify.js');
  assert.equal(fixMathPowers('$x2$'), '$x^{2}$');
  assert.equal(fixMathPowers('$x3 + x$'), '$x^{3} + x$');
  assert.equal(fixMathPowers('$x + 2$'), '$x + 2$');
});

await test('OCR 答案表格：2022 山东春考真题四组区间全认、无题号 0 误报', async () => {
  const { parseOcrAnswerText } = await import('../src/screens/import/answers-ui.js');
  const rec = JSON.parse(readFileSync('tools/eval/regression/2022/ocr/2022-p009.json', 'utf8'));
  const pairs = await parseOcrAnswerText(rec.text);
  const byNo = new Map(pairs.map((p) => [p.no, p.answer]));
  assert.equal(byNo.get('1'), 'A', '1-5 ADCBC → 第1题 A');
  assert.equal(byNo.get('5'), 'C');
  assert.equal(byNo.get('6'), 'A', '6-10 ADBCB → 第6题 A');
  assert.equal(byNo.get('10'), 'B');
  assert.equal(byNo.get('11'), 'C', '11-15 CBABC');
  assert.equal(byNo.get('15'), 'C');
  assert.equal(byNo.get('16'), 'A', '16-20 ADBDA');
  assert.equal(byNo.get('20'), 'A');
  assert.ok(!byNo.has('0'), '解答里的 0.01 不能被抓成第 0 题');
});

console.log(`\n通过 ${passed} 项\n`);
