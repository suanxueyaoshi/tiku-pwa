// 行首图片占位归属：Word 把上一题的图贴到下一题题号前时，图要还给上一题。
// 起因：2026 参考版 DOCX 原文「[[IMG:8]]12、已知角…」→ 第11题没图、第12题多图。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const mod = (p) => pathToFileURL(join(ROOT, p)).href;
const { splitPaper } = await import(mod('src/modules/importer/split-rules.js'));
const { parseDocx } = await import(mod('src/modules/parser/index.js'));
const { splitAnswerKey } = await import(mod('src/modules/importer/answer-split.js'));

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
};
console.log('\n图片占位归属回归\n');

const imgs = (q) => [...new Set([...String(q?.stem ?? '').matchAll(/\[\[IMG:(\d+)\]\]/g)].map((m) => m[1]))];

await test('行首图片占位归上一题', () => {
  const text = [
    '1. 如图所示，求函数图象（ ）',
    'A、a+b>1 B、ab>1',
    '[[IMG:5]]2. 已知角 α 的终边过点（3,4），则 sin α =（ ）',
    'A、1 B、-1 C、2 D、-2',
  ].join('\n');
  const qs = splitPaper(text).questions;
  assert.equal(qs.length, 2);
  assert.deepEqual(imgs(qs[0]), ['5'], '第1题应拿到行首的图');
  assert.deepEqual(imgs(qs[1]), [], '第2题不该拿到上一题的图');
});

await test('题号后行内图片仍归本题', () => {
  const text = [
    '一、选择题',
    '1. 已知 sin α = 3 cos α，则 cos² α 的值是（ ）[[IMG:1]]',
    'A、1 B、2 C、3 D、4',
  ].join('\n');
  const qs = splitPaper(text).questions;
  assert.equal(qs.length, 1);
  assert.deepEqual(imgs(qs[0]), ['1']);
});

await test('整行只有图片时仍按上下题归属', () => {
  const text = '1. 第一题（ ）\n[[IMG:2]]\n2. 第二题（ ）';
  const qs = splitPaper(text).questions;
  assert.deepEqual(imgs(qs[0]), ['2'], '夹在题干与下一题之间的图应归当前题');
});

await test('真实 2026 DOCX：第11题拿回 IMG:8，第12题不再多图', async () => {
  const p = join(ROOT, 'tools/eval/regression/2026/reference.docx');
  const r = await parseDocx(new Uint8Array(readFileSync(p)));
  const qs = splitPaper(splitAnswerKey(String(r.text ?? '')).body).questions;
  assert.equal(qs.length, 30);
  const q11 = qs.find((q) => String(q.no) === '11');
  const q12 = qs.find((q) => String(q.no) === '12');
  assert.deepEqual(imgs(q11), ['8'], '第11题应拿到函数图象');
  assert.ok(!imgs(q12).includes('8'), '第12题不该拿到第11题的图');
});

console.log(`\n${passed}/4 通过\n`);
