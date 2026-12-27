// 跨页题判定 + 合并/撤销的回归测试。
//
// 背景：PDF 里一道题横跨两页非常常见（尤其解答题），切题按题号走，
// 上一页末尾那半道会变成一道「没有答案、末尾断在逗号」的残题，
// 下一页的续写又被切成另一条 —— 于是题库里多出一道半道题。
// 判据必须保守：宁可漏合并（老师手点），也不要错合并。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { judgePair, findCrossPagePairs, partitionPairs, describePairs, pageSpanOf } from '../src/modules/proof/cross-page.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

/** 造一条草稿 */
const d = (o = {}) => ({
  id: o.id ?? 'd1',
  no: o.no ?? null,
  stem: o.stem ?? '',
  options: o.options ?? [],
  answer: o.answer ?? '',
  page: o.page ?? null,
  type: o.type ?? 'solve',
  paper: { key: o.paper ?? 'p1' },
});

/* ---------- 该合并的 ---------- */

await test('跨页：上一页断在逗号、下一页没有新题号 → merge', () => {
  const a = d({ id: 'a', no: '21', page: 3, stem: '已知函数 f(x)=x^{2}-2ax+3，' });
  const b = d({ id: 'b', no: null, page: 4, stem: '当 a=1 时求 f(x) 在 [0,3] 上的最值。' });
  const r = judgePair(a, b);
  assert.equal(r?.verdict, 'merge');
  assert.match(r.reason, /标点|括号/);
});

await test('跨页：断在开括号中间（下一页是括号里的话）', () => {
  const a = d({ id: 'a', no: '9', page: 2, stem: '下列说法正确的是（' });
  const b = d({ id: 'b', no: null, page: 3, stem: 'A. 若 a>b 则 a²>b²' });
  assert.equal(judgePair(a, b)?.verdict, 'merge');
});

await test('跨页：选择题选项排到下一页（上一题只有 A、B）', () => {
  const a = d({ id: 'a', no: '5', page: 6, type: 'choice', stem: '下列各式中最小的是', options: ['A. 2^{0.3}', 'B. 0.3^{2}'] });
  const b = d({ id: 'b', no: null, page: 7, type: 'choice', stem: 'C. log₂0.3\nD. 0.3^{0.5}' });
  const r = judgePair(a, b);
  assert.equal(r?.verdict, 'merge');
  assert.match(r.reason, /选项/);
});

await test('跨页：上一页末尾没写完（无句末标点）且下一页没题号 → merge', () => {
  const a = d({ id: 'a', no: '18', page: 4, stem: '设数列 {a_n} 满足 a_{n+1}=2a_n+1' });
  const b = d({ id: 'b', no: null, page: 5, stem: '（1）证明 {a_n+1} 是等比数列' });
  assert.equal(judgePair(a, b)?.verdict, 'merge');
});

await test('小问标记（1）算继续，不当成新题开头', () => {
  const a = d({ id: 'a', no: '20', page: 8, stem: '已知椭圆 C：x²/4+y²=1，' });
  const b = d({ id: 'b', no: null, page: 9, stem: '（2）过点 P(1,0) 的直线交 C 于 A、B 两点。' });
  assert.equal(judgePair(a, b)?.verdict, 'merge');
});

/* ---------- 不该合并的 ---------- */

await test('不合并：两题同一页', () => {
  const a = d({ id: 'a', no: '1', page: 2, stem: '已知集合 A={1,2}，' });
  const b = d({ id: 'b', no: '2', page: 2, stem: '函数 f(x)=lg(x-1) 的定义域是（  ）' });
  assert.equal(judgePair(a, b), null);
});

await test('不合并：下一页明确是新题号', () => {
  const a = d({ id: 'a', no: '3', page: 2, stem: '已知向量 a=(1,2)，' });
  const b = d({ id: 'b', no: '4', page: 3, stem: '4. 若 a⊥b，则实数 m=' });
  assert.equal(judgePair(a, b), null);
});

await test('不合并：下一页是大题标题', () => {
  const a = d({ id: 'a', no: '10', page: 2, stem: '下列说法正确的是，' });
  const b = d({ id: 'b', no: null, page: 3, stem: '二、填空题（每题 5 分）' });
  assert.equal(judgePair(a, b), null);
});

