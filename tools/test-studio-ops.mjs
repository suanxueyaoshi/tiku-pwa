// AI 工作台 · ④⑤⑧⑨⑩⑥ 的纯逻辑回归：材料变题、错题作业、讲评包、批改回流、导出、备课
import assert from 'node:assert/strict';
import { test, openFresh, data } from './lib/harness.mjs';
import * as compose from '../src/modules/compose/index.js';
import { looseJson } from '../src/modules/assistant/studio/llm.js';
import { previewText } from '../src/modules/assistant/studio/materials.js';
import { collectWrong, wrongConcepts, buildHomeworkSets } from '../src/modules/assistant/studio/homework.js';
import { reasonsFor, variantsFor, buildReviewPack, reviewPackHtml, reviewPackText } from '../src/modules/assistant/studio/review.js';
import { parseGradingText, marksToAnswers, GRADING_HINT } from '../src/modules/assistant/studio/grading.js';
import { FORMATS, answerKeyHtml, shareText } from '../src/modules/assistant/studio/deliver.js';
import { lessonPlan, slideOutline, warmupQuestions, prepPackText, prepPackHtml } from '../src/modules/assistant/studio/prep.js';

await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

const mk = (id, type, difficulty, conceptIds = ['c1'], stem = `题干 ${id}`) => ({
  id, stem, type, difficulty, conceptIds, subject: 'math', stage: 'active', deleted: false,
  parts: [{ answer: '答案' + id, solution: '解析' + id }],
});
const pool = [
  mk('q1', 'choice', 'easy', ['c1']), mk('q2', 'fill', 'medium', ['c1']),
  mk('q3', 'solve', 'hard', ['c1']), mk('q4', 'choice', 'medium', ['c2']),
  mk('q5', 'choice', 'easy', ['c2']),
];
for (const q of pool) await data.put('question', { ...q });
const qmap = Object.fromEntries(pool.map((q) => [q.id, q]));
const concepts = [{ id: 'c1', name: '导数' }, { id: 'c2', name: '数列' }];
const report = {
  overview: { attempts: 3, students: 3, wrong: 5, avgRate: 55.5 },
  questions: [
    { questionId: 'q1', answered: 3, right: 1, wrong: 2, manual: 0, stem: '题干 q1', rightRate: 33.3 },
    { questionId: 'q2', answered: 3, right: 0, wrong: 3, manual: 0, stem: '题干 q2', rightRate: 0 },
    { questionId: 'q3', answered: 3, right: 3, wrong: 0, manual: 0, stem: '题干 q3', rightRate: 100 },
  ],
  weakestConcepts: [{ conceptId: 'c1', name: '导数', rightRate: 20 }],
};

