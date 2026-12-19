import { seedDemo } from './fixtures-demo.mjs';
﻿// proof + importer 测试：规则切题、成草稿、确认入库、跳过、查重提示
// 用法：node tools/test-proof.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\nproof / importer 测试\n');

const SAMPLE = `一、选择题
1. 已知集合 A={x | |x+1|>2}，则 A∩B＝
A. [-2,1]
B. (1,4]
C. [-1,2)
D. (2,4]
答案：B
解析：由 |x+1|>2 得 x<-3 或 x>1。

2. 函数 f(x)=x³-3x 的单调递增区间是
A. (-∞,-1)
B. (-1,1)
C. (1,+∞)
D. (-∞,-1) 与 (1,+∞)
答案：D

二、填空题
3. 已知 sinα=3/5，则 cos(π+α)=____。
答案：4/5`;

await test('规则切题：切出 3 道，题型/选项/答案都分对了', () => {
  const qs = importer.splitByStructure(SAMPLE);
  assert.equal(qs.length, 3);
  assert.equal(qs[0].type, 'choice');
  assert.equal(qs[0].options.length, 4);
  assert.equal(qs[0].answer, 'B');
  assert.ok(qs[0].solution.includes('x<-3'));
  assert.equal(qs[1].answer, 'D');
  assert.equal(qs[2].options.length, 0);
  assert.equal(qs[2].answer, '4/5');
});

await test('题号不进题干，分组名带在 source 上', () => {
  const qs = importer.splitByStructure(SAMPLE);
  assert.ok(!qs[0].stem.startsWith('1.'), '题干不该带题号');
  assert.ok(qs[0].group.includes('选择题'));
});

await test('生成草稿：进队列，但不进题库', async () => {
  const r = await importer.createDrafts(SAMPLE);
  assert.equal(r.created, 3);
  assert.equal((await proof.stats()).pending, 3);
  assert.equal((await bank.list({})).total, 0, '草稿不该直接进题库');
});

await test('确认入库：草稿 → 题库，且草稿标记 approved', async () => {
  const [d] = await proof.list();
  const res = await proof.approve(d.id);
  assert.ok(res.questionId);
  assert.equal((await bank.list({})).total, 1);
  const after = await proof.get(d.id);
  assert.equal(after.status, 'approved');
  assert.equal(after.questionId, res.questionId);
});

await test('入库后：题干/答案/解析都在，选项也带过去', async () => {
  const { rows } = await bank.list({});
  const q = rows[0];
  assert.ok(q.stem.includes('集合'));
  assert.equal(q.parts[0].answer, 'B');
  assert.ok(q.parts[0].solution.includes('x<-3'));
  assert.equal(q.options.length, 4);
});

await test('草稿可以改完再入库', async () => {
  const list = await proof.list();
  const d = list[0];
  await proof.update(d.id, { stem: '改过的题干：求交集', answer: 'C', type: 'choice' });
  const res = await proof.approve(d.id);
  const q = await bank.get(res.questionId);
  assert.equal(q.stem, '改过的题干：求交集');
  assert.equal(q.parts[0].answer, 'C');
});

await test('跳过：状态变 rejected，不进题库', async () => {
  const before = (await bank.list({})).total;
  const [d] = await proof.list();
  await proof.reject(d.id, '重复的题');
  assert.equal((await bank.list({})).total, before);
  assert.equal((await proof.get(d.id)).status, 'rejected');
});

await test('重复入库同一道题：会给出查重结论（duplicate）', async () => {
  await proof.addDrafts([{ stem: '已知集合 A={x | |x+1|>2}，则 A∩B＝', answer: 'B', type: 'fill', options: [] }]);
  const [d] = await proof.list();
  const res = await proof.approve(d.id);
  assert.ok(['similar', 'duplicate', 'related'].includes(res.check.level), `实际 ${res.check.level}`);
  assert.ok(res.check.matches.length >= 1);
});

await test('已处理过的草稿不能再确认（E_CONFLICT）', async () => {
  const all = await proof.list({ status: 'all' });
  const done = all.find((d) => d.status === 'approved');
  await assert.rejects(() => proof.approve(done.id), (e) => e.code === 'E_CONFLICT');
});

await test('清理已处理：只删已处理的，待校对不动', async () => {
  await proof.addDrafts([{ stem: '待校对的新题', answer: '1', type: 'fill' }]);
  const before = (await proof.stats()).pending;
  const r = await proof.clearDone();
  assert.ok(r.cleared > 0);
  assert.equal((await proof.stats()).pending, before);
});

await test('文字里没有题号：整段当成 1 条草稿（不丢内容），并带 warn 标记', async () => {
  const qs = importer.splitByStructure('随便一段没有题号的文字');
  assert.equal(qs.length, 1);
  assert.equal(qs[0].warn, 'no-number');
  const r = await importer.createDrafts('随便一段没有题号的文字');
  assert.equal(r.created, 1);
});


/* ---------- 真实试卷回归 ---------- */
const { REAL_PAPER } = await import('./fixtures/paper-math.mjs');

