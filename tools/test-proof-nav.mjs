import { seedDemo } from './fixtures-demo.mjs';
// 校对页导航/统计/筛选 + "标记有问题" 的测试
// 用法：node tools/test-proof-nav.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import { approveWithTeacherConfirm } from './lib/harness.mjs';
import { labelOf, typeCounts, filterDrafts, sortByPaperOrder, sortByRisk } from '../src/modules/proof/nav.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\n校对页：题号导航 / 题型统计 / 标记有问题\n');

/* ---------- 纯函数 ---------- */

await test('题号：有原卷题号就用题号，没有就退回序号', () => {
  assert.equal(labelOf({ no: '12' }, 3), '12');
  assert.equal(labelOf({ no: '' }, 3), '4');
  assert.equal(labelOf({ no: null }, 0), '1');
});

await test('题型统计：按固定顺序排，未知题型排最后', () => {
  const t = typeCounts([
    { type: 'solve' }, { type: 'choice' }, { type: 'choice' }, { type: 'weird' },
  ]);
  assert.equal(t.total, 4);
  assert.deepEqual(t.rows.map((r) => r.type), ['choice', 'solve', 'weird']);
  assert.equal(t.rows[0].count, 2);
  assert.equal(t.rows[0].label, '单选题');
  assert.equal(t.rows[2].label, 'weird');
});

await test('题型统计：没填题型算"未填题型"，不崩', () => {
  const t = typeCounts([{ type: '' }, {}]);
  assert.equal(t.total, 2);
  assert.equal(t.rows[0].label, '未填题型');
  assert.equal(t.rows[0].count, 2);
});

await test('筛选：按题型', () => {
  const list = [{ id: 1, type: 'choice' }, { id: 2, type: 'fill' }];
  assert.deepEqual(filterDrafts(list, { type: 'fill' }).map((d) => d.id), [2]);
});

/* ---------- 队列顺序：恒按原卷题号，不被可信度打乱 ---------- */

const paperA = { key: 'paper:A' };
const paperB = { key: 'paper:B' };

await test('原卷顺序：同一份卷里题号乱序也排回卷面顺序', () => {
  const list = [
    { no: '9', paper: paperA, createdAt: 1 },
    { no: '2', paper: paperA, createdAt: 2 },
    { no: '10', paper: paperA, createdAt: 3 },
    { no: '1', paper: paperA, createdAt: 4 },
  ];
  assert.deepEqual(sortByPaperOrder(list).map((d) => d.no), ['1', '2', '9', '10']);
});

await test('原卷顺序：低可信度的题不许跑到前面', () => {
  const list = [
    { no: '1', confidence: 99, paper: paperA, createdAt: 1 },
    { no: '2', confidence: 10, paper: paperA, createdAt: 2 },   // 可信度最低，但它是第 2 题
    { no: '3', confidence: 95, paper: paperA, createdAt: 3 },
  ];
  assert.deepEqual(sortByPaperOrder(list).map((d) => d.no), ['1', '2', '3']);
});

await test('原卷顺序：两份卷不交织（A 卷全部 → B 卷全部）', () => {
  const list = [
    { no: '1', paper: paperB, createdAt: 200 },
    { no: '1', paper: paperA, createdAt: 100 },
    { no: '2', paper: paperB, createdAt: 201 },
    { no: '2', paper: paperA, createdAt: 101 },
    { no: '3', paper: paperA, createdAt: 102 },
  ];
  assert.deepEqual(
    sortByPaperOrder(list).map((d) => `${d.paper.key}:${d.no}`),
    ['paper:A:1', 'paper:A:2', 'paper:A:3', 'paper:B:1', 'paper:B:2'],
  );
});

await test('原卷顺序：没题号的题原地不动，不扔到批尾', () => {
  const list = [
    { no: '1', paper: paperA, createdAt: 10 },
    { no: '', paper: paperA, createdAt: 11 },   // 材料导语，属于第 1 题之后
    { no: '3', paper: paperA, createdAt: 12 },
    { no: '2', paper: paperA, createdAt: 13 },
  ];
  assert.deepEqual(sortByPaperOrder(list).map((d) => d.no), ['1', '', '2', '3']);
});