await test('可选模型层：宽容解析 JSON，抠不出来返回 null 而不是抛错', () => {
  assert.deepEqual(looseJson('{"a":1}'), { a: 1 });
  assert.deepEqual(looseJson('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(looseJson('废话 {"a":3} 废话'), { a: 3 });
  assert.equal(looseJson('完全不是 JSON'), null);
});

await test('④ 材料变题预览：带题号的一段文字能切出题目，且不入库', () => {
  const text = '一、选择题\n1. 已知 $x^2=1$，求 x 的值（ ）\nA. 1  B. -1  C. 0  D. 2\n2. 计算 $\\frac{1}{2}+\\frac{1}{3}$\n3. 求函数 f(x) 的导数\n参考答案\n1. A\n2. 5/6\n3. f\'(x)';
  const r = previewText(text, { subject: 'math' });
  assert.ok(r.questions.length >= 2, '至少切出 2 道题');
  assert.ok(r.questions.every((q) => q.stem.length > 0));
  assert.equal(previewText('太短').questions.length, 0);
  assert.ok(previewText('太短').warnings.length > 0);
});

await test('⑤ 共性错题：只收错过的题，按错误人次排，正确率高的不算', () => {
  const rows = collectWrong(report, { threshold: 70 });
  assert.deepEqual(rows.map((x) => x.questionId), ['q2', 'q1']);
  assert.equal(collectWrong(report, { threshold: 0 }).length, 1, '门槛 0 时只剩 0% 的那道');
  assert.equal(collectWrong({ questions: [] }).length, 0, '没作答数据就是没有错题，不能凭空造');
});

await test('⑤ 错题按知识点聚合，两套卷基础版/提升版各有题且不重复塞同一道', () => {
  const wrong = collectWrong(report);
  const topics = wrongConcepts(wrong, qmap, concepts);
  assert.equal(topics[0].conceptId, 'c1');
  assert.equal(topics[0].name, '导数');
  assert.equal(topics[0].wrong, 5);
  const sets = buildHomeworkSets({ wrongRows: wrong, questionMap: qmap, pool, concepts, count: 3 });
  assert.equal(sets.basic.length, 3);
  assert.equal(sets.advanced.length, 3);
  assert.equal(new Set(sets.basic.map((q) => q.id)).size, 3);
  assert.ok(sets.warnings.length >= 0);
});

await test('⑥ 讲评包：3 个点以内、有错因/顺序/变式题，HTML 与文本都能直接用', () => {
  assert.ok(reasonsFor('导数', 'solve').length >= 2);
  assert.ok(reasonsFor('文言文', 'choice')[0].includes('答题要点'));
  assert.ok(reasonsFor('时态', 'choice')[0].includes('时态'));
  const v = variantsFor('c1', ['q1'], pool);
  assert.ok(v.length > 0 && !v.some((x) => x.id === 'q1'));
  const pack = buildReviewPack({ report, pool, concepts });
  assert.ok(pack.topics.length > 0 && pack.topics.length <= 3);
  assert.equal(pack.topics[0].order, 1);
  assert.ok(pack.topics[0].reasons.length > 0);
  assert.ok(pack.totalMinutes > 0);
  const html = reviewPackHtml(pack);
  assert.ok(html.includes('<!doctype html>') && html.includes('课堂讲评包'));
  assert.ok(html.includes('讲评顺序'));
  const evil = reviewPackHtml({ ...pack, tip: '<script>alert(1)</script>' });
  assert.ok(!evil.includes('<script>'), '文案要转义，不能把标签塞进投屏页');
  assert.ok(reviewPackText(pack).includes('导数'));
  assert.ok(buildReviewPack({ report: {}, pool: [] }).notes[0].includes('还没有'));
});

await test('⑧ 批改回流：三种大白话写法都能解析，对不上题号不造答案', () => {
  const a = parseGradingText('张三 1√ 2× 3√\n李四 1√ 2√ 3×');
  assert.equal(a.rows.length, 2);
  assert.deepEqual(a.questionNumbers, [1, 2, 3]);
  assert.equal(a.rows[0].marks[1].ok, false);
  const b = parseGradingText('王五,√,×,√');
  assert.equal(b.rows[0].marks.length, 3);
  assert.equal(b.rows[0].marks[0].ok, true);
  const c = parseGradingText('赵六 1对 2错');
  assert.equal(c.rows[0].marks.length, 2);
  assert.equal(c.rows[0].marks[1].ok, false);
  const bad = parseGradingText('这一行看不懂啊啊');
  assert.ok(bad.errors.length > 0);
  assert.ok(GRADING_HINT.includes('一行一个学生'));
  const items = [{ questionId: 'q1', score: 5 }, { questionId: 'q2', score: 5 }, { questionId: 'q3', score: 10 }];
  const ans = marksToAnswers([{ no: 1, ok: true }, { no: 2, ok: false }], items, qmap);
  assert.equal(ans.length, 2);
  assert.equal(ans[0].correct, true);
  assert.equal(ans[0].auto, true, '老师批过的要算进正确率分母');
  assert.equal(ans[0].score, 5);
  assert.equal(ans[1].score, 0);
  assert.deepEqual(ans[0].conceptIds, ['c1']);
});

await test('⑨ 能直接用：六种格式齐全，答案解析单独一份且不带学生卷题干区', async () => {
  assert.deepEqual(FORMATS.map((f) => f.id), ['docx', 'html', 'sheet', 'bundle', 'answers', 'text']);
  const { id } = await compose.create({ title: '第九项测试卷', items: [
    { questionId: 'q1', order: 1, score: 5, group: '一、选择题' },
    { questionId: 'q2', order: 2, score: 5, group: '二、填空题' },
  ] });
  const key = await answerKeyHtml(id);
  assert.ok(key.fileName.includes('参考答案'));
  assert.ok(key.text.includes('参考答案与解析'));
  assert.ok(key.text.includes('答案q1'));
  assert.ok(key.text.includes('解析q1'));
  const share = await shareText(id);
  assert.ok(share.text.includes('第九项测试卷'));
  assert.ok(!share.text.includes('答案q1'), '发给学生的文本不能带答案');
});

await test('⑩ 备课杂活：教案 / 页纲 / 随堂提问齐活，题库题优先，可复制可打印', () => {
  const plan = lessonPlan({ topic: '导数的应用', grade: '高二', wrongConcepts: ['导数'] });
  assert.ok(plan.title.includes('导数的应用'));
  assert.equal(plan.objectives.length, 3);
  assert.equal(plan.steps.reduce((n, s) => n + s.minutes, 0) > 0, true);
  const slides = slideOutline({ topic: '导数的应用', wrongConcepts: ['导数'] });
  assert.ok(slides.length >= 6);
  assert.ok(slideOutline({ topic: 'x', minutes: 30 }).length < slides.length);
  const warm = warmupQuestions({ topic: '题干', pool, conceptIds: ['c1'] });
  assert.ok(warm.fromBank > 0);
  assert.equal(warm.oral.length, 3);
  const pack = { title: plan.title, plan, slides, warmup: warm, tip: '先讲清条件怎么读' };
  const text = prepPackText(pack);
  const html = prepPackHtml(pack);
  assert.ok(text.includes('教学目标') && text.includes('课件页纲') && text.includes('随堂提问'));
  assert.ok(html.includes('<!doctype html>') && html.includes('教学流程'));
  const evil = prepPackHtml({ ...pack, tip: '<script>x</script>' });
  assert.ok(!evil.includes('<script>'), '文案要转义，不能把标签塞进打印页');
});
