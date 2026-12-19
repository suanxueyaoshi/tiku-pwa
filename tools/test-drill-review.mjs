import assert from 'node:assert/strict';
import { nextState, INTERVALS } from '../src/modules/drill/review.js';

const DAY = 24 * 60 * 60 * 1000;
let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n错题间隔复习\n');

test('答错回到第 0 档，明天复习', () => {
  const s = nextState({ stage: 3, rightStreak: 2 }, false, 1000);
  assert.equal(s.stage, 0);
  assert.equal(s.rightStreak, 0);
  assert.equal(s.nextReviewAt, 1000 + DAY);
});

test('FSRS：答对后稳定性与间隔递增，且不是固定 1/3/7/14', () => {
  let s = {};
  const days = [];
  for (let i = 0; i < 4; i += 1) {
    s = nextState(s, true, i === 0 ? 0 : (s.nextReviewAt ?? 0));
    days.push(s.intervalDays);
    assert.ok(s.intervalDays >= 1);
    assert.ok(s.stability > 0);
  }
  assert.ok(days[days.length - 1] > days[0], '间隔应随稳定性增长');
  assert.ok(new Set(days).size >= 2, '不应是固定间隔');
});

test('FSRS：连续答对可毕业，答错会回落', () => {
  let s = {};
  for (let i = 0; i < 10 && !s.mastered; i += 1) {
    s = nextState(s, true, i === 0 ? 0 : (s.nextReviewAt ?? 0));
  }
  assert.equal(s.mastered, true, '多次稳定复习后应毕业');
  const lapse = nextState({ ...s, mastered: false, nextReviewAt: 0 }, false, 0);
  assert.equal(lapse.mastered, false);
  assert.ok(lapse.intervalDays >= 1 && lapse.stability < s.stability, '答错稳定性应下降');
});

console.log(`\n通过 ${passed} 项\n`);