await test('原卷顺序：拆分题 12 / 12-2 稳定在 11 之后、13 之前', () => {
  const list = [
    { no: '12-2', paper: paperA, createdAt: 1 },
    { no: '13', paper: paperA, createdAt: 2 },
    { no: '12', paper: paperA, createdAt: 3 },
    { no: '11', paper: paperA, createdAt: 4 },
  ];
  assert.deepEqual(sortByPaperOrder(list).map((d) => d.no), ['11', '12', '12-2', '13']);
});

await test('原卷顺序：散题（粘贴/单题录入）按录入先后，不按题号交织', () => {
  const list = [
    { id: 'x', no: '2', createdAt: 5 },
    { id: 'y', no: '1', createdAt: 6 },
  ];
  assert.deepEqual(sortByPaperOrder(list).map((d) => d.id), ['x', 'y']);
});

await test('原卷顺序：同题号按入库时间稳定（不来回跳）', () => {
  const list = [
    { id: 'b', no: '5', paper: paperA, createdAt: 2 },
    { id: 'a', no: '5', paper: paperA, createdAt: 1 },
  ];
  const once = sortByPaperOrder(list).map((d) => d.id);
  assert.deepEqual(once, ['a', 'b']);
  assert.deepEqual(sortByPaperOrder([...list].reverse()).map((d) => d.id), once);
});

/* ---------- 数据层：标记 ---------- */

await test('新建草稿默认"未标记"', async () => {
  await proof.addDrafts([
    { no: '1', stem: '第一道待校对题', type: 'choice', options: ['A．1', 'B．2'], answer: 'A', confidence: 55 },
  ]);
  const [d] = await proof.list();
  assert.equal(d.flagged, false);
  assert.equal(d.flagNote, '');
});

await test('标记有问题：存原因和时间，重新读还在', async () => {
  const [d] = await proof.list();
  const r = await proof.setFlag(d.id, { on: true, note: '选项 C 丢了' });
  assert.equal(r.flagged, true);
  const after = await proof.get(d.id);
  assert.equal(after.flagged, true);
  assert.equal(after.flagNote, '选项 C 丢了');
  assert.ok(after.flaggedAt > 0);
});

await test('取消标记：原因一起清掉', async () => {
  const [d] = await proof.list();
  await proof.setFlag(d.id, { on: false });
  const after = await proof.get(d.id);
  assert.equal(after.flagged, false);
  assert.equal(after.flagNote, '');
  assert.equal(after.flaggedAt, null);
});

await test('标记不影响自动检查结果', async () => {
  const [d] = await proof.list();
  await proof.setFlag(d.id, { on: true, note: '先记下' });
  const { auditSummary } = await import('../src/modules/proof/audit.js');
  const sum = auditSummary(await proof.list());
  assert.equal(sum.total, 1);
  assert.equal(sum.byId.has(d.id), false, '题干正常、有选项有答案，不该被自动检查报问题');
});

await test('已入库的草稿不能再标记（E_CONFLICT）', async () => {
  const [d] = await proof.list();
  await assert.rejects(
    () => proof.approve(d.id),
    (e) => e.code === 'E_APPROVAL_CONFIRM',
    '低可信度题必须先弹人工确认',
  );
  await approveWithTeacherConfirm(d.id);
  await assert.rejects(() => proof.setFlag(d.id, { on: true }), (e) => e.code === 'E_CONFLICT');
});

await test('不存在的草稿：报 E_NOT_FOUND', async () => {
  await assert.rejects(() => proof.setFlag('nope', { on: true }), (e) => e.code === 'E_NOT_FOUND');
});

/* ---------- 界面接线（防止改着改着把入口删了） ---------- */
const { readFileSync } = await import('node:fs');
const screenSrc = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/proof/toolbar.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/proof/batch-result.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/proof/dialogs.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/proof/fragments.js', import.meta.url), 'utf8');

