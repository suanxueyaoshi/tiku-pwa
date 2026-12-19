// 真实卷格式回归：答案文档无标题、同行双区间、选项公式图回填、对照误报
// 背景（2026-11-09 实测《24级期末考试数学试卷A》）：
//   ① 答案页开头是「（卷 A）」，没有「参考答案」标题 → 以前一条答案都取不到
//   ② 「1-5：ACBAC   6-10：DBCDB」同一行两段 → 以前只有第一段生效，6-10/16-20 静默丢失
//   ③ 选项里的公式小图 OCR 结果只回填题干 → 选项只剩「B.」→（见图）
//   ④ tanA 被包成 $\tanA$ 后，对照页误报「题里多出：$tanA $」
import assert from 'node:assert/strict';
import { test } from './lib/harness.mjs';
import { splitAnswerKey } from '../src/modules/importer/answer-split.js';
import { replaceImageMarkersWithLatex } from '../src/modules/importer/markers.js';
import { diffText } from '../src/modules/proof/diff.js';

const ANSWER_DOC = `（卷 A）
一、选择题（本题共 20 小题，每小题 3 分，共 60 分）
1-5：ACBAC            6-10：DBCDB
11-15：CBAAB         16-20：CCAAD
二、填空题（本题共 5 个小题，每小题 4 分，共 20 分）
21：[ − 4, − 2]
22：f(x) = x2
23： [[IMG:0]]
25：-13
三、简答题（本题共 5 个小题，每小题 8 分，共 40 分）
29:解（1）：f(x) = (m − 3)x + 5`;

const PAPER = `一、选择题
1.已知集合 A={1,2}，则 ( )
A.{1} B.{2} C.{1,2} D.∅
2.若 m>n，则 ( )
A.m+1>n+1 B.-m>-n C.3-m>3-n D.m-5<n-5
3.函数 f(x)=x2 的减区间 ( )
A.R B.(0,+∞) C.(-∞,0) D.[0,+∞)`;

await test('答案文档没有「参考答案」标题也能整篇识别', () => {
  const r = splitAnswerKey(ANSWER_DOC);
  assert.ok(Object.keys(r.answers).length >= 20, `答案条数应 ≥20，实际 ${Object.keys(r.answers).length}`);
  assert.equal(r.answers['14']?.answer, 'A');
});

await test('同一行两段区间都解析（6-10、16-20 不丢）', () => {
  const r = splitAnswerKey(ANSWER_DOC);
  assert.equal(r.answers['6']?.answer, 'D');
  assert.equal(r.answers['10']?.answer, 'B');
  assert.equal(r.answers['16']?.answer, 'C');
  assert.equal(r.answers['20']?.answer, 'D');
});

await test('填空题答案与图片占位/解答过程区分', () => {
  const r = splitAnswerKey(ANSWER_DOC);
  assert.equal(r.answers['21']?.answer, '[ − 4, − 2]');
  assert.equal(r.answers['23'], undefined, '[[IMG:0]] 不能当答案');
  assert.equal(r.answers['29'], undefined, '「解（1）：」不能当答案');
});

await test('真卷子不会被当成答案文档腰斩', () => {
  const r = splitAnswerKey(PAPER);
  assert.equal(Object.keys(r.answers).length, 0);
  assert.equal(r.body.length, PAPER.length, '正文应完整保留');
});

await test('选项里的公式图能回填成 LaTeX', () => {
  const m = new Map([[7, '\\frac{3}{4}'], [8, '\\frac{\\pi}{2}']]);
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  assert.equal(norm(replaceImageMarkersWithLatex('B.[[IMG:7]]', m)), 'B. $\\frac{3}{4}$');
  assert.equal(norm(replaceImageMarkersWithLatex('C.  [[IMG:8]]', m)), 'C. $\\frac{\\pi}{2}$');
});

await test('公式包裹不再被当成「题里多出」', () => {
  const d = diffText('已知 tanA = ( )', '已知 $\\tanA = ( )$');
  assert.deepEqual(d.parsed.filter((x) => x.kind === 'extra' && x.text.trim()), []);
});

await test('真差异仍然报出来', () => {
  const d = diffText('已知 tanA = ( )', '已知 tanB = ( )');
  assert.ok(d.source.some((x) => x.kind === 'missing' && x.text.includes('tanA')));
});

await test('数学答案标题 / 紧凑填空 / A【解析】都能分离', () => {
  const doc = `数学试题
1. 已知集合 A={1}，则（ ）
A.{1} B.{2}
数学答案
1.A【解析】由题意可知，故选A．
21. 2 22. 2π 23. 24. 25. 0
21. 2【解析】线段AB的中点代入得m=2．
26.解：（1）由题意得x=1．`;
  const r = splitAnswerKey(doc);
  assert.ok(!r.body.includes('数学答案'), '答案段不能留在正文');
  assert.equal(r.answers['1']?.answer, 'A');
  assert.equal(r.answers['1']?.solution?.includes('故选A'), true);
  assert.equal(r.answers['21']?.answer, '2', '紧凑填空不能被解析块污染');
  assert.equal(r.answers['22']?.answer, '2π');
  assert.equal(r.answers['23'], undefined);
  assert.equal(r.answers['26']?.solution?.startsWith('解：'), true);
});
