// 语文卷切题回归：真实卷（山东省2026年春季高考语文，考生回忆版解析版）
// 背景（2026-11-09 实测）：
//   ① 数学管线切这份卷：38 题（真 29）、4 篇阅读材料被静默丢弃、答案区"24./25."被切成假题
//      造成 25–28 重复、【N题详解】不回填导致 11–20 解析 0 字、"古诗文名句默写"误判 poem
//   ② autoWrapMath 把默写空线 ________ 包成 $__________$
// 修复：chinese.js 专用管线 + splitPaper 顶部学科路由（语文板块选择 → chinese 管线，防窜用）。
// 本文件同时守住两件事：语文切得对；数学路径一行没变。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { splitPaperChinese } from '../src/modules/importer/chinese.js';
import { splitPaper } from '../src/modules/importer/index.js';
import { buildDraft } from '../src/modules/importer/build-draft.js';
import { REAL_PAPER } from './fixtures/paper-math.mjs';

const CN_PAPER = readFileSync(new URL('./fixtures/语文春季高考2026.txt', import.meta.url), 'utf-8');
const res = splitPaperChinese(CN_PAPER);
const byNo = Object.fromEntries(res.questions.map((q) => [String(q.no), q]));
const mat = Object.fromEntries(res.materialGroups.map((g) => [g.id, g]));

await test('切出恰好 29 题：0 幽灵题、0 假重复、题号连续', () => {
  assert.equal(res.questions.length, 29, `应 29 题，实际 ${res.questions.length}`);
  assert.deepEqual(res.questions.map((q) => Number(q.no)), Array.from({ length: 29 }, (_, i) => i + 1));
});

await test('8 个材料组：诗文/文言/现代文/文学/表格/作文材料全吸附（R1）', () => {
  assert.equal(res.materialGroups.length, 8);
  assert.deepEqual([mat.G1.type, mat.G1.title, mat.G1.questionNos], ['poem', '阙题', ['10']]);
  assert.deepEqual([mat.G2.type, mat.G2.questionNos], ['modern', ['11', '12', '13']]);
  assert.equal(mat.G4.type, 'classical');
  assert.ok((mat.G4.translation ?? '').length > 100, '文言文参考译文要回填到材料组');
  assert.deepEqual([mat.G7.type, mat.G7.title, mat.G7.author, mat.G7.questionNos],
    ['literary', '牡丹的风骨', '顾晓蕊', ['24', '25', '26', '27', '28']]);
  assert.deepEqual([mat.G8.type, mat.G8.questionNos], ['essay-material', ['29']]);
  assert.deepEqual([mat.G6.type, mat.G6.tableIdxs], ['applied', [0]], '应用文表格要挂材料（R7）');
  // 材料不是幽灵题：正文挂在材料组，不在任何题干里
  assert.ok(!res.questions.some((q) => /齐鲁文化"二元一体"是指齐文化与鲁文化/.test(q.stem)), '齐鲁材料不能混进题干');
  assert.ok(!res.questions.some((q) => /晋侯、秦伯围郑/.test(q.stem)), '文言文不能混进题干');
});

await test('集中答案区不产生假题（R2）：25–28 不重复', () => {
  const nos = res.questions.map((q) => String(q.no));
  for (const n of ['25', '26', '27', '28']) {
    assert.equal(nos.filter((x) => x === n).length, 1, `第 ${n} 题只能出现一次`);
  }
});

await test('答案回填：同行多题、换行分段、分条要点（D1/D2/D3）', () => {
  assert.equal(byNo['11'].answer, 'B');
  assert.equal(byNo['12'].answer, 'A');
  assert.equal(byNo['13'].answer, 'C');
  assert.equal(byNo['17'].answer, 'A');
  assert.equal(byNo['19'].answer, 'C');
  assert.equal(byNo['20'].answer, 'D');
  assert.equal(byNo['21'].type, 'dictation');
  assert.equal(byNo['21'].answer.split('\n').length, 3, '默写 3 空逐行对齐');
  assert.ok((byNo['24'].answer ?? '').split('\n').length >= 2, '主观题答案分条');
  assert.ok(byNo['24'].answer.includes('童年记忆'), '24 题答案应是牡丹材料题答案');
});

