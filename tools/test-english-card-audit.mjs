// P0-③ 英语入库校验/校对预览 + P0-⑦ 题解错位检测与 lastDroppedChars 回归
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { validateCard } from '../src/modules/importer/card.js';
import { toCard } from '../src/modules/importer/card.js';
import { auditDraft } from '../src/modules/proof/audit.js';
import { englishAnswerHtml, englishSolutionHtml, mathStr } from '../src/modules/render/index.js';
import { splitPaperChinese, lastDroppedChars } from '../src/modules/importer/chinese.js';

console.log('\n英语题卡校验 / 题解错位回归\n');

const mk = (q) => toCard({ title: '测试', subject: q.subject ?? 'english', questions: [q] });

/* ---------------- ③ 题卡校验 ---------------- */

await test('英语阅读没挂材料 → 提示；挂了材料 → 不提示', () => {
  const q = { no: '21', subject: 'english', type: 'reading', stem: 'What does the author mean?', options: ['A. a', 'B. b'], answer: 'A' };
  const r1 = validateCard(mk({ ...q }));
  assert.ok(r1.warnings.some((w) => w.includes('没挂材料')), '应提示篇章可能丢了');
  const r2 = validateCard(mk({ ...q, materialId: 'G1' }));
  assert.ok(!r2.warnings.some((w) => w.includes('没挂材料')));
});

await test('英语句子被误包成 $…$ → 提示（这是历史乱码事故的根源）', () => {
  const r = validateCard(mk({
    no: '1', subject: 'english', type: 'choice',
    stem: '$Excuse me. ______?$', options: ['A. a', 'B. b'], answer: 'A',
  }));
  assert.ok(r.warnings.some((w) => w.includes('误当成公式')));
  assert.equal(r.ok, true, '只提示，不拦截入库');
});

await test('英语正文的美元符号 $5 不被误判成公式污染', () => {
  const r = validateCard(mk({
    no: '1', subject: 'english', type: 'choice',
    stem: 'The book costs $5 and it is worth reading.', options: ['A. a', 'B. b'], answer: 'A',
  }));
  assert.ok(!r.warnings.some((w) => w.includes('误当成公式')), JSON.stringify(r.warnings));
});

await test('书面表达没解析 → 提示（行业质检规范：答案可略，解析必填）', () => {
  const r = validateCard(mk({ no: '1', subject: 'english', type: 'writing', stem: 'Write an email to Peter.', options: [] }));
  assert.ok(r.warnings.some((w) => w.includes('解析')));
  const r2 = validateCard(mk({ no: '1', subject: 'english', type: 'writing', stem: 'Write an email to Peter.', options: [], solution: '【范文】\nDear Peter, ...' }));
  assert.ok(!r2.warnings.some((w) => w.includes('没有解析')));
});

await test('语法填空答案是单个字母 → 提示（可能是选择题答案填错）', () => {
  const r = validateCard(mk({ no: '46', subject: 'english', type: 'grammar', stem: 'He ___ (go) there.', options: [], answer: 'B', materialId: 'G1' }));
  assert.ok(r.warnings.some((w) => w.includes('单个字母')));
  const r2 = validateCard(mk({ no: '46', subject: 'english', type: 'grammar', stem: 'He ___ (go) there.', options: [], answer: 'went', materialId: 'G1' }));
  assert.ok(!r2.warnings.some((w) => w.includes('单个字母')));
});

await test('语文专属校验没被英语分支干扰', () => {
  const r = validateCard(mk({ no: '1', subject: 'chinese', type: 'modern', stem: '这段文字里出现了 $ 污染符号', options: [] }));
  assert.ok(r.errors.some((e) => e.includes('数学化污染')));
});

/* ---------------- ⑥ 答案格式校验接线（card + audit 同口径） ---------------- */

await test('题卡校验：答案字母超出选项范围 → 提示（原本完全漏检）', () => {
  const r = validateCard(mk({
    no: '1', subject: 'english', type: 'choice',
    stem: 'Which one is correct?', options: ['A. a', 'B. b'], answer: 'F',
  }));
  assert.ok(r.warnings.some((w) => w.includes('超出')), JSON.stringify(r.warnings));
  assert.equal(r.ok, true, '只提示，绝不拦截入库');
});