await test('真实卷：切出 8 题，卷名也对', () => {
  const { title, questions } = importer.splitPaper(REAL_PAPER);
  assert.equal(title, '2027届高三数学十月月考');
  assert.equal(questions.length, 8);
});

await test('真实卷：题型分对了（4 选择 / 2 填空 / 2 解答）', () => {
  const { questions } = importer.splitPaper(REAL_PAPER);
  const count = (t) => questions.filter((q) => q.type === t).length;
  assert.equal(count('choice'), 4);
  assert.equal(count('fill'), 2);
  assert.equal(count('solve'), 2);
});

await test('真实卷：选项从一行里拆出来，四个都在', () => {
  const { questions } = importer.splitPaper(REAL_PAPER);
  for (const q of questions.filter((x) => x.type === 'choice')) {
    assert.equal(q.options.length, 4, `选项数不对：${q.stem.slice(0, 20)}`);
    assert.match(q.options[0], /^A[.．、]/);
    assert.match(q.options[3], /^D[.．、]/);
  }
});

await test('真实卷：分值算对（选择填空 5 分，解答 12/14）', () => {
  const { questions } = importer.splitPaper(REAL_PAPER);
  assert.equal(questions[0].score, 5);
  assert.equal(questions[4].score, 5);
  assert.equal(questions[6].score, 12);
  assert.equal(questions[7].score, 14);
});

await test('真实卷：卷头/注意事项/页脚不进题目', () => {
  const { questions } = importer.splitPaper(REAL_PAPER);
  const all = questions.map((q) => q.stem).join('\n');
  assert.ok(!all.includes('注意事项'));
  assert.ok(!all.includes('考试时间'));
  assert.ok(!all.includes('第 1 页'));
  assert.ok(!all.includes('答题卡'));
});

await test('真实卷：分组名干净（不带"本题共 8 小题…"）', () => {
  const { questions } = importer.splitPaper(REAL_PAPER);
  assert.equal(questions[0].group, '选择题');
  assert.equal(questions[4].group, '填空题');
  assert.equal(questions[6].group, '解答题');
});

await test('真实卷：多小问留在同一道题里（不拆散）', () => {
  const { questions } = importer.splitPaper(REAL_PAPER);
  assert.ok(questions[6].stem.includes('（1）'));
  assert.ok(questions[6].stem.includes('（2）'));
});

await test('真实卷：写成草稿 → 能入库，分值带过去', async () => {
  const r = await importer.createDrafts(REAL_PAPER);
  assert.equal(r.created, 8);
  const drafts = await proof.list();
  const last = drafts[drafts.length - 1];
  const res = await proof.approve(last.id);
  const q = await bank.get(res.questionId);
  assert.equal(q.parts[0].score, 14);
});
await test('批量过：连续确认多条，题号不串、答案不串', async () => {
  for (const d of await proof.list()) await proof.reject(d.id, '清场');
  await proof.addDrafts([
    { stem: '批量题甲', answer: '', type: 'fill', score: 5 },
    { stem: '批量题乙', answer: '', type: 'fill', score: 5 },
    { stem: '批量题丙', answer: '', type: 'fill', score: 5 },
  ]);
  const list = await proof.list();
  assert.equal(list.length, 3);

  const a = await proof.approve(list[0].id, { answer: 'A1', score: 3 });
  const b = await proof.approve(list[1].id, { answer: 'B2', score: 7 });
  const qa = await bank.get(a.questionId);
  const qb = await bank.get(b.questionId);
  assert.equal(qa.parts[0].answer, 'A1');
  assert.equal(qa.parts[0].score, 3);
  assert.equal(qb.parts[0].answer, 'B2');
  assert.equal(qb.parts[0].score, 7);

  await proof.reject(list[2].id, '批量跳过');
  assert.equal((await proof.stats()).pending, 0);
});
await test('粘贴带参考答案：解析区不会被当成题目', async () => {
  for (const d of await proof.list()) await proof.reject(d.id, '清场');
  const text = ['一、单选题',
    '1．已知集合A={1,2}，则A∪B=（    ）',
    'A．{1}B．{2}C．{1,2}D．∅',
    '2．函数 y=x 的图象是（    ）',
    'A．直线B．抛物线C．圆D．双曲线',
    '参考答案',
    '题号', '1', '2', '答案', 'C', 'A',
    '1．C', '【难度】0.9', '【知识点】并集', '【分析】直接求并集.', '【详解】A∪B={1,2}，故选：C.',
    '2．A', '【难度】0.8', '【知识点】一次函数', '【详解】y=x 是直线，故选：A.',
  ].join('\n');
  const r = await importer.createDrafts(text);
  assert.equal(r.parsed, 2, '只该有 2 道题（解析区不算）');
  const list = await proof.list();
  assert.equal(list.length, 2);
  for (const d of list) {
    assert.ok(!d.stem.includes('【分析】'), `题干里混进了解析：${d.stem}`);
    assert.ok(!d.stem.includes('故选'), `题干里混进了答案句：${d.stem}`);
  }
  assert.equal(list[0].answer, 'C');
  assert.equal(list[1].answer, 'A');
  assert.equal(r.answers, 2);
});
/* ---------- 自动检查 ---------- */
const { auditDraft, auditSummary } = await import('../src/modules/proof/audit.js');

