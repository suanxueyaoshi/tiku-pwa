// 错例包回归转换：纯函数测试，不依赖真实导出的包。
import assert from 'node:assert/strict';
import { packToRegression, casesFromPack, formatSummary } from './eval/feedback-import.mjs';

let passed = 0;
const ok = (name, fn) => { fn(); passed += 1; console.log('ok - ' + name); };

const pack = {
  format: 'tiku-feedback-v1',
  exportedAt: '2026-12-02T00:00:00.000Z',
  appVersion: 'test',
  count: 3,
  cases: [1, 2, 3].map((i) => ({
    id: `d${i}`, no: String(i), sourceFile: '2021.pdf', page: i,
    changeLog: [
      { field: 'stem', before: `第${i}题 log_a8 的值`, after: `第${i}题 log_8a 的值`, reason: '', at: i },
      { field: 'answer', before: 'B', after: 'C', reason: 'answer-wrong', at: i },
    ],
  })),
};

ok('逐条改动都变成回归用例，保留题号与改前改后', () => {
  const cases = casesFromPack(pack);
  assert.equal(cases.length, 6);
  assert.equal(cases[0].before, '第1题 log_a8 的值');
  assert.equal(cases[0].after, '第1题 log_8a 的值');
  assert.equal(cases[1].reason, 'answer-wrong');
});

ok('攒出可复用改法，选项字母单改被挡住', () => {
  const r = packToRegression(pack, { now: 1000 });
  assert.equal(r.format, 'tiku-feedback-regression-v1');
  assert.equal(r.caseCount, 6);
  assert.equal(r.memory.rules.length, 1);
  assert.equal(r.memory.rules[0].from, 'log_a8');
  assert.equal(r.memory.rules[0].hits, 3);
});

ok('摘要不承诺「模型越用越聪明」', () => {
  const text = formatSummary(packToRegression(pack, { now: 1000 }));
  assert.match(text, /只给建议，老师点采用才写草稿/);
  assert.doesNotMatch(text, /越用越聪明|自动变准/);
});

console.log(`\n${passed}/${passed} passed`);
