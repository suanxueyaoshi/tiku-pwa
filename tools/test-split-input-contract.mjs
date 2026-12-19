// 守卫：切题器输入契约——卷末答案区不再靠调用方记得摘。
// 实测 2025春考数学.docx：裸调从 58 题（29 题 + 29 条答案碎片）回到 29 题。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocx } from '../src/modules/parser/index.js';
import { splitAnswerKey } from '../src/modules/importer/answer-split.js';
import { splitPaper } from '../src/modules/importer/split-rules.js';

let pass = 0;
const test = async (name, fn) => {
  try { await fn(); pass += 1; console.log('ok  ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
};

const docxPath = new URL('./fixtures/2025春考数学.docx', import.meta.url);

await test('裸调 splitPaper：全文 29 题、答案带出、有摘答案区提示', async () => {
  const parsed = await parseDocx(new Uint8Array(readFileSync(docxPath)));
  const got = splitPaper(parsed.text, { subject: 'math' });
  assert.equal(got.questions.length, 29, '不能把答案区的题号切成题');
  assert.deepEqual(got.questions.map((q) => q.no), Array.from({ length: 29 }, (_, i) => String(i + 1)));
  assert.equal(Object.keys(got.answerKey ?? {}).length, 29, '答案要随结果带出');
  assert.equal(got.answerKey['1'].answer, 'C');
  assert.ok(got.warnings.some((w) => w.includes('卷末参考答案区已摘出')), '要明写摘了答案区');
  assert.ok(!got.warnings.some((w) => w.includes('没读到参考答案')), '答案已拿到，不该再误报缺答案');
});

await test('摘过答案区的 body 再切：幂等，仍是 29 题', async () => {
  const parsed = await parseDocx(new Uint8Array(readFileSync(docxPath)));
  const { body } = splitAnswerKey(parsed.text);
  const got = splitPaper(body, { subject: 'math' });
  assert.equal(got.questions.length, 29);
  assert.ok(!got.warnings.some((w) => w.includes('卷末参考答案区已摘出')));
});

const raw = (lines) => lines.join('\n');

await test('没有参考答案标题的卷子：回退的伪题段被剔除', async () => {
  const text = raw([
    '1．已知实数 x，求 x 的取值范围。',
    '2．设函数 f(x)=x²，求 f(1)。',
    '3．解方程 x²=4。',
    '1．C',
    '2．B',
    '3．A',
  ]);
  const got = splitPaper(text, { subject: 'math' });
  assert.equal(got.questions.length, 3, '答案字母不能变成题目');
  assert.ok(got.warnings.some((w) => w.includes('答案区伪题')));
});

await test('章节模式题号重启但题干正常：重号保留，不被误剔除', async () => {
  const text = raw([
    '1．已知 x=1，求 y 的值。',
    '2．已知 x=2，求 y 的值。',
    '1．已知 x=3，求 y 的值。',
    '2．已知 x=4，求 y 的值。',
  ]);
  const got = splitPaper(text, { subject: 'math' });
  assert.equal(got.questions.length, 4);
  assert.deepEqual(got.questions.map((q) => q.no), ['1', '2', '1', '2']);
  assert.ok(!got.warnings.some((w) => w.includes('答案区伪题')));
});

console.log(`\n${pass}/4 通过`);
