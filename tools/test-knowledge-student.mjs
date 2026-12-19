// 学生版知识地图：掌握度计算 + 页面/刷题接线
// 用法：node tools/test-knowledge-student.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildGraph } from '../src/modules/concept/graph.js';
import {
  masteryFromAttempts, masteryPct, masteryColor, masteryText, masteryMapToRates,
} from '../src/modules/concept/mastery.js';

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n学生版知识地图\n');

const nodes = [
  { id: 'a', name: '集合' }, { id: 'b', name: '函数' },
  { id: 'c', name: '导数' }, { id: 'd', name: '概率' },
];
const graph = buildGraph(nodes, [
  { from: 'a', to: 'b', type: 'prereq' },
  { from: 'b', to: 'c', type: 'prereq' },
  { from: 'a', to: 'd', type: 'prereq' },
]);

test('掌握度：答对/答错按知识点累计，父知识点自动汇总', () => {
  const attempts = [
    { id: 't1', answers: [{ questionId: 'q1', conceptIds: ['b'], correct: true }] },
    { id: 't2', answers: [
      { questionId: 'q2', conceptIds: ['b'], correct: false },
      { questionId: 'q3', conceptIds: ['c'], correct: null },
    ] },
    { id: 't3', answers: [{ questionId: 'q4', conceptIds: ['b'], correct: true }] },
  ];
  const m = masteryFromAttempts(attempts, graph);
  assert.equal(m.get('b').answered, 4);
  assert.equal(m.get('b').right, 2);
  assert.equal(m.get('b').wrong, 1);
  assert.equal(m.get('b').manual, 1);
  assert.equal(m.get('b').rate, 0.667);
  assert.equal(m.get('a').answered, 4, '父知识点应汇总子知识点的作答（含 c 的待判）');
  assert.equal(m.get('a').right, 2);
  assert.equal(m.get('a').manual, 1);
  assert.equal(m.get('a').rate, 0.667);
  assert.equal(m.get('c').manual, 1);
  assert.equal(m.get('c').rate, null, '待判不计入分母');
  assert.equal(m.get('d').rate, null);
});

test('掌握度：同一作答挂两个知识点（父子）只算一次', () => {
  const attempts = [{ id: 't1', answers: [{ questionId: 'q1', conceptIds: ['a', 'b'], correct: true }] }];
  const m = masteryFromAttempts(attempts, graph);
  assert.equal(m.get('a').answered, 1);
  assert.equal(m.get('b').answered, 1);
  assert.equal(m.get('a').rate, 1);
});

test('掌握度：旧作答没有 conceptIds 时回退题库字段', () => {
  const attempts = [{ id: 't1', answers: [{ questionId: 'q9', correct: true }] }];
  const m = masteryFromAttempts(attempts, graph, { questionMap: { q9: { conceptIds: ['c'] } } });
  assert.equal(m.get('c').answered, 1);
  assert.equal(m.get('c').rate, 1);
});

test('百分比 / 颜色 / 文案', () => {
  assert.equal(masteryPct(0.667), 67);
  assert.equal(masteryPct(null), null);
  assert.equal(masteryColor(0.9), '#16a34a');
  assert.equal(masteryColor(0.6), '#d97706');
  assert.equal(masteryColor(0.2), '#dc2626');
  assert.equal(masteryColor(null), '#98a2b3');
  assert.match(masteryText({ rate: 0.667, answered: 3, manual: 1 }), /67%/);
  assert.equal(masteryText(null), '还没练过');
});

test('给 recommend 的映射只保留有数据的点', () => {
  const m = masteryFromAttempts([{ id: 't1', answers: [{ questionId: 'q', conceptIds: ['b'], correct: true }] }], graph);
  const rates = masteryMapToRates(m);
  assert.equal(rates.b, 1);
  assert.equal(rates.c, undefined);
});

const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

test('页面接线：学生模式、掌握度、去刷题', () => {
  const src = read('screens/knowledge.js');
  assert.match(src, /masteryFromAttempts/);
  assert.match(src, /data-kdrill/);
  assert.match(src, /知识地图/);
  assert.match(src, /masteryMapToRates/);
});

test('学生首页有知识地图入口', () => {
  assert.match(read('screens/student-home.js'), /data-go="knowledge"/);
});

test('刷题页能接住知识地图带来的范围', () => {
  assert.match(read('screens/drill.js'), /tiku\.drill\.preset/);
});

test('作答记录开始存 conceptIds（以后算掌握用）', () => {
  assert.match(read('modules/practice/index.js'), /conceptIds: \[\.\.\.\(question\.conceptIds/);
});

test('学生菜单包含知识地图', () => {
  assert.match(read('modules/shell/index.js'), /'knowledge'/);
});

console.log(`\n通过 ${passed} 项\n`);
