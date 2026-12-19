import assert from 'node:assert/strict';
import { suggestForQuestion, suggestAll, supportsMathTopics } from '../src/modules/concept/auto-tag.js';

const concepts = [
  { id: 'c-fn', name: '函数与导数' },
  { id: 'c-ell', name: '椭圆' },
  { id: 'c-seq', name: '数列' },
  { id: 'c-prob', name: '概率与统计' },
  { id: 'c-geo', name: '立体几何' },
];

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n批量标知识点测试\n');

await test('导数题 → 函数与导数', () => {
  const s = suggestForQuestion({ stem: '已知函数$f(x)=x^3-3x$，求导数为零的点' }, concepts);
  assert.equal(s[0].conceptId, 'c-fn');
});
await test('椭圆题 → 椭圆（名字完全对上优先）', () => {
  const s = suggestForQuestion({ stem: '椭圆$\\frac{x^{2}}{a^{2}}+\\frac{y^{2}}{b^{2}}=1$的离心率' }, concepts);
  assert.equal(s[0].conceptId, 'c-ell');
  assert.equal(s[0].score, 3);
});
await test('数列题 → 数列', () => {
  const s = suggestForQuestion({ stem: '在等差数列$\\{a_n\\}$中，$S_n$是前$n$项和' }, concepts);
  assert.equal(s[0].conceptId, 'c-seq');
});
await test('立体几何题 → 立体几何', () => {
  const s = suggestForQuestion({ stem: '已知正三棱柱$ABC-A_1B_1C_1$棱长为4，求体积' }, concepts);
  assert.equal(s[0].conceptId, 'c-geo');
});
await test('认不出来的题 → 空建议（不瞎猜）', () => {
  assert.deepEqual(suggestForQuestion({ stem: '求$\\sqrt{5}$的值' }, concepts), []);
});
await test('没有知识点时不崩', () => {
  assert.deepEqual(suggestForQuestion({ stem: '椭圆的离心率' }, []), []);
  assert.deepEqual(suggestForQuestion({}, concepts), []);
});
await test('一题最多给 3 个建议', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `k${i}`, name: `函数${i}` }));
  const s = suggestForQuestion({ stem: '已知函数，求导数与单调区间' }, many);
  assert.ok(s.length <= 3);
});
await test('批量：每道题都带上原始已标知识点', () => {
  const r = suggestAll([{ id: 'q1', stem: '椭圆的离心率', conceptIds: ['x'] }], concepts);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].current, ['x']);
  assert.equal(r[0].questionId, 'q1');
});

// 2026 山东春季高考英语真题实测：a_?n 命中 "and"、sin|cos|tan 命中 "using"/"cost"/"standard"，
// 41 道英语题曾被自动挂上「数列」「三角函数」。话题词表是纯数学的，非数学题必须直接跳过。
await test('P0：非数学题不推荐数学知识点（英语/语文）', () => {
  const en = '- Excuse me. ______? It is standard practice, using and cost analysis.';
  for (const subject of ['english', 'chinese']) {
    assert.deepEqual(suggestForQuestion({ stem: en }, concepts, subject), [], `${subject} 不该拿到数学知识点`);
  }
  assert.equal(suggestForQuestion({ stem: '等差数列 a_n 求和' }, concepts, 'math')[0].name, '数列');
});

await test('P0：未分类 / 老数据（空 subject）仍按数学标注，不能被误关掉', () => {
  for (const s of ['math', 'unclassified', '', undefined]) {
    assert.equal(supportsMathTopics(s), true, `${JSON.stringify(s)} 应仍适用数学词表`);
  }
  for (const s of ['english', 'chinese']) assert.equal(supportsMathTopics(s), false);
  const hits = suggestForQuestion({ stem: '等差数列 a_n 求和' }, concepts, 'unclassified');
  assert.ok(hits.some((x) => x.conceptId === 'c-seq'), '未分类老数据仍应推荐数列');
});

await test('P0：英文单词不再误命中数学话题词', () => {
  // \bsin\b / a_\{?n\}? 收紧后，普通英文单词不该被当成三角函数 / 数列
  assert.deepEqual(suggestForQuestion({ stem: 'using and standard cost, a common phrase' }, concepts, 'math'), []);
  // 真数学写法仍命中（$a_{n}$ 命中数列话题 → c-seq）
  const mathHits = suggestForQuestion({ stem: '$\\sin x$ 与 $a_{n}$ 的单调性' }, concepts, 'math');
  assert.ok(mathHits.some((x) => x.conceptId === 'c-seq'), `真数学写法应仍推荐数列，实际 ${JSON.stringify(mathHits)}`);
});

await test('批量 suggestAll 逐题按自己的学科过滤', () => {
  const r = suggestAll([
    { id: 'q1', subject: 'math', stem: '等差数列 a_n 求和' },
    { id: 'q2', subject: 'english', stem: '等差数列 a_n 求和' },  // 即便内容像数学，学科是英语也不标
  ], concepts);
  assert.ok(r[0].suggestions.length > 0);
  assert.deepEqual(r[1].suggestions, []);
});
console.log(`\n通过 ${passed} 项\n`);