await test('【N题详解】逐题回填解析、【导语】挂材料（R3）', () => {
  for (const n of ['11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '24', '25', '26', '27', '28']) {
    assert.ok((byNo[n].solution ?? '').length > 20, `第 ${n} 题解析不应为空`);
  }
  assert.ok((mat.G7.lead ?? '').includes('牡丹'), '导语要挂到材料组');
});

await test('题型判定（R9：默写优先于古诗）', () => {
  assert.equal(byNo['10'].type, 'poem');
  assert.equal(byNo['21'].type, 'dictation');
  assert.equal(byNo['22'].type, 'short');
  assert.equal(byNo['23'].type, 'short');
  assert.equal(byNo['29'].type, 'essay');
  for (const n of ['11', '12', '13', '14', '15', '16']) assert.equal(byNo[n].type, 'modern');
  for (const n of ['17', '18', '19', '20']) assert.equal(byNo[n].type, 'wenyan');
});

await test('分值继承：大题头/每小题N分/共N分÷题数/小节（4分）/单题大题（R6）', () => {
  for (const n of ['1', '5', '10']) assert.equal(byNo[n].score, 2);
  for (const n of ['11', '16', '17', '20', '24', '28']) assert.equal(byNo[n].score, 3);
  assert.equal(byNo['23'].score, 4, '「应用文修改（4分）」小节分值');
  assert.equal(byNo['29'].score, 45, '六、本大题45分 单题总分');
});

await test('作文规范（D4）：例文入解析、answer 留空、材料+要求在题干', () => {
  assert.equal(byNo['29'].answer, '');
  assert.ok(/^【例文】/.test(byNo['29'].solution), '例文应在解析区');
  assert.ok(byNo['29'].solution.includes('站在新的起点'), '例文内容保留');
  assert.ok(byNo['29'].stem.includes('要求'), '要求行在题干');
  assert.ok((mat.G8.text ?? '').includes('书山学海'), '作文材料吸附到 G8');
});

await test('学科路由（防窜用）：语文走专用管线，数学路径行为不变', () => {
  // 语文 → chinese 管线（有材料组）
  const viaRoute = splitPaper(CN_PAPER, { subject: 'chinese' });
  assert.equal(viaRoute.questions.length, 29);
  assert.equal(viaRoute.materialGroups.length, 8);
  assert.ok(viaRoute.questions.every((q) => q.subject === 'chinese'));
  // auto 检测：卷名/正文含「语文/文言文/作文」→ 也走 chinese
  const viaAuto = splitPaper(CN_PAPER, { subject: 'auto' });
  assert.equal(viaAuto.materialGroups?.length, 8, '自动判定也应命中语文管线');
  // 同一份卷子强制选数学 → 必须走数学管线（不许语文规则窜用），行为与改造前一致
  const asMath = splitPaper(CN_PAPER, { subject: 'math', dedupeByNo: true });
  assert.equal(asMath.materialGroups, undefined, '数学管线没有材料组概念');
  assert.ok(asMath.questions.length > 0, '数学管线仍能切（老师选错了科也切得出，只是没材料组）');
  // 数学卷 → 数学管线
  const mathPaper = splitPaper(REAL_PAPER, { subject: 'math' });
  assert.equal(mathPaper.materialGroups, undefined);
  assert.ok(mathPaper.questions.length >= 7);
});

await test('R8：语文题不做数学化包裹（默写空线不进 $）', () => {
  const d = buildDraft({ ...byNo['21'], subject: 'chinese' });
  assert.ok(!d.stem.includes('$'), '语文题干不能出现 $');
  assert.ok(d.stem.includes('__________'), '默写空线保留原样');
  const d2 = buildDraft({ stem: '求 f(x)=x2 的极值', subject: 'math' });
  assert.ok(d2.stem.includes('$') || d2.stem.includes('^'), '数学题照旧数学化');
});

await test('挂靠关系：材料组首题 lead，其余 child（标准 C）', () => {
  assert.equal(byNo['24'].materialRole, 'lead');
  assert.equal(byNo['25'].materialRole, 'child');
  assert.equal(byNo['24'].blankNo, 1);
  assert.equal(byNo['26'].blankNo, 3);
  assert.equal(byNo['10'].materialRole, 'lead');
});

import { toCard, fromCardFull, validateCard, cardSummary } from '../src/modules/importer/card.js';
import { confidenceOf } from '../src/modules/importer/normalize.js';

await test('题卡 v2：材料组随卡走、fromCardFull 还原挂靠', () => {
  const card = toCard({ title: '语文卷', subject: 'chinese', questions: res.questions, materialGroups: res.materialGroups });
  assert.equal(card.version, 2);
  assert.equal(card.materialGroups.length, 8);
  const v = validateCard(card);
  assert.ok(v.ok, `不该有 error：${v.errors.join('；')}`);
  const { questions, materialGroups } = fromCardFull(card);
  assert.equal(questions.length, 29);
  assert.equal(materialGroups.length, 8);
  assert.equal(questions.find((q) => q.no === '24').materialId, 'G7');
  assert.ok(cardSummary(card).byType.includes('文言文阅读'), '题卡摘要显示语文题型中文名');
});

await test('题卡校验（标准 G）：没材料的阅读题警告、$ 污染拦截', () => {
  const bad = toCard({ subject: 'chinese', questions: [{ no: '1', type: 'modern', stem: '没有材料的阅读理解题', subject: 'chinese' }] });
  assert.ok(validateCard(bad).warnings.some((w) => /没挂材料/.test(w)));
  const bad2 = toCard({ subject: 'chinese', questions: [{ no: '2', type: 'choice', stem: '默写空 $__________$', options: ['A. 1', 'B. 2'], answer: 'A', subject: 'chinese' }] });
  const vb2 = validateCard(bad2);
  assert.ok(vb2.errors.some((w) => /数学化污染/.test(w)), '语文 $ 污染应拦住入库');
  assert.ok(!vb2.ok);
});

await test('置信度语文规则：$ 污染重罚、阅读没材料重罚、作文无答案不罚', () => {
  const good = confidenceOf({ stem: '文中画线句子采用了什么修辞？', type: 'modern', subject: 'chinese', no: '25', answer: '排比', materialId: 'G7' });
  const noMat = confidenceOf({ stem: '文中画线句子采用了什么修辞？', type: 'modern', subject: 'chinese', no: '25', answer: '排比' });
  assert.ok(good - noMat >= 30, `没材料应重罚（${good} vs ${noMat}）`);
  const dirty = confidenceOf({ stem: '默写 ________ 污染 $x$', type: 'dictation', subject: 'chinese', no: '21', answer: '悠悠我心' });
  assert.ok(dirty <= 60, `$ 污染应重罚（${dirty}）`);
  const essay = confidenceOf({ stem: '请以"站在新的起点"为题写一篇文章，不少于700字', type: 'essay', subject: 'chinese', no: '29' });
  const sameNoAns = confidenceOf({ stem: '请以"站在新的起点"为题写一篇文章，不少于700字', type: 'short', subject: 'chinese', no: '29' });
  assert.ok(essay - sameNoAns >= 15, '作文 answer 留空是设计（D4），不该按"没答案"罚');
});
