// 组卷「卷面直接拖拽编排」回归（2026-11-21 用户「按你的方案来吧，动手吧」）。
//
// 形态：左边常驻试题篮（小），右边卷面（大），两个框来回拖。
// 数据层只有三个新操作：moveItemTo / addQuestion / replaceItemAt。
// 铁律照旧：移出不销毁数据（题还在题库）、换下来的题回篮里、导出设置不写库。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import { seedDemo } from './fixtures-demo.mjs';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
const read = (p) => readFileSync(p, 'utf8');

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n组卷卷面拖拽编排（顺序 / 移出到篮 / 从篮加入 / 换题 / 撤销）\n');

let paperId;
let q1; let q2; let q3; let q4;

await test('准备：选择题 ×2 + 解答题 ×1，篮里另有 1 道填空题', async () => {
  q1 = await bank.save({ type: 'choice', stem: '选择题甲', options: ['A．1', 'B．2'], parts: [{ answer: 'A' }] });
  q2 = await bank.save({ type: 'choice', stem: '选择题乙', options: ['A．1', 'B．2'], parts: [{ answer: 'B' }] });
  q3 = await bank.save({ type: 'solve', stem: '解答题丙', parts: [{ answer: '42' }] });
  q4 = await bank.save({ type: 'fill', stem: '填空题丁', parts: [{ answer: '7' }] });

  const r = await compose.create({
    title: '拖拽编排测试卷',
    header: { totalScore: 30 },
    items: [
      { questionId: q1.id, score: 5, group: '一、选择题' },
      { questionId: q2.id, score: 5, group: '一、选择题' },
      { questionId: q3.id, score: 10, group: '二、解答题' },
    ],
  });
  paperId = r.id;
  await bank.cartClear();
  await bank.cartAdd(q4.id);
  assert.ok(paperId);
  assert.deepEqual(await bank.cart(), [q4.id], '篮里只有那道填空题');
});

await test('卷内拖到别的位置：移动到第 1 位，顺序按落点重排', async () => {
  const r = await compose.moveItemTo(paperId, q3.id, { index: 0, group: '一、选择题' });
  assert.equal(r.to, 0);
  const p = await compose.get(paperId);
  assert.deepEqual(p.items.map((it) => it.questionId), [q3.id, q1.id, q2.id], '解答题挪到最前');
  assert.equal(p.items[0].group, '一、选择题', '落到哪一组就属于哪一组');
  assert.equal(p.items[0].score, 10, '分值跟着题走，不因换组被改');
});

await test('卷内拖回原处：顺序恢复，题组也跟着回去', async () => {
  await compose.moveItemTo(paperId, q3.id, { index: 2, group: '二、解答题' });
  const p = await compose.get(paperId);
  assert.deepEqual(p.items.map((it) => it.questionId), [q1.id, q2.id, q3.id]);
  assert.equal(p.items[2].group, '二、解答题');
});

await test('从篮拖进卷面：不给组名就沿用卷里同题型的组', async () => {
  const q5 = await bank.save({ type: 'choice', stem: '选择题戊', options: ['A．1', 'B．2'], parts: [{ answer: 'A' }] });
  const r = await compose.addQuestion(paperId, q5.id, { index: 1 });
  assert.equal(r.group, '一、选择题', '卷里选择题都在「一、选择题」，新题也进这组');
  const p = await compose.get(paperId);
  assert.equal(p.items[1].questionId, q5.id, '插在落点的位置');
  assert.equal(p.items[1].score, 5, '选择题默认 5 分');
  await compose.removeItem(paperId, q5.id);
});

await test('从篮拖进卷面：落点在某个组上，就用那个组的组名', async () => {
  const r = await compose.addQuestion(paperId, q4.id, { index: 3, group: '二、解答题' });
  assert.equal(r.group, '二、解答题');
  const p = await compose.get(paperId);
  const at = p.items.findIndex((it) => it.questionId === q4.id);
  assert.ok(at >= 0, '这道题进卷子了');
  assert.equal(p.items[at].group, '二、解答题', '拖到哪组就是哪组，不按题型硬分');
  await compose.removeItem(paperId, q4.id);
});