await test('不合并：上一题已经有答案（说明读全了）', () => {
  const a = d({ id: 'a', no: '7', page: 2, stem: '已知 tanα=2，', answer: 'B' });
  const b = d({ id: 'b', no: null, page: 3, stem: '则 sin2α=' });
  assert.equal(judgePair(a, b), null);
});

await test('不合并：选项已经满 4 个（选择题完整）', () => {
  const a = d({ id: 'a', no: '2', page: 2, type: 'choice', stem: '下列函数是奇函数的是', options: ['A. x²', 'B. x³', 'C. cosx', 'D. |x|'] });
  const b = d({ id: 'b', no: null, page: 3, stem: 'C. 后面还有内容' });
  assert.equal(judgePair(a, b), null);
});

await test('不合并：不是紧挨着的下一页（差 2 页）', () => {
  const a = d({ id: 'a', no: '1', page: 2, stem: '已知 a+b=3，' });
  const b = d({ id: 'b', no: null, page: 4, stem: '求 ab 的最大值。' });
  assert.equal(judgePair(a, b), null);
});

await test('不合并：两份不同的卷（跨卷边界不能配）', () => {
  const a = d({ id: 'a', no: '22', page: 5, paper: 'A 卷', stem: '已知函数 f(x)=lnx，' });
  const b = d({ id: 'b', no: null, page: 6, paper: 'B 卷', stem: '求 f(x) 的单调区间。' });
  assert.equal(judgePair(a, b), null);
});

await test('不合并：没有页码（Word 导入读不到页）', () => {
  const a = d({ id: 'a', no: '1', page: null, stem: '已知 a+b=3，' });
  const b = d({ id: 'b', no: null, page: null, stem: '求 ab 的最大值。' });
  assert.equal(judgePair(a, b), null);
});

await test('不自动合并：上一页写完了、下一页只是零碎说明（最多提示）', () => {
  const a = d({ id: 'a', no: '15', page: 3, stem: '因此所求最大值为 12。' });
  const b = d({ id: 'b', no: null, page: 4, stem: '注：本题可用导数法另解。' });
  const r = judgePair(a, b);
  assert.notEqual(r?.verdict, 'merge');           // 写完了就不该自动合
});

/* ---------- 建议 vs 自动 ---------- */

await test('只建议：上一页已写完，但下一页没有题号（可能漏了小问）', () => {
  const a = d({ id: 'a', no: '22', page: 5, stem: '已知函数 f(x)=x^{2}-2x+3。' });
  const b = d({ id: 'b', no: null, page: 6, stem: '（1）求 f(x) 的最小值' });
  const r = judgePair(a, b);
  assert.equal(r?.verdict, 'suggest');
  assert.match(r.reason, /小问/);
});

await test('不合并：下一页有自己的题号（哪怕文字看不出是新题）', () => {
  // 切题通常已把题号从 stem 里剥掉，所以判据不能只看文字开头
  const a = d({ id: 'a', no: '3', page: 2, stem: '已知 a>0 且 a≠1' });
  const b = d({ id: 'b', no: '4', page: 3, stem: '计算 log₂8 的值' });
  assert.equal(judgePair(a, b), null);
});

await test('partitionPairs 把自动与建议分开', () => {
  const pairs = [
    { verdict: 'merge', reason: 'x', a: {}, b: {} },
    { verdict: 'suggest', reason: 'y', a: {}, b: {} },
  ];
  const p = partitionPairs(pairs);
  assert.equal(p.auto.length, 1);
  assert.equal(p.suggest.length, 1);
});

await test('describePairs 出人话摘要', () => {
  const s = describePairs([
    { verdict: 'merge', a: {}, b: {} },
    { verdict: 'suggest', a: {}, b: {} },
  ]);
  assert.match(s, /1 处跨页题已自动合并/);
  assert.match(s, /1 处疑似跨页/);
});

/* ---------- 整卷扫描 ---------- */

await test('findCrossPagePairs 只配对相邻两条', () => {
  const list = [
    d({ id: '1', no: '1', page: 1, stem: '第一题，' }),
    d({ id: '2', no: null, page: 2, stem: '第一题的续写。' }),
    d({ id: '3', no: '2', page: 2, stem: '第二题：下列正确的是（  ）' }),
  ];
  const pairs = findCrossPagePairs(list);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].a.id, '1');
  assert.equal(pairs[0].b.id, '2');
});

