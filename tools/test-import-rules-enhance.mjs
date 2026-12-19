// 录入规则增强回归测试：逐题置信度 / 自动规则决策 / 导入前体检 / 跨批次查重
// 四项都是纯本地规则，不联网、不写库；这里锁住核心行为，防止回潮。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  confidenceDetail, annotateQuestions, autoDecide, preflight,
  findDuplicates, similarity, DUP_THRESHOLD,
} from '../src/modules/importer/rules.js';
import { splitPaper } from '../src/modules/importer/index.js';

test('P0-A 逐题置信度：好题高分、坏题扣分并给原因', () => {
  const good = confidenceDetail({ no: '1', stem: '已知集合A={x|x>1}求A∩B', options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'], answer: 'B', type: 'choice' });
  assert.equal(good.score, 100, '完整选择题满分');
  assert.equal(good.level, 'high');
  assert.equal(good.why.length, 0);

  const bad = confidenceDetail({ stem: 'x', options: [], answer: '', type: 'choice', no: '' });
  assert.ok(bad.score < 70, '残缺题应低分');
  assert.ok(bad.why.some((x) => /题干过短/.test(x)));
  assert.ok(bad.why.some((x) => /选项/.test(x)));
  assert.ok(bad.why.some((x) => /答案/.test(x)));
  assert.equal(bad.level, 'low');

  const essay = confidenceDetail({ stem: '写一篇关于春天的作文', type: 'essay', subject: 'chinese', answer: '' });
  assert.ok(!essay.why.some((x) => /答案/.test(x)), '语文作文没答案是设计使然，不罚');
});

test('P0-A 注入：切题出口让语文/英语/数学三管线都带置信度', () => {
  const math = splitPaper('1. 已知集合A求交集（ ）\nA.1 B.2 C.3 D.4\n答案：1.B');
  assert.ok(math.questions.length >= 1);
  for (const q of math.questions) {
    assert.equal(typeof q.confidence, 'number', '每题有 confidence');
    assert.ok(Array.isArray(q.confidenceWhy), '每题有原因数组');
  }
  const cn = splitPaper('语文试卷\n1. 补写名句：蒹葭苍苍，____。\n1-1 白露为霜', { subject: 'chinese' });
  assert.ok(cn.questions.length >= 1);
  assert.equal(typeof cn.questions[0].confidence, 'number', '语文题也有置信度');
});

test('P0-A annotateQuestions 幂等（重复注入不叠加扣分）', () => {
  const arr = [{ stem: '已知集合A求A∩B的值', options: ['A. 1', 'B. 2'], answer: 'A', type: 'choice', no: '1' }];
  annotateQuestions(arr);
  const first = arr[0].confidence;
  annotateQuestions(arr);
  assert.equal(arr[0].confidence, first, '再注入一次分数不变');
});

test('P0-B 自动决策：按卷面特征选规则，不给用户开关', () => {
  const withRange = autoDecide('1. 题一\n2. 题二\n3. 题三\n1-3 ABC');
  assert.equal(withRange.decision.rangeAnswer, true, '有区间答案→自动展开');
  assert.equal(withRange.decision.looseNumber, true, '有题号→宽松识别');
  assert.ok(withRange.applied.length >= 2);
  assert.match(withRange.summary, /自动启用/);

  const noOpts = autoDecide('这是一段没有题号的自由文本');
  assert.equal(noOpts.decision.looseNumber, false, '没题号→不开题号规则');
});

test('P1-B 体检：适合度分级 + 噪声/乱码/答案格式识别', () => {
  const clean = preflight('2024数学模拟卷\n1. 求A∩B（ ）\nA.1 B.2 C.3 D.4\n答案：1.B');
  assert.equal(clean.level, 'good', '干净卷子适合直接切');
  assert.ok(clean.score >= 80);
  assert.ok(clean.formats.some((f) => /行内答案/.test(f)), '认出行内答案');

  const dirty = preflight('注意事项：满分150分\n姓名：____\nGGGG乱码\ufffd');
  assert.ok(dirty.score < clean.score, '脏卷分数更低');
  assert.ok(dirty.noiseCount >= 2, '数出噪声行');
  assert.ok(dirty.bad > 0, '数出乱码');
  assert.equal(dirty.level, 'poor');
  assert.ok(dirty.auto, '体检附带自动规则决策');
});

test('P1-A 相似度：同题不同空格/标点鲁棒，换题不误报', () => {
  const a = '已知函数 f(x)=x²-3x，求它的单调递增区间';
  const b = '已知函数fx=x²-3x求它的单调递增区间';
  const c = '简述细胞膜的结构与功能';
  assert.ok(similarity(a, b) >= DUP_THRESHOLD, '同题应相似');
  assert.ok(similarity(a, c) < DUP_THRESHOLD, '不同题不该相似');
});

test('P1-A 跨批次查重：只与真实题库比对、命中给三选所需信息', () => {
  const questions = [
    { no: '1', stem: '已知函数fx=x²-3x求它的单调递增区间' },
    { no: '2', stem: '某班有45名学生参加春考' },
  ];
  const bank = [
    { id: 'q1', no: 'Q-1024', stem: '已知函数 f(x)=x²-3x，求它的单调递增区间', tags: ['函数', '单调性'] },
  ];
  const hits = findDuplicates(questions, bank);
  assert.equal(hits.length, 1, '只命中一道');
  assert.equal(hits[0].no, '1');
  assert.equal(hits[0].bankId, 'q1');
  assert.ok(hits[0].similarity >= DUP_THRESHOLD);
  assert.ok(Array.isArray(hits[0].tags));
  assert.equal(findDuplicates(questions, []).length, 0, '空题库不误报');
});

test('界面接入：预览含体检/可信度列/查重区，且查重三选不写库', () => {
  const one = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
  assert.match(one, /preflight\?\.\(cutBody\)/, '切题前调体检');
  assert.match(one, /体检 \$\{health\.score\}/, '展示体检分');
  assert.match(one, /自动选好切题规则/, '透明告知自动决策，用户零操作');
  assert.match(one, /可信度/, '预览有可信度列');
  assert.match(one, /data-cf-why|cf-why/, '低分显示原因');
  assert.match(one, /findDuplicates\(parsed, rows\)/, '与题库真实比对');
  assert.match(one, /data-dup-act="skip"/, '查重给跳过');
  assert.match(one, /data-dup-act="keep"/, '查重给仍导入');
  assert.match(one, /data-dup-act="tag"/, '查重给只并标签');
  assert.match(one, /不替你删改|人工闸门/, '明确不自动删改');
});

test('覆盖率：置信度在三管线共同出口 finalizeSplit 注入', () => {
  const cov = readFileSync(new URL('../src/modules/importer/coverage.js', import.meta.url), 'utf8');
  assert.match(cov, /annotateQuestions\(questions, \{ thresholds: calibration \}\)/, '三管线共同出口注入');
  assert.match(cov, /evaluateQuestions\(questions, \{ sourceOf, thresholds: calibration \}\)/, '独立评估层在同一出口注入');
});