await test('页面不再有题号导航条（只保留上一条/下一条）', () => {
  assert.doesNotMatch(screenSrc, /data-qnav/);
  assert.doesNotMatch(screenSrc, /data-qidx/);
});

await test('页面已移除「只看我标记的」筛选，但保留标记按钮', () => {
  assert.doesNotMatch(screenSrc, /data-only-marked/);
  assert.match(screenSrc, /data-mark/);
});

await test('页面里有：标记/取消标记按钮和原因横幅', () => {
  assert.match(screenSrc, /data-mark/);
  assert.match(screenSrc, /flagbar/);
  assert.match(screenSrc, /proof\.setFlag/);
});

await test('页面里有：题型统计（可点着筛）', () => {
  assert.match(screenSrc, /data-type-stats/);
  assert.match(screenSrc, /data-type-filter/);
  assert.match(screenSrc, /typeCounts/);
});

await test('队列接的是原卷顺序，不是可信度排序（防退回乱序）', () => {
  assert.match(screenSrc, /sortByPaperOrder/);
  assert.doesNotMatch(screenSrc, /sortByConfidence\(/);
});

await test('工具栏保留下一处异常导航并移除过时控件', () => {
  assert.match(screenSrc, /data-next-issue/);
  assert.doesNotMatch(screenSrc, /data-sample/);
  assert.doesNotMatch(screenSrc, /data-gap/);
  assert.doesNotMatch(screenSrc, /data-only-suspicious/);
  assert.doesNotMatch(screenSrc, /data-only-marked/);
  assert.doesNotMatch(screenSrc, /jumpToNextIssue/);
  assert.doesNotMatch(screenSrc, /pickSample/);
});

// P0-2 异常优先：新排序/筛选函数（2026-12-10）
await test('风险优先排序：高分在前、同分按原卷顺序、不隐藏题', () => {
  const list = [
    { id: 'a', no: '3', type: 'fill', __riskScore: 0 },
    { id: 'b', no: '1', type: 'fill', __riskScore: 130 },
    { id: 'c', no: '2', type: 'fill', __riskScore: 0 },
  ];
  const out = sortByRisk(list);
  assert.equal(out[0].id, 'b', '风险分最高的排第一');
  assert.equal(out.length, 3, '不隐藏任何题');
  assert.equal(out[1].no, '2', '同分仍按原卷题号');
  assert.equal(out[2].no, '3');
});

await test('风险筛选：六类通道各自只筛对应题，全部通道放行所有题', () => {
  const list = [
    { id: 'a', no: '1', type: 'fill', flagged: true, stem: '干净题干', source: '粘贴导入' },
    { id: 'b', no: '2', type: 'fill', stem: '有 $x^2 未闭合', source: '粘贴导入' },
    { id: 'c', no: '3', type: 'fill', stem: '跨页', page: 2, pageEnd: 3, source: 'PDF 导入 · a.pdf', sourceDocId: 'doc-a' },
    { id: 'd', no: '4', type: 'fill', stem: '无凭证pdf', source: 'PDF 导入 · b.pdf' },
    { id: 'e', no: '5', type: 'choice', stem: '普通题', source: '粘贴导入' },
  ];
  assert.equal(filterDrafts(list, { risk: 'all' }).length, 5);
  assert.deepEqual(filterDrafts(list, { risk: 'flagged' }).map((d) => d.id), ['a']);
  assert.deepEqual(filterDrafts(list, { risk: 'formula' }).map((d) => d.id), ['b']);
  assert.deepEqual(filterDrafts(list, { risk: 'cross-page' }).map((d) => d.id), ['c']);
  assert.deepEqual(filterDrafts(list, { risk: 'no-source' }).map((d) => d.id), ['d']);
  assert.equal(filterDrafts(list, { type: 'choice', risk: 'all' }).length, 1, '题型筛选仍生效');
});

console.log(`\n通过 ${passed} 项\n`);
