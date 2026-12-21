// 「切题不丢」回归：原文对照只标真正丢失的内容（红底判据见 tools/lib/coverage-html.mjs）
// 2026-11-12：用户反馈语文第 24 题整篇阅读材料被标红「多半是切题时丢了」，
// 实际材料挂在材料组里、根本没丢。修法见 importer/coverage.js。
// 2026-11-23：校对页「文档原文」面板下线，判据挪到 tools/lib 继续当回归测量工具。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import { splitPaper } from '../src/modules/importer/index.js';
import { mergeDuplicateDrafts } from '../src/modules/importer/index.js';
import { finalizeSplit } from '../src/modules/importer/coverage.js';
import { diffHtml } from './lib/coverage-html.mjs';

const FIX = (name) => join(process.cwd(), 'tools', 'fixtures', name);
const redCount = (html) => (html.match(/#ffe0e0/g) ?? []).length;
const sourceOf = (r, q) => {
  const lines = r.lines ?? [];
  const start = Number(q.lineStart) || 0;
  const rawEnd = q.lineEnd == null ? NaN : Number(q.lineEnd);
  const end = Math.min(lines.length, Number.isFinite(rawEnd) ? rawEnd + 1 : start + 1);
  return lines.slice(start, end).join('\n');
};

await test('语文真实卷：29 题、第 24 题的红底归零（整篇材料不再被误报丢失）', () => {
  const r = splitPaper(readFileSync(FIX('语文春季高考2026.txt'), 'utf8'), { subject: 'chinese' });
  assert.equal(r.questions.length, 29);
  const q24 = r.questions.find((q) => Number(q.no) === 24);
  assert.ok(q24, '应切出第 24 题');
  assert.equal(redCount(diffHtml(sourceOf(r, q24), q24.ownedText)), 0);
  assert.ok(q24.ownedText.includes('牡丹') || q24.ownedText.includes('九百余年前'), '材料正文须计入已收纳文本');
  // 旧实现拿 stem 比，会把整篇材料标红
  assert.ok(redCount(diffHtml(sourceOf(r, q24), q24.stem)) > 0);
});

await test('语文/数学真实卷：全卷红底为 0，题目数不变，每题都有 ownedText', () => {
  for (const [file, subject, expected] of [
    ['语文春季高考2026.txt', 'chinese', 29],
    ['数学期末2026.txt', 'math', 30],
  ]) {
    if (!existsSync(FIX(file))) continue;
    const r = splitPaper(readFileSync(FIX(file), 'utf8'), { subject });
    assert.equal(r.questions.length, expected, file + ' 题数');
    let red = 0;
    for (const q of r.questions) {
      assert.ok(q.ownedText, '每题都要有 ownedText');
      red += redCount(diffHtml(sourceOf(r, q), q.ownedText));
    }
    assert.equal(red, 0, file + ' 不应再有误报红底');
  }
});

await test('英语专用管线：有原文对照但不回收行、不把材料塞进题干、不误报红底', () => {
  const file = FIX('英语春考2025-GLMOCR.txt');
  if (!existsSync(file)) return;
  const r = splitPaper(readFileSync(file, 'utf8'), { subject: 'english' });
  assert.ok(r.questions.length > 0);
  // P0-②：英语以前被 coverage.js 显式跳过，完全没有原文对照。现在按题号定位区间，
  // 但**只推断不回收**（散行多是 passage 正文或答案区，回收会把整篇文章塞进题干）。
  assert.equal((r.recoveredLines ?? []).length, 0, '英语不做散行回收');
  let withSource = 0;
  for (const q of r.questions) {
    assert.ok(q.ownedText, '英语题也要有 ownedText');
    assert.ok(!String(q.stem).includes('## 五、职场应用'), '不能把其它大题的内容并进题干');
    const src = sourceOf(r, q);
    if (src) withSource += 1;
    assert.equal(redCount(diffHtml(src, q.ownedText)), 0, `第 ${q.no} 题不该有误报红底`);
  }
  assert.ok(withSource > 0, '英语题现在应该能看到原文对照');
});

await test('其它科目（物理/历史/通用）也走同一收口，题目带 ownedText', () => {
  const raw = '1. 关于牛顿第三定律，下列说法正确的是（  ）\nA. 作用力大于反作用力\nB. 大小相等方向相反\n2. 简述能量守恒定律。\n';
  for (const subject of ['physics', 'history', 'general', 'math']) {
    const r = splitPaper(raw, { subject });
    assert.ok(r.questions.length >= 1, subject + ' 应切出题');
    for (const q of r.questions) assert.ok(q.ownedText, subject + ' 题缺 ownedText');
  }
});

await test('真·无主行自动回收到相邻题目，不再留给老师手工补', () => {
  const r = finalizeSplit({
    questions: [
      // lineEnd 是闭区间（coverage.js 的 coveredMask 会 +1），第 1 题只覆盖索引 1，
      // 这样索引 2 的孤行才会被当作无主行回收。
      { no: '1', stem: '题干一', options: [], lineStart: 1, lineEnd: 1 },
      { no: '2', stem: '题干二', options: [], lineStart: 4, lineEnd: 5 },
    ],
    lines: ['卷头说明', '1. 题干一', '这是一行被漏掉的原文内容', '2. 题干二', '结束'],
    warnings: [],
  }, 'math');
  assert.equal(r.recoveredLines.length, 1);
  assert.equal(r.recoveredLines[0].no, '1');
  assert.equal(r.questions[0].lineEnd, 2, '回收行索引 2 后，闭区间 lineEnd 应等于 2');
  assert.ok(r.questions[0].stem.includes('这是一行被漏掉的原文内容'), '回收内容须进题干');
  assert.ok(r.warnings.some((w) => w.includes('自动回收')));
  assert.equal(redCount(diffHtml(sourceOf(r, r.questions[0]), r.questions[0].ownedText)), 0);
});

await test('答案/解析、选项、版式行不会被误回收进题干', () => {
  const r = finalizeSplit({
    questions: [{ no: '1', stem: '题干一', options: ['A. 甲'], answer: 'A', solution: '因为甲正确', lineStart: 1, lineEnd: 2 }],
    lines: ['卷头', '1. 题干一', '【答案】A', '因为甲正确', 'A. 甲', '二、（本大题 5 分）', '立意：', '这是一行真丢的内容'],
    warnings: [],
  }, 'chinese');
  const stem = r.questions[0].stem;
  assert.ok(!stem.includes('【答案】'));
  assert.ok(!stem.includes('因为甲正确'));
  assert.ok(!stem.includes('A. 甲'));
  assert.ok(!stem.includes('二、'));
  assert.ok(!stem.includes('立意'));
  assert.ok(stem.includes('这是一行真丢的内容'), '只有真正无主的内容才回收');
});

await test('diffHtml：材料/选项/版式行不标红，真丢内容仍标红', () => {
  const owned = ['题干', 'A. 选项一', 'B. 选项二', '整段材料正文在这里', '答案A'].join('\n');
  const okHtml = diffHtml('1. 题干\nA. 选项一\nB. 选项二\n整段材料正文在这里\n【答案】A\n2. 题号行', owned);
  assert.equal(redCount(okHtml), 0, '已收纳与版式行都不该标红');
  const badHtml = diffHtml('1. 题干\n这句话真的在切题时丢掉了没有收回来', owned);
  assert.ok(redCount(badHtml) > 0, '真丢的内容仍要标红');
});


await test('汇编中的新卷标题切断上一题，但保留下一套卷全部题目并给出提示', () => {
  const raw = [
    '2021年山东省春季高考数学试题',
    '30. 末题题干',
    '(1) 末题第二问',
    '2020年山东省普通高校招生春季考试数学试题',
    '本试卷分卷一（选择题）和卷二（非选择题）两部分',
    '一、选择题（本大题共20个小题）',
    '1. 另一套卷第一题',
    'A. 选项甲',
    'B. 选项乙',
  ].join('\n');
  const r = splitPaper(raw, { subject: 'math' });
  assert.equal(r.questions.length, 2, '两套卷的题目都必须保留');
  const q30 = r.questions.find((q) => String(q.no) === '30');
  const q1 = r.questions.find((q) => String(q.no) === '1');
  assert.ok(q30 && q1, '前后两套卷的题目都应存在');
  assert.ok(!q30.stem.includes('2020年山东省'), '新卷标题不能进入上一题题干');
  assert.equal(q30.lineEnd, 2, '上一题原文区间必须截止在标题之前');
  assert.ok(q1.stem.includes('另一套卷第一题'), '新卷第一题不能丢失');
  assert.equal(r.paperBoundaries?.length, 1, '应记录一处分卷边界');
  assert.ok(r.warnings.some((w) => w.includes('疑似多套试卷分界')), '应提示老师分卷核对');
});

await test('语文专用管线：汇编新卷标题切断上一题并保留重启题号', () => {
  const raw = [
    '2021年山东省春季高考语文试题',
    '1. 第一套卷第一题题干',
    '2020年山东省春季高考语文试题',
    '一、现代文阅读',
    '1. 第二套卷第一题题干',
  ].join('\n');
  const r = splitPaper(raw, { subject: 'chinese' });
  assert.equal(r.paperBoundaries?.length, 1, '语文应识别一处分界');
  assert.equal(r.questions.length, 2, '两套卷同号题都要保留');
  assert.ok(!r.questions[0].stem.includes('2020年山东省'), '新卷标题不能污染上一题');
  assert.ok(r.questions[1].stem.includes('第二套卷第一题'), '新卷第一题不能丢失');
  assert.ok(r.warnings.some((w) => w.includes('疑似多套试卷分界')));
});

await test('英语专用管线：汇编新卷标题切断前一大题并保留重启题号', () => {
  const raw = [
    '2021年山东省春季高考英语试题',
    '一、英语知识运用',
    '1. First paper question',
    'A. option one',
    'B. option two',
    '2020年山东省春季高考英语试题',
    '一、英语知识运用',
    '1. Second paper question',
    'A. another option',
    'B. another option',
  ].join('\n');
  const r = splitPaper(raw, { subject: 'english' });
  assert.equal(r.paperBoundaries?.length, 1, '英语应识别一处分界');
  assert.equal(r.questions.length, 2, '两套卷同号题都要保留');
  assert.ok(!r.questions[0].stem.includes('2020年山东省'), '新卷标题不能进入上一题');
  assert.ok(r.questions[1].stem.includes('Second paper question'), '新卷第一题不能丢失');
  assert.ok(r.warnings.some((w) => w.includes('疑似多套试卷分界')));
});

await test('普通题干中的年份标题文字不会被误判为新卷边界', () => {
  const raw = [
    '2021年数学试题',
    '1. 阅读资料：',
    '2020年山东省普通高校招生春季考试数学试题',
    '这只是题干引用的资料标题，不是新卷起点。',
    '2. 第二题',
  ].join('\n');
  const r = splitPaper(raw, { subject: 'math' });
  assert.equal(r.paperBoundaries?.length ?? 0, 0, '后续第一道题不是1，不应触发分卷');
  assert.equal(r.questions.length, 2, '普通题目数量不应变化');
  assert.ok(r.questions[0].stem.includes('2020年山东省'), '原题干引用文字必须保留');
});


await test('汇编边界两侧的同号相似题不跨卷合并，同卷碎片仍可合并', () => {
  const firstPaperMain = {
    no: '1', stem: '已知函数 f(x)=x^2，求函数值。',
    options: ['A. 1'], lineStart: 1,
  };
  const firstPaperFragment = {
    no: '1', stem: '已知函数 f(x)=x^2，求函数值。',
    options: ['B. 2'], lineStart: 2,
  };
  const secondPaperQuestion = {
    no: '1', stem: '已知函数 f(x)=x^2，求函数值。',
    options: ['A. 3'], lineStart: 10,
  };
  const merged = mergeDuplicateDrafts(
    [firstPaperMain, firstPaperFragment, secondPaperQuestion],
    [{ title: '2020年试题', firstQuestionLine: 8 }],
  );
  assert.equal(merged.length, 2, '两套卷的同号题必须各自保留');
  assert.deepEqual(merged[0].options, ['A. 1', 'B. 2'], '同一套卷内的碎片仍应合并');
  assert.deepEqual(merged[1].options, ['A. 3'], '下一套卷的选项不能串入上一套卷');
});

await test('数学切题最后一题的闭区间不越过原文末行', () => {
  const r = splitPaper('1. 第一题题干\n2. 第二题题干\n第二题最后一行', { subject: 'math' });
  const last = r.questions.at(-1);
  assert.ok(last, '应切出最后一题');
  assert.equal(last.lineEnd, r.lines.length - 1);
});

await test('缺失区间推断采用 0-based 闭区间，最后一题覆盖到最后一行', () => {
  const r = finalizeSplit({
    questions: [
      { no: '1', stem: '题干一', options: [] },
      { no: '2', stem: '题干二', options: [] },
    ],
    lines: ['1. 题干一', '第一题末行', '2. 题干二', '第二题末行'],
    warnings: [],
  }, 'english');
  assert.deepEqual(r.questions.map((q) => [q.lineStart, q.lineEnd]), [[0, 1], [2, 3]]);
});
