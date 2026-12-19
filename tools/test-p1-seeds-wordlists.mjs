// P1-①② 回归：SEEDS 重复键修复 + 语文/英语各自知识点词表
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh } from './lib/harness.mjs';
import * as auth from '../src/modules/auth/index.js';
import * as concept from '../src/modules/concept/index.js';
import { seedPlanOf, seedCountOf } from '../src/modules/concept/index.js';
import { suggestForQuestion, topicsForSubject, supportsMathTopics } from '../src/modules/concept/auto-tag.js';
import { wordlistFor, subjectsWithWordlists } from '../src/modules/concept/wordlists.js';

console.log('\nP1 知识点种子 / 分科词表回归\n');

/* ---------------- ① SEEDS 不再有重复键 ---------------- */

const SEED_SRC = readFileSync(new URL('../src/modules/concept/index.js', import.meta.url), 'utf8');
const SEED_BLOCK = /const SEEDS = \{([\s\S]*?)\n\};/.exec(SEED_SRC)?.[1] ?? '';

await test('① SEEDS 里 chinese / english / math 各只定义一次（重复键 bug 不复发）', () => {
  assert.ok(SEED_BLOCK, '得能读到 SEEDS 字面量');
  for (const subject of ['chinese', 'english', 'math']) {
    const hits = [...SEED_BLOCK.matchAll(new RegExp(`^\\s{2}${subject}:\\s*\\[`, 'gm'))];
    assert.equal(hits.length, 1, `${subject} 定义了 ${hits.length} 次，后者会静默覆盖前者`);
  }
});

await test('① 英语「听力」种子回来了，三科方案都读得到', () => {
  const en = seedPlanOf('english');
  const listening = en.find((x) => x.parent === '听力');
  assert.ok(listening, 'english 的种子里必须有「听力」一级节点');
  assert.deepEqual(listening.children, ['短对话', '长对话', '独白']);
  assert.ok(seedPlanOf('chinese').length >= 5);
  assert.ok(seedPlanOf('math').length >= 10);
  assert.equal(seedPlanOf('physics').length, 0, '没铺的科目诚实返回空');
  assert.equal(concept.subjectsWithSeeds().length, 3);
});

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await test('① seed(english) 真能把「听力/短对话」写进库，且数量与方案一致', async () => {
  const r = await concept.seed('english');
  assert.equal(r.skipped, false);
  assert.equal(r.created, seedCountOf('english'), '铺出来的条数必须等于只读方案算出来的条数');
  const rows = await concept.list({ subject: 'english' });
  const names = rows.map((x) => x.name);
  assert.ok(names.includes('听力'), '「听力」父节点真的存在');
  assert.ok(names.includes('短对话') && names.includes('长对话') && names.includes('独白'));
  assert.equal(new Set(names).size, names.length, '合并后不能有同名重复节点');
});

/* ---------------- ② 分科词表 ---------------- */

const MATH_CONCEPTS = [
  { id: 'c-seq', name: '数列' },
  { id: 'c-tri', name: '三角函数' },
  { id: 'c-ell', name: '椭圆' },
];
const ZH_CONCEPTS = [
  { id: 'z-idiom', name: '成语' },
  { id: 'z-essay', name: '写作' },
  { id: 'z-read', name: '主旨概括' },
];
const EN_CONCEPTS = [
  { id: 'e-grammar', name: '语法' },
  { id: 'e-listen', name: '听力' },
  { id: 'e-read', name: '阅读理解' },
];

await test('② 词表按学科隔离：数学表不外借、语文英语各有自己的表', () => {
  assert.deepEqual(subjectsWithWordlists().sort(), ['chinese', 'english']);
  assert.ok(topicsForSubject('math').length > 10);
  assert.equal(topicsForSubject('english'), wordlistFor('english'));
  assert.equal(topicsForSubject('chinese'), wordlistFor('chinese'));
  assert.equal(topicsForSubject('physics'), null, '没词表的学科诚实返回 null');
  assert.equal(topicsForSubject('unclassified'), topicsForSubject('math'), '老数据仍按数学兜底');
  assert.equal(supportsMathTopics('english'), false, 'P0 的学科守卫不能松');
});

await test('② 英语卷里嵌着 and/cost/using，仍不会被挂上「数列/三角函数」', () => {
  const en = '- Excuse me. ______? It is standard practice, using and cost analysis.';
  for (const subject of ['english', 'chinese']) {
    assert.deepEqual(suggestForQuestion({ stem: en }, MATH_CONCEPTS, subject), [], `${subject} 不能拿数学知识点`);
  }
  assert.deepEqual(suggestForQuestion({ stem: en }, EN_CONCEPTS, 'english'), [], '没有信号词就别瞎推荐');
});

await test('② 语文题命中语文词表：成语 / 写作 / 主旨概括', () => {
  const a = suggestForQuestion({ stem: '下列句子中加点成语使用正确的一项是' }, ZH_CONCEPTS, 'chinese');
  assert.equal(a[0].conceptId, 'z-idiom');
  const b = suggestForQuestion({ stem: '请以「答案」为题目写一篇议论文，不少于 800 字' }, ZH_CONCEPTS, 'chinese');
  assert.equal(b[0].conceptId, 'z-essay');
  assert.deepEqual(suggestForQuestion({ stem: '成语使用正确的一项' }, MATH_CONCEPTS, 'chinese'), [], '语文题不拿数学知识点');
});

await test('② 英语题命中英语词表：语法填空 / 听力 / 英文短语', () => {
  const a = suggestForQuestion({ stem: '语法填空：用所给词的适当形式填空' }, EN_CONCEPTS, 'english');
  assert.equal(a[0].conceptId, 'e-grammar');
  const b = suggestForQuestion({ stem: '第一部分 听力（短对话、长对话、独白）' }, EN_CONCEPTS, 'english');
  assert.equal(b[0].conceptId, 'e-listen');
  const c = suggestForQuestion({ stem: 'Reading comprehension: what is the main idea of the passage?' }, EN_CONCEPTS, 'english');
  assert.equal(c[0].conceptId, 'e-read', '带空格的英文短语要能命中');
  assert.deepEqual(suggestForQuestion({ stem: '椭圆的离心率' }, MATH_CONCEPTS, 'english'), [], '英语题不拿数学知识点');
});

await test('② 数学 / 未分类老数据仍走数学词表，行为不变', () => {
  assert.equal(suggestForQuestion({ stem: '在等差数列 a_n 中求 S_n' }, MATH_CONCEPTS, 'math')[0].conceptId, 'c-seq');
  assert.equal(suggestForQuestion({ stem: '在等差数列 a_n 中求 S_n' }, MATH_CONCEPTS, 'unclassified')[0].conceptId, 'c-seq');
  assert.equal(suggestForQuestion({ stem: '椭圆的离心率' }, MATH_CONCEPTS)[0].conceptId, 'c-ell');
});
