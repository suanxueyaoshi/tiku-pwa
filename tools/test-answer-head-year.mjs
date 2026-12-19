// 答案标题允许年份前缀（2022年参考答案）：真实 2022 卷答案键 0→29、切题 40→30。
// 回归约束：卷头「（本卷含参考答案）」不能腰斩、题内「答案：C」不能当标题。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const mod = (p) => pathToFileURL(join(ROOT, p)).href;
const { answerHeadStart, splitAnswerKey } = await import(mod('src/modules/importer/answer-split.js'));
const { splitPaper } = await import(mod('src/modules/importer/index.js'));
const { parseDocx } = await import(mod('src/modules/parser/index.js'));

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
};
console.log('\n答案标题年份前缀回归\n');

await test('年份前缀标题被识别', () => {
  const s = '1. 第一题（ ）\n2. 第二题（ ）\n2022年参考答案\n1. A 2. B';
  assert.ok(answerHeadStart(s) > 0);
  const a = splitAnswerKey(s);
  assert.ok(Object.keys(a.answers).length >= 2);
  assert.ok(!a.body.includes('2022年参考答案'));
});

await test('《卷名》+年份前缀也识别', () => {
  const s = '1. 第一题（ ）\n《2022山东卷》参考答案\n1. A';
  assert.ok(answerHeadStart(s) > 0, '《卷名》参考答案仍应命中');
});

await test('卷头「本卷含参考答案」不腰斩', () => {
  const s = '2027 年模拟卷（本卷含参考答案，请先做完再核对）\n1. 第一题（ ）\n2. 第二题（ ）';
  assert.equal(answerHeadStart(s), -1);
  assert.equal(splitPaper(splitAnswerKey(s).body).questions.length, 2);
});

await test('题内「答案：C」不当标题', () => {
  assert.equal(answerHeadStart('1．下列正确的是（ ）\n答案：C\n下一题'), -1);
});

await test('真实 2022 卷：答案键 0→29、切题 40→30', async () => {
  const p = join(ROOT, 'tools/eval/regression/2022/reference.docx');
  const r = await parseDocx(new Uint8Array(readFileSync(p)));
  const text = String(r.text ?? '');
  assert.ok(answerHeadStart(text) > 0, '年份前缀答案标题没命中');
  const a = splitAnswerKey(text);
  assert.equal(Object.keys(a.answers).length, 29, '答案键数量不对');
  assert.equal(splitPaper(a.body).questions.length, 30, '切题数不对');
});

console.log(`\n${passed}/5 通过\n`);