/* ---------- 「看原页」要一次给足 ---------- */

await test('pageSpanOf：单页题只给一页', () => {
  assert.deepEqual(pageSpanOf({ page: 4, pageEnd: 4 }).pages, [4]);
  assert.deepEqual(pageSpanOf({ page: 4 }).pages, [4]);
});

await test('pageSpanOf：跨页题给两页（真题里 16/30 道题跨页）', () => {
  const s = pageSpanOf({ page: 7, pageEnd: 8 });
  assert.deepEqual(s.pages, [7, 8]);
  assert.equal(s.from, 7);
  assert.equal(s.to, 8);
});

await test('pageSpanOf：最多 3 页，防切题把好几页揉成一道', () => {
  assert.deepEqual(pageSpanOf({ page: 2, pageEnd: 9 }).pages, [2, 3, 4]);
});

await test('pageSpanOf：pageEnd 比 page 小时按单页处理（脏数据不炸）', () => {
  assert.deepEqual(pageSpanOf({ page: 6, pageEnd: 3 }).pages, [6]);
});

await test('pageSpanOf：没有页码时退回第 1 页', () => {
  assert.deepEqual(pageSpanOf({}).pages, [1]);
});

/* ---------- 接线：证明「死函数」已经接上 ---------- */

const proofSrc = readFileSync(new URL('../src/modules/proof/index.js', import.meta.url), 'utf8');
const importerSrc = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');
const toolbarSrc = readFileSync(new URL('../src/screens/proof/toolbar.js', import.meta.url), 'utf8');
const screenSrc = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');

await test('接线：crossPageCandidates 改成按原卷顺序配对', () => {
  assert.match(proofSrc, /const scoped = batchId[\s\S]{0,180}rows\.filter/);
  assert.match(proofSrc, /findCrossPagePairs\(sortByPaperOrder\(scoped\)\)/);
});

await test('接线：合并带撤销快照，且能撤销', () => {
  assert.ok(proofSrc.includes('mergedFrom'), '合并要留下快照才能撤销');
  assert.ok(proofSrc.includes('export async function unmergeDraft'), '撤销合并的入口不能少');
  assert.ok(proofSrc.includes('export async function autoMergeCrossPage'), '自动合并的入口不能少');
});

await test('接线：导入时自动合并（不让老师自己发现半道题）', () => {
  assert.match(importerSrc, /proof\.autoMergeCrossPage\(\)/);
  assert.match(importerSrc, /crossPage\.summary/);
  assert.match(readFileSync(new URL('../src/modules/proof/cross-page.js', import.meta.url), 'utf8'), /跨页题已自动合并/);
});

await test('接线：校对页有手动入口与撤销按钮', () => {
  assert.ok(toolbarSrc.includes('data-cross-page'), '工具栏要有跨页合并按钮');
  assert.ok(screenSrc.includes('data-unmerge'), '合并后的题要有撤销按钮');
  assert.ok(screenSrc.includes('unmergeDraft'), '撤销要真的调模块');
});

await test('接线：旧的「只建议不合并」实现已经删掉', () => {
  assert.ok(!proofSrc.includes('只建议，不自动合并'), '注释与实现都要改口');
  assert.ok(!/crossPageCandidates[\s\S]{0,400}?Number\(b\.page\) <= Number\(a\.page\)/.test(proofSrc),
    '旧的按页码/题号粗排逻辑应已换成纯函数判据');
});

await test('接线：导入时记 pageEnd（否则「看原页」只给半道题）', () => {
  assert.match(importerSrc, /pageEnd/, 'createDrafts 要算结束页');
  assert.match(readFileSync(new URL('../src/modules/importer/build-draft.js', import.meta.url), 'utf8'), /pageEnd/);
  assert.match(proofSrc, /pageEnd:/, 'addDrafts 要落进草稿');
});

await test('接线：「看原页」用 pageSpanOf，跨页会一起渲染', () => {
  const src = readFileSync(new URL('../src/screens/proof/source-page.js', import.meta.url), 'utf8');
  assert.match(src, /pageSpanOf/);
  assert.match(src, /stitchImages/, '多页要拼成一张给老师看');
});

console.log(`\n${passed} 项通过`);