await test('同一道题不能加两次（免得卷子里出现重复题）', async () => {
  await assert.rejects(
    () => compose.addQuestion(paperId, q1.id, {}),
    (e) => e.code === 'E_DUPLICATE',
    '已经在卷里的题要报 E_DUPLICATE',
  );
});

await test('替换：分值沿用被换的那道，旧题的评分规则必须清掉', async () => {
  // 给第 2 题挂一条评分规则，换题后这条规则不能留在新题上（是给旧题算的）
  const p0 = await compose.get(paperId);
  const items = p0.items.map((it) => (it.questionId === q2.id
    ? { ...it, scoring: { points: 5, blankCount: 2, creditPerBlank: 2.5 } }
    : it));
  await compose.updateItems(paperId, items);

  const fresh = await bank.save({ type: 'choice', stem: '换进来的新题', options: ['A．1', 'B．2'], parts: [{ answer: 'C' }] });
  const r = await compose.replaceItemAt(paperId, q2.id, fresh.id);
  assert.equal(r.score, 5, '分值沿用被换下的那道');
  const p = await compose.get(paperId);
  const at = p.items.findIndex((it) => it.questionId === fresh.id);
  assert.ok(at >= 0, '新题进来了');
  assert.equal(p.items[at].group, '一、选择题', '组不变：位置说话');
  assert.equal(p.items[at].scoring, undefined, '评分规则不许跟着新题');
  assert.ok(!p.items.some((it) => it.questionId === q2.id), '旧题从卷子里退出了');
  assert.ok(await bank.get(q2.id), '被换下的题还在题库里，没删');
});

await test('替换成已在卷里的题要拦住（否则同一道题出现两次）', async () => {
  await assert.rejects(
    () => compose.replaceItemAt(paperId, q1.id, q3.id),
    (e) => e.code === 'E_DUPLICATE',
  );
});

await test('移出不销毁数据：只从卷子拿掉，题库里那道题还在', async () => {
  const before = (await compose.get(paperId)).items.length;
  await compose.removeItem(paperId, q1.id);
  const after = (await compose.get(paperId)).items.length;
  assert.equal(after, before - 1);
  assert.ok(await bank.get(q1.id), '题库里还在');
});

/* ---------- 界面接线 ---------- */

await test('卷面编排：篮在左、卷面在右，拖拽标记与替换靶都在预览卷面上', () => {
  const board = read('src/screens/compose/board.js');
  const sp = read('src/modules/standard-paper/index.js');
  assert.ok(board.includes('data-basket'), '左侧常驻试题篮');
  assert.ok(sp.includes('data-drag-card'), '预览卷面上的题可拖');
  assert.ok(board.includes('data-drag-handle'), '篮内条目有拖拽手柄（触屏只认手柄）');
  assert.ok(board.includes("kind: 'replace', place: 'replace'"), '卷面上有橙色「换这道」靶');
  assert.ok(board.includes("el.closest?.('[data-pv-stage]')"), '卷面空白处＝追加到卷末');
  assert.ok(board.includes('hitTest'), '落点自己算');
  // 下方题卡列表整块已删：单题分值走体检条套分，换题/移出/追加都在卷面上
  assert.ok(!board.includes('data-paper-end'), '卷末投放条随题卡列表删掉');
  assert.ok(!board.includes('data-paper-empty'), '空卷空槽随题卡列表删掉');
  assert.ok(!board.includes('class="cb-card'), '下方题卡列表已删');
  assert.ok(board.includes('data-adjust="score"'), '单题分值改用体检条套分');
  // 试题篮是「待用区」：拖进卷面就从篮里拿走，拖出卷面就回到篮里
  assert.ok(board.includes('await bank.cartRemove(qid)'), '加入后从篮移除');
  assert.ok(board.includes('await bank.cartAdd(qid)'), '移出后加入篮');
});

