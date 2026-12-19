// 一图对一题：卷首说明/小数不能抢题号，自动切图必须切到题目本身。
// 真卷证据：2022 山东春季高考数学第 1 页有「1.本试卷…」「2.本次考试…」「0.01.」，
// 旧版按题号找框取第一个匹配，第 1、2 题切出来的是考试说明。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isQuestionStartLine } from '../src/modules/parser/pdf.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

await test('真卷说明行不是题号（不然第 1、2 题会切到说明上）', () => {
  assert.equal(isQuestionStartLine('1.本试卷分卷一(选择题)和卷二(非选择题)两部分，满分120分'), false);
  assert.equal(isQuestionStartLine('2.本次考试允许使用函数型计算器，凡使用计算器的题目'), false);
  assert.equal(isQuestionStartLine('0.01.'), false);
  assert.equal(isQuestionStartLine('3.答案写在答题卡上'), false);
  assert.equal(isQuestionStartLine('4.考试时间120分钟'), false);
});

await test('真正的题号行仍被识别（含全角点、顿号、拆行题号）', () => {
  assert.equal(isQuestionStartLine('1.已知集合M={1,2},N={2,3,x},若M=N,则实数x的值是'), true);
  assert.equal(isQuestionStartLine('2．已知a>b，则下列不等式成立的是'), true);
  assert.equal(isQuestionStartLine('26、(本小题7分)已知函数f(x)'), true);
  assert.equal(isQuestionStartLine('1.2023年某地高考数学卷第 1 题'), true, '题干以年份/数字开头不能误杀');
  assert.equal(isQuestionStartLine('7.'), true, '题号单独一行也要认');
  assert.equal(isQuestionStartLine('12'), false);
});

await test('自动切图只取指定题号，并且同号时取更高的题框', () => {
  const src = readFileSync(new URL('../src/screens/proof/source-page.js', import.meta.url), 'utf8');
  assert.match(src, /onlyPages:\s*pages/, '只渲染本题所在页，别为一切题重画整份卷');
  assert.match(src, /pageCache/, '页图与题号框缓存复用');
  assert.match(src, /\.filter\(\(b\) => String\(b\.no \?\? ''\) === wanted\)/, '仍按题号二次确认');
  assert.match(src, /\.sort\(\(a, b\) => b\.h - a\.h\)\[0\]/, '同号漏网时取更高的真题目框');
  const pdf = readFileSync(new URL('../src/modules/parser/pdf.js', import.meta.url), 'utf8');
  assert.match(pdf, /onlyPages\s*=\s*null/, 'PDF 渲染支持只画指定页');
  assert.match(pdf, /out\.push\(\{\s*page:\s*p,/, '输出带真实页码，指定页切图不会把页码算错');
});

await test('老草稿里切错的图会自动重切，老师手动重裁的不被覆盖', () => {
  const screen = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
  assert.match(screen, /SOURCE_CROP_VERSION\s*=\s*2/);
  assert.match(screen, /d\.sourceCropVersion !== SOURCE_CROP_VERSION/, '旧图标为过期');
  assert.match(screen, /sourceCropVersion:\s*SOURCE_CROP_VERSION/, '重切后打版本号');
  assert.match(screen, /if \(d\.sourceCrop && !stale\) return/, '已有新图直接跳过，不重复渲染 PDF');
});

console.log(`\n通过 ${passed} 项\n`);
