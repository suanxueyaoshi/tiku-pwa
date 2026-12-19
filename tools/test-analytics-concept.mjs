import assert from 'node:assert/strict';
import { byConcept, weakestConcepts } from '../src/modules/analytics/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n按知识点学情测试\n');

const C = (id, name, parentId = null) => ({ id, name, parentId });
const concepts = [C('c1', '函数'), C('c2', '单调性', 'c1'), C('c3', '奇偶性', 'c1'), C('c4', '数列')];
const questions = {
  q1: { id: 'q1', conceptIds: ['c2'] },
  q2: { id: 'q2', conceptIds: ['c2', 'c3'] },
  q3: { id: 'q3', conceptIds: ['c4'] },
  q4: { id: 'q4', conceptIds: [] },
};
const ans = (qid, correct, auto = true) => ({ questionId: qid, correct, auto });
const attempts = [
  { studentName: '甲', answers: [ans('q1', true), ans('q2', false), ans('q3', true)] },
  { studentName: '乙', answers: [ans('q1', true), ans('q2', true), ans('q3', false)] },
];

await test('单题单知识点：答对率算对', () => {
  const rows = byConcept(attempts, questions, concepts, { rollup: false });
  const dan = rows.find((r) => r.conceptId === 'c2');
  assert.equal(dan.answered, 4, 'q1 两次 + q2 两次（q2 也挂了单调性）');
  assert.equal(dan.right, 3);
  assert.equal(dan.rightRate, 75);
});

await test('一题挂两个知识点：两边都记', () => {
  const rows = byConcept(attempts, questions, concepts, { rollup: false });
  assert.equal(rows.find((r) => r.conceptId === 'c3').answered, 2);
});

await test('父知识点含子孙（函数 = 单调性 + 奇偶性）', () => {
  const rows = byConcept(attempts, questions, concepts);
  const fn = rows.find((r) => r.conceptId === 'c1');
  assert.equal(fn.answered, 4, 'q1 两次 + q2 两次（q2 挂了两个子知识点，也只能算一次）');
  assert.equal(fn.right, 3);
  assert.equal(fn.rightRate, 75);
});

await test('没有作答的知识点不出现', () => {
  const only = byConcept(attempts, questions, [C('c9', '没人做的知识点')]);
  assert.equal(only.some((r) => r.conceptId === 'c9'), false, 'c9 没有作答，不该出现');
});

await test('待人工的题不算进答对率分母', () => {
  const a2 = [{ studentName: '丙', answers: [ans('q1', null, false)] }];
  const rows = byConcept(a2, questions, concepts, { rollup: false });
  const dan = rows.find((r) => r.conceptId === 'c2');
  assert.equal(dan.answered, 1);
  assert.equal(dan.manual, 1);
  assert.equal(dan.rightRate, 0, '分母为 0 时不崩，给 0');
});

await test('最弱知识点：按答对率升序', () => {
  const rows = byConcept(attempts, questions, concepts);
  const w = weakestConcepts(rows, 2);
  assert.ok(w.length >= 1);
  for (let i = 1; i < w.length; i++) assert.ok(w[i - 1].rightRate <= w[i].rightRate);
});

await test('知识点被删了也不丢数据（标"已删除"）', () => {
  const rows = byConcept(attempts, questions, []);
  assert.ok(rows.every((r) => r.name === '（知识点已删除）'));
  assert.equal(rows.length, 3, 'q1/q2 → c2,c3；q3 → c4');
});
console.log(`\n通过 ${passed} 项\n`);