await test('拖拽引擎用 Pointer Events，不用 HTML5 drag（触屏也要能用）', () => {
  const eng = read('src/ui/drag-edit.js');
  assert.ok(eng.includes("'pointerdown'"), '按下');
  assert.ok(eng.includes("'pointermove'"), '移动');
  assert.ok(eng.includes("'pointerup'"), '松手');
  assert.ok(eng.includes("'pointercancel'"), '触摸滚动甩出的 cancel 要收摊');
  assert.ok(eng.includes('requestAnimationFrame'), '贴边自动滚动');
  assert.ok(!eng.includes('dataTransfer'), '不用 HTML5 drag');
  assert.ok(!eng.includes("'dragstart'"), '不用 dragstart');
  assert.ok(eng.includes('Escape'), 'Esc 取消这次拖动');
});

await test('撤销：拖坏了能 Ctrl+Z 退回去，栈不跨页累积', () => {
  const board = read('src/screens/compose/board.js');
  assert.ok(board.includes('pushUndo'), '每次改库前压快照');
  assert.ok(board.includes("'z'"), 'Ctrl/⌘+Z');
  assert.ok(board.includes('compose.updateItems(paperId, last.items)'), '撤销就整卷写回快照');
  assert.ok(board.includes('UNDO_MAX'), '撤销有上限，别无限攒');
  // 重画前要摘监听，否则 window 上的 keydown/pointermove 会一份叠一份
  const page = read('src/screens/compose.js');
  assert.ok(page.includes('state.board?.destroy?.()'), '重画前先销毁上一块卷面');
});

await test('导出设置不因拖拽写库：卷面只碰 items，不碰 layout/withAnswers', () => {
  const board = read('src/screens/compose/board.js');
  assert.ok(!board.includes('setLayout'), '卷面编排不改版式');
  assert.ok(!board.includes('setWithAnswers'), '卷面编排不改答案开关');
  assert.ok(!board.includes('exportD'), '卷面编排不碰导出');
});

await test('回收区与试题篮不打架：恢复回卷子时从篮里拿走', () => {
  const page = read('src/screens/compose.js');
  assert.ok(page.includes('bank.cartRemove(rec.item.questionId)'), '放回卷子就别留在篮里');
});

/* ---------- 2026-11-21 追加：套用旧卷 + 卷面顶部体检/预览布局 ---------- */

await test('套用旧卷：复制整卷成新卷，题目本体不复制、底稿不受影响', async () => {
  const src = await compose.get(paperId);
  await compose.setWithAnswers(paperId, true);
  await compose.setLayout(paperId, { paper: 'A4' });
  const r = await compose.duplicate(paperId, { title: '套用出来的卷子' });
  const copy = await compose.get(r.id);
  assert.notEqual(copy.id, src.id, '是另一张卷');
  assert.equal(copy.title, '套用出来的卷子');
  assert.deepEqual(copy.items.map((it) => it.questionId), src.items.map((it) => it.questionId), '题目顺序一样');
  assert.equal(copy.header.totalScore, src.header.totalScore, '满分一起复制');
  assert.equal(Boolean(copy.withAnswers), true, '附答案偏好一起复制');
  assert.equal(copy.layout?.paper, 'A4', '版式一起复制');
  for (const it of src.items) assert.ok(await bank.get(it.questionId), '题还是题库里那道，没有被复制出新题');
  const again = await compose.get(paperId);
  assert.equal(again.title, src.title, '底稿没被改');
});

await test('首页四种入口：套用旧卷在列，且是四列布局', () => {
  const page = read('src/screens/compose.js');
  assert.ok(page.includes("id: 'reuse'"), '有套用旧卷入口');
  assert.ok(page.includes('data-reuse-go'), '套用按钮接好了');
  assert.ok(page.includes("compose.duplicate(sourceId"), '套用走复制旧卷的数据层');
  assert.ok(page.includes('repeat(4,minmax(0,1fr))'), '四张入口卡并列');
});

await test('卷面顶部：体检横条 + 试卷预览，去掉分组头但保留整组排序', () => {
  const board = read('src/screens/compose/board.js');
  assert.ok(board.includes('data-check'), '体检条在卷面区');
  assert.ok(board.includes('data-preview'), '试卷预览在卷面区');
  assert.ok(board.includes('<b>试卷预览</b>'), '文案叫试卷预览，不是印出来的样子');
  assert.ok(!board.includes('印出来的样子'), '旧文案已去掉');
  assert.ok(!board.includes('cb-grp-h'), '「一、客观题」分组头已去掉');
  assert.ok(board.includes('data-grp-move'), '整组排序挪到体检条，功能没丢');
  assert.ok(board.includes('.cr-health{display:flex'), '体检横向排布');
});

