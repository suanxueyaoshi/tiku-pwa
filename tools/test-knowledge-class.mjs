// 班级掌握热力：按班成员筛作答 + 班级聚合 + 页面接线
// 用法：node tools/test-knowledge-class.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildGraph } from '../src/modules/concept/graph.js';
import { masteryFromAttempts, attemptsOfMembers, masteryPct } from '../src/modules/concept/mastery.js';

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n班级掌握热力\n');

const graph = buildGraph(
  [{ id: 'a', name: '集合' }, { id: 'b', name: '函数' }],
  [{ from: 'a', to: 'b', type: 'prereq' }],
);
const members = [{ studentId: 's1', name: '张三' }, { studentId: 's2', name: '李四' }];
const attempts = [
  { id: 't1', ownerId: 's1', studentName: '张三', answers: [{ questionId: 'q1', conceptIds: ['b'], correct: true }] },
  { id: 't2', ownerId: 's2', studentName: '李四', answers: [{ questionId: 'q2', conceptIds: ['b'], correct: false }] },
  { id: 't3', ownerId: 's9', studentName: '外班', answers: [{ questionId: 'q3', conceptIds: ['b'], correct: true }] },
];

test('按班成员筛作答：ownerId 优先，外班排除', () => {
  const mine = attemptsOfMembers(attempts, members);
  assert.equal(mine.length, 2);
  assert.ok(!mine.some((a) => a.ownerId === 's9'));
});

test('老作答没有 ownerId：按 studentName 兜底', () => {
  const old = [{ id: 't', studentName: '张三', answers: [{ questionId: 'q', conceptIds: ['b'], correct: true }] }];
  assert.equal(attemptsOfMembers(old, members).length, 1);
});

test('班级掌握：两个人一對一错 = 50%，人数 2', () => {
  const m = masteryFromAttempts(attemptsOfMembers(attempts, members), graph);
  const b = m.get('b');
  assert.equal(b.answered, 2);
  assert.equal(b.right, 1);
  assert.equal(b.rate, 0.5);
  assert.equal(b.studentCount, 2);
  assert.equal(masteryPct(b.rate), 50);
  assert.equal(m.get('a').rate, 0.5, '父知识点汇总');
});

test('班级掌握：同一学生多次作答不会把人头算多', () => {
  const twice = [
    { id: 't1', ownerId: 's1', answers: [{ questionId: 'q1', conceptIds: ['b'], correct: true }] },
    { id: 't2', ownerId: 's1', answers: [{ questionId: 'q2', conceptIds: ['b'], correct: false }] },
  ];
  const m = masteryFromAttempts(twice, graph);
  assert.equal(m.get('b').answered, 2);
  assert.equal(m.get('b').studentCount, 1);
});

const src = readFileSync(new URL('../src/screens/knowledge.js', import.meta.url), 'utf8');
test('页面接线：班级下拉 + 班级掌握 + 聚合函数', () => {
  assert.match(src, /data-kclassmode/);
  assert.match(src, /data-kclass/);
  assert.match(src, /loadClassMastery/);
  assert.match(src, /attemptsOfMembers/);
  assert.match(src, /班级掌握/);
});

console.log(`\n通过 ${passed} 项\n`);