await test('自动检查：正常的题不报问题', () => {
  const issues = auditDraft({
    type: 'choice', stem: '已知集合A={1,2}，则A∪B=',
    options: ['A．{1}', 'B．{2}', 'C．{1,2}', 'D．∅'], answer: 'C',
  });
  assert.deepEqual(issues, []);
});

await test('自动检查：空上标 / 空题干 / 选择无选项 都能报出来', () => {
  assert.ok(auditDraft({ type: 'fill', stem: '函数 $y=x^{}$ 的值', options: [], answer: '1' }).some((i) => i.msg.includes('空的上下标')));
  assert.ok(auditDraft({ type: 'fill', stem: '', options: [], answer: '' }).some((i) => i.msg.includes('题干是空的')));
  assert.ok(auditDraft({ type: 'choice', stem: '下列正确的是', options: [], answer: 'A' }).some((i) => i.msg.includes('只有 0 个选项')));
});

await test('自动检查：不把 \left( / \infty 误报成"命令粘字母"', () => {
  const issues = auditDraft({
    type: 'fill', stem: '函数 $y=\\left(x+1\\right)$ 的值域是 $(-\\infty,6)$',
    options: [], answer: '6',
  });
  assert.ok(!issues.some((i) => i.msg.includes('粘在一起')), JSON.stringify(issues));
});

await test('自动检查：汇总能算出"可自动通过"的条数', () => {
  const s = auditSummary([
    { id: 'a', type: 'fill', stem: '正常题目内容', options: [], answer: '1' },
    { id: 'b', type: 'fill', stem: '', options: [], answer: '' },
  ]);
  assert.equal(s.total, 2);
  assert.equal(s.clean, 1);
  assert.equal(s.flagged, 1);
});
/* ---------- 差异对比 ---------- */
const { diffText, diffStats } = await import('../src/modules/proof/diff.js');

await test('差异对比：能标出"原文有、题里没有"的片段', () => {
  const src = '1．已知集合A={1,2}，则A∪B=';
  const parsed = '已知集合A={1,2}，则A∪B=';
  const d = diffText(src, parsed);
  const missing = d.source.filter((x) => x.kind === 'missing').map((x) => x.text.trim()).join('');
  assert.ok(missing.includes('1．'), `缺的片段：${missing}`);
});

await test('差异对比：丢了一大段时数字能数出来', () => {
  const s = diffStats('已知 {2,5,7} 与 {1,2,3}', '已知');
  assert.ok(s.missing > 5, `应有大量缺失，实际 ${s.missing}`);
});
/* ---------- 材料题（1 拖 N） ---------- */
await test('材料题：3 道小题挂到同一篇材料，入库后都带 materialId', async () => {
  for (const d of await proof.list({ status: 'all' })) await proof.reject(d.id, '清场');
  await proof.addDrafts([
    { stem: '阅读下面的文字，完成 1-3 题。', type: 'fill', answer: '' },
    { stem: '第一小题：下列理解正确的一项', options: ['A．甲', 'B．乙'], type: 'choice', answer: 'A' },
    { stem: '第二小题：他指谁', options: ['A．父', 'B．母'], type: 'choice', answer: 'B' },
  ]);
  const list = await proof.list();
  const g = await proof.groupAsMaterial(list[0].id, { count: 3, body: '门前有两棵树。', title: '材料一' });
  assert.equal(g.count, 3);

  const after = await proof.list();
  assert.equal(after.filter((d) => d.materialId === g.materialId).length, 3);

  const mat = await proof.materialOf(g.materialId);
  assert.equal(mat.body, '门前有两棵树。');
});

await test('材料题：入库后题目带 materialId，导出 Word 材料只印一次', async () => {
  for (const d of await proof.list()) await proof.approve(d.id);
  const { rows } = await bank.list({});
  const withMat = rows.filter((q) => q.materialId);
  assert.equal(withMat.length, 3);

  for (const q of rows) await bank.cartAdd(q.id);
  const { id } = await compose.fromCart({ title: '材料卷' });
  const doc = await compose.exportDocx(id);
  const xml = new TextDecoder('utf-8').decode(doc.bytes);
  assert.equal((xml.match(/门前有两棵树/g) || []).length, 1, '材料应只出现一次');
});

await test('材料题：能拆开还原', async () => {
  await proof.addDrafts([
    { stem: '材料正文很长很长', type: 'fill', answer: '' },
    { stem: '小题一', options: ['A．x', 'B．y'], type: 'choice', answer: 'A' },
  ]);
  const list = await proof.list();
  const g = await proof.groupAsMaterial(list[0].id, { count: 2 });
  const r = await proof.ungroupMaterial(list[0].id);
  assert.equal(r.changed, 2);
  assert.equal((await proof.list()).filter((d) => d.materialId).length, 0);
});console.log(`\n通过 ${passed} 项\n`);