await test('题卡校验：七选五答案写成 H → 提示', () => {
  const r = validateCard(mk({
    no: '31', subject: 'english', type: 'seven', materialId: 'G1',
    stem: 'Choose the best sentence.', options: ['A. a', 'B. b', 'C. c', 'D. d', 'E. e', 'F. f', 'G. g'], answer: 'H',
  }));
  assert.ok(r.warnings.some((w) => w.includes('七选五')));
});

await test('题卡校验：写作缺解析 → 同时被英语分支与格式校验提示，不重复拦截', () => {
  const r = validateCard(mk({ no: '1', subject: 'english', type: 'writing', stem: 'Write an email.', options: [] }));
  assert.ok(r.warnings.some((w) => w.includes('解析')));
  assert.equal(r.ok, true);
});

await test('校对页 auditDraft 也用同一套答案格式规则', () => {
  const issues = auditDraft({
    subject: 'english', type: 'choice',
    stem: 'Which one is correct?', options: ['A. a', 'B. b'], answer: 'F', solution: '',
  });
  assert.ok(issues.some((i) => i.msg.includes('超出')));
  assert.ok(issues.every((i) => i.level === 'warn'));
});

await test('正常答案不误报（保守规则），避免老师被提示淹没', () => {
  const r = validateCard(mk({
    no: '1', subject: 'english', type: 'choice',
    stem: 'Which one is correct?', options: ['A. a', 'B. b', 'C. c', 'D. d'], answer: 'C', solution: '故选 C，因为…',
  }));
  assert.deepEqual(r.warnings, [], JSON.stringify(r.warnings));
});

/* ---------------- ③ 校对预览渲染 ---------------- */

await test('英语答案分条：多空答案带条号徽章，单字母仍是大徽章', () => {
  assert.ok(englishAnswerHtml('went; was; had').includes('ans-lines'));
  assert.ok(englishAnswerHtml('A').includes('ans-letter'));
  assert.equal(englishAnswerHtml(''), '');
});

await test('英语【范文】默认折叠，【N题详解】转成小标题', () => {
  const html = englishSolutionHtml('【范文】\nDear Peter,\nHappy Spring Festival.\n【解析】注意时态');
  assert.ok(html.includes('<details') && html.includes('范文'), '范文应折叠');
  assert.ok(html.includes('注意时态'));
  const h2 = englishSolutionHtml('【3题详解】考查定语从句关系副词 when。');
  assert.ok(h2.includes('第 3 题详解'));
});

await test('渲染层仍不把英文句子当公式（回归上轮修复）', () => {
  assert.ok(!mathStr('— Excuse me. ______?').includes('_(_'), '填空横线仍应画成干净下划线');
});

/* ---------------- ⑦ 题解错位 / droppedChars ---------------- */

await test('解析里的数字和题干完全对不上 → 标可疑，但只是 warn', () => {
  const issues = auditDraft({
    type: 'solve', stem: '求三角形的面积', options: [],
    answer: '42', solution: '由题意可得 108 与 96 的比值，再除以 72 得到结果，最后加上 54 即为所求。',
  });
  assert.ok(issues.some((i) => i.msg.includes('解析里的数字') && i.level === 'warn'));
});

await test('解析数字与题干一致 → 不误报', () => {
  const issues = auditDraft({
    type: 'solve', stem: '已知 x=108，y=96，求 x/y', options: [],
    answer: '1.125', solution: '把 108 和 96 代入，108 除以 96 等于 1.125，所以答案是 1.125。',
  });
  assert.ok(!issues.some((i) => i.msg.includes('解析里的数字')), JSON.stringify(issues));
});

await test('短解析 / 无数字解析不误报', () => {
  for (const sol of ['', '略', '考查对文章主旨的理解，注意首尾段。']) {
    const issues = auditDraft({ type: 'fill', stem: '题干内容在这里', options: [], answer: 'A', solution: sol });
    assert.ok(!issues.some((i) => i.msg.includes('解析里的数字')), `「${sol}」不该报`);
  }
});

await test('lastDroppedChars 每次切题重置，不跨次累加', () => {
  const text = '一、现代文阅读\n1. 第一题题干在这里，内容足够长。\n【答案】略\n2. 第二题题干在这里，也足够长。\n【答案】略\n';
  splitPaperChinese(text);
  const first = lastDroppedChars();
  splitPaperChinese(text);
  assert.equal(lastDroppedChars(), first, '重复切同一份文本，统计不该累加');
});