await test('试卷预览套用归档同款 A3 标准卷：旧的自绘 A4 预览整块删掉', () => {
  const board = read('src/screens/compose/board.js');
  assert.ok(board.includes('standardPaperHtml'), '卷面走归档那套标准卷渲染');
  assert.ok(board.includes('data-pv-stage') && board.includes('data-pv-canvas'), '卷面可缩放、拖拽平移');
  assert.ok(board.includes('data-pv-zoom-in') && board.includes('data-pv-zoom-fit'), '缩放按钮在预览里');
  assert.ok(board.includes('data-pv-export') && board.includes('data-pv-print'), '预览里能导出、打印');
  assert.ok(!board.includes('data-pv-paper'), '跟随 / A3 / A4 切换已删');
  assert.ok(!board.includes('previewHtml('), '旧的自绘 A4 预览已删');
  assert.ok(!board.includes('印出来”的样子') && !board.includes('印出来的样子'), '旧提示文案已删');
});

await test('试卷预览与试卷归档共用同一套卷面阅览器', () => {
  const board = read('src/screens/compose/board.js');
  const archive = read('src/screens/bank/paper-archive.js');
  const viewer = read('src/ui/paper-viewer.js');
  assert.ok(board.includes("from '../../ui/paper-viewer.js'"), '组卷接的是公共阅览器');
  assert.ok(archive.includes("from '../../ui/paper-viewer.js'"), '归档接的是同一份阅览器');
  assert.ok(viewer.includes('export function mountPaperViewer'), '缩放/平移只实现一次');
});

await test('试卷预览卷面直接拖题：排序 / 移出 / 加入 / 换题都走同一套编排', () => {
  const sp = read('src/modules/standard-paper/index.js');
  const board = read('src/screens/compose/board.js');
  const viewer = read('src/ui/paper-viewer.js');
  const archive = read('src/screens/bank/paper-archive.js');
  assert.ok(sp.includes('interactive = false'), '标准卷默认不开拖拽，归档打印不受影响');
  assert.ok(sp.includes('data-drag-card') && sp.includes('data-i='), '开拖拽时题目带卷内索引/组，不靠题号猜落点');
  assert.ok(board.includes('interactive: true'), '组卷预览开了拖拽');
  assert.ok(board.includes("el.closest?.('[data-pv-stage]')"), '预览空白处＝追加到卷末');
  assert.ok(board.includes('.cr-pv .q[data-drag-card]{position:relative'), '插入线贴着预览里的题');
  assert.ok(board.includes('在「试卷预览」的卷面上直接拖题'), '界面上说清楚了卷面能拖');
  assert.ok(viewer.includes('[data-drag-card]'), '拖题时不会同时平移画布');
  assert.ok(!archive.includes('interactive:'), '归档页仍是纯展示，没有拖拽标记');
});

await test('拖拽位置标记：源题标原第几题，落点标放到第几题（fixed 不随卷面缩放）', () => {
  const eng = read('src/ui/drag-edit.js');
  const board = read('src/screens/compose/board.js');
  assert.ok(eng.includes('originLabelOf'), '引擎支持源位置文案回调');
  assert.ok(eng.includes('markOf'), '引擎支持落点文案回调');
  assert.ok(eng.includes('de-badge-origin') && eng.includes('de-badge-drop'), '两块位置牌各有样式');
  assert.ok(eng.includes('position:fixed'), '位置牌 fixed，不随 A3 卷面缩放');
  assert.ok(eng.includes('clearBadges()'), '松手/取消/销毁时牌都撤掉，不留残影');
  assert.ok(board.includes('原第 '), '源牌显示原第几题');
  assert.ok(board.includes('放到第 '), '落点牌显示放到第几题');
  assert.ok(board.includes('移出到试题篮'), '拖到篮有明确提示');
  assert.ok(board.includes('追加到卷末'), '空白处追加有明确提示');
});

console.log(`\n通过 ${passed} 项\n`);
