// 组卷导出统一（2026-11-20 用户拍板）回归：
//   1. 三处入口收敛成一个「导出…」面板，与试卷归档共用 ui/export-panel.js；
//   2. 纸张/内容只作用于这一次导出——effectivePaper 是纯函数，卷子一个字不改；
//   3. 内容三档：纯试卷 / 学生卷（解析另起页放卷末）/ 只要答案解析；
//   4. 导出前体检（缺题、缺答案、分值对不上、重复题）只提醒不拦；
//   5. B4 纸张（8K/16K 用户明确不做）；教师卷按拍板放第二批，面板里置灰标注。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import { precheck } from '../src/modules/compose/precheck.js';
import { pageSize, normalizeLayout } from '../src/modules/compose/layout.js';
import { seedDemo } from './fixtures-demo.mjs';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
const read = (p) => readFileSync(p, 'utf8');

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n组卷导出统一（面板 / 临时换纸 / 三档内容 / 体检）\n');

let paperId;
await test('准备：2 道有答案 + 1 道没答案，卷头写 150 分', async () => {
  for (let i = 1; i <= 2; i++) {
    const q = await bank.save({ type: 'choice', stem: `有答案${i}`, options: ['A．1', 'B．2'], parts: [{ answer: 'A', solution: '因为 A 对' }] });
    await bank.cartAdd(q.id);
  }
  const q3 = await bank.save({ type: 'solve', stem: '没答案的题', parts: [{}] });
  await bank.cartAdd(q3.id);
  const r = await compose.fromCart({ title: '导出统一测试卷', header: { totalScore: 150 } });
  paperId = r.id;
  assert.ok(paperId);
});

/* ---------- 临时换纸：纯函数，绝不写库 ---------- */

await test('effectivePaper：换纸只出内存副本，原卷子一字不改', async () => {
  const before = await compose.get(paperId);
  const copy = compose.effectivePaper(before, { paperSize: 'a3', content: 'student' });
  copy.layout.paper = 'B4';
  copy.layout.columns = 2;
  const after = await compose.get(paperId);
  assert.notEqual(before, copy, '必须返回新对象');
  assert.equal(after.layout?.paper, before.layout?.paper ?? after.layout?.paper, '库里版式没被改');
  assert.equal(after.withAnswers, before.withAnswers, '库里 withAnswers 没被改');
});

await test('B4 横向 = 364×257（8K/16K 不做）', () => {
  const s = pageSize({ paper: 'B4', orientation: 'landscape' });
  assert.equal(s.w, 364);
  assert.equal(s.h, 257);
  assert.equal(normalizeLayout({ paper: '8K' }).paper, 'A4', '8K 不在白名单，退回 A4');
});

await test('A3 横向 = 420×297，A4 纵向 = 210×297', () => {
  assert.deepEqual([pageSize({ paper: 'A3', orientation: 'landscape' }).w, pageSize({ paper: 'A3', orientation: 'landscape' }).h], [420, 297]);
  assert.deepEqual([pageSize({ paper: 'A4', orientation: 'portrait' }).w, pageSize({ paper: 'A4', orientation: 'portrait' }).h], [210, 297]);
});

await test('换纸会同时把栏数配对（A3/B4 两栏，A4 单栏）', () => {
  const paper = { title: 'x', layout: { paper: 'A4', orientation: 'portrait', columns: 1 } };
  assert.equal(compose.effectivePaper(paper, { paperSize: 'a3' }).layout.columns, 2);
  assert.equal(compose.effectivePaper(paper, { paperSize: 'b4' }).layout.columns, 2);
  assert.equal(compose.effectivePaper(paper, { paperSize: 'a4' }).layout.columns, 1);
  assert.equal(compose.effectivePaper(paper, { paperSize: 'a3' }).layout.orientation, 'landscape');
});

/* ---------- 三档内容 ---------- */

await test('纯试卷：正文不含答案，也没有答案页', async () => {
  const r = await compose.exportHtml(paperId, { content: 'plain' });
  assert.ok(!r.text.includes('答案：'), '不该出现答案');
  assert.ok(!r.text.includes('参考答案与解析'), '不该出现答案页');
});

await test('学生卷：解析另起一页放卷末，不占题目位置', async () => {
  const r = await compose.exportHtml(paperId, { content: 'student' });
  assert.ok(r.text.includes('参考答案与解析'), '要有答案页');
  assert.ok(r.text.includes('解：因为 A 对'), '解析要印出来');
  assert.ok(r.text.includes('answer-page'), '答案页独立成块');
  const bodyAt = r.text.indexOf('<div class="cols">');
  const ansAt = r.text.indexOf('<div class="answer-page');
  assert.ok(ansAt > bodyAt, '答案页必须在正文之后');
});

await test('只要答案解析：不印题目', async () => {
  const r = await compose.exportHtml(paperId, { content: 'key' });
  assert.ok(r.text.includes('参考答案与解析'));
  assert.ok(!r.text.includes('有答案1'), '不该印题干');
  assert.ok(r.text.includes('answer-page only'), '只有答案时不额外分页');
});

await test('Word：三档内容分别落到纯正文 / 另起页 / 只要答案', async () => {
  const txt = (bytes) => new TextDecoder().decode(bytes);
  const plain = txt((await compose.exportDocx(paperId, { content: 'plain' })).bytes);
  assert.ok(!plain.includes('参考答案与解析'));
  const student = txt((await compose.exportDocx(paperId, { content: 'student' })).bytes);
  assert.ok(student.includes('参考答案与解析'));
  assert.ok(student.includes('w:type="page"'), '答案页要另起一页');
  const key = txt((await compose.exportDocx(paperId, { content: 'key' })).bytes);
  assert.ok(key.includes('参考答案与解析'));
  assert.ok(!key.includes('有答案1'), '只要答案时不印题干');
});

await test('纯文本：三档都能导，且学生卷带解析', async () => {
  const plain = await compose.exportText(paperId, { content: 'plain' });
  assert.ok(!plain.text.includes('答案：'));
  const student = await compose.exportText(paperId, { content: 'student' });
  assert.ok(student.text.includes('答案：A') && student.text.includes('解：'));
  const key = await compose.exportText(paperId, { content: 'key' });
  assert.ok(!key.text.includes('有答案1'));
});

/* ---------- 文件名 ---------- */

await test('文件名带内容与纸张标签，老调用仍退回「标题.docx」', () => {
  const p = { title: '高二数学 月考/一' };
  assert.equal(compose.exportFileName(p, { content: 'student', paperSize: 'a3', format: 'docx' }), '高二数学 月考_一-学生卷-A3.docx');
  assert.equal(compose.exportFileName(p, { content: 'key', paperSize: 'a4', format: 'pdf' }), '高二数学 月考_一-答案解析-A4.pdf');
  assert.equal(compose.exportFileName(p), '高二数学 月考_一.docx');
});

/* ---------- 导出前体检 ---------- */

await test('体检：能说出缺答案的是第几题', async () => {
  const paper = await compose.get(paperId);
  const questions = {};
  for (const it of paper.items) questions[it.questionId] = await bank.get(it.questionId);
  const r = precheck(paper, questions, { content: 'student' });
  assert.ok(r.problems.some((x) => x.includes('第 3 题') && x.includes('没有答案')), r.problems.join(' / '));
});

await test('体检：选纯试卷时不再唠叨缺答案', async () => {
  const paper = await compose.get(paperId);
  const questions = {};
  for (const it of paper.items) questions[it.questionId] = await bank.get(it.questionId);
  const r = precheck(paper, questions, { content: 'plain' });
  assert.ok(!r.problems.some((x) => x.includes('没有答案')), r.problems.join(' / '));
});

await test('体检：已删题 / 分值差额 / 重复题都能识别', () => {
  const q = { id: 'q1', stem: '题', parts: [{ answer: 'A' }] };
  const paper = {
    title: 't',
    header: { totalScore: 100 },
    items: [
      { questionId: 'q1', score: 10 },
      { questionId: 'gone', score: 10 },
      { questionId: 'q1', score: 10 },
    ],
  };
  const r = precheck(paper, { q1: q }, { content: 'plain' });
  assert.equal(r.stats.missing, 1);
  assert.equal(r.stats.duplicate, 1);
  assert.ok(r.problems.some((x) => x.includes('题目已删除') || x.includes('已被删除')));
  assert.ok(r.problems.some((x) => x.includes('差 70 分')), r.problems.join(' / '));
  assert.ok(r.problems.some((x) => x.includes('同一道题')));
});

await test('体检不拦导出：problems 只是文字，没有任何 throw', () => {
  const r = precheck({ items: [], header: {} }, {}, { content: 'key' });
  assert.ok(Array.isArray(r.problems));
  assert.ok(r.problems.length > 0, '空卷至少要说一句');
});

/* ---------- 源码接线 ---------- */

await test('入口收敛：列表行/详情都指向同一个导出面板', () => {
  const page = read('src/screens/compose.js');
  assert.ok(page.includes("from './compose/export.js'"), '页面引用统一导出入口');
  assert.ok(!page.includes('data-docx'), '老的「导出 Word」按钮已收敛');
  assert.ok(!page.includes('data-format'), '详情页的「导出为」下拉已收敛');
  assert.equal((page.match(/openPaperExport\(/g) ?? []).length, 2, '列表行 + 详情各一处（定义在 export.js）');
});

await test('归档页与组卷共用公共面板，不是各写一套', () => {
  const pa = read('src/screens/bank/paper-archive.js');
  assert.ok(pa.includes("from '../../ui/export-panel.js'"), '归档引用公共面板');
  assert.ok(pa.includes('EXPORT_PANEL_CSS'), '公共面板样式也要注入');
  assert.ok(!pa.includes('pa-dlg-mask'), '归档自己的弹窗样式已删干净');
});

await test('面板本身：记住设置只存枚举、体检随选择重算、内容四档都真能用', () => {
  const panel = read('src/ui/export-panel.js');
  assert.ok(panel.includes('tiku.export.'), '记住上次设置');
  assert.ok(panel.includes('savePref(remember, state)'), '关面板才写偏好');
  assert.ok(!panel.includes('question'), '面板不碰任何题目数据');
  assert.ok(panel.includes('typeof warn === \'function\''), '体检结论跟着当前选择走');
  const exp = read('src/screens/compose/export.js');
  assert.ok(exp.includes("v: 'teacher'"), '教师卷在列');
  assert.ok(!/v: 'teacher'[\s\S]{0,80}disabled: true/.test(exp), '教师卷第二批已上线，不许再置灰');
  assert.ok(!exp.includes('8K') || exp.includes('8K/16K'), '8K/16K 不做，别混进来');
});

console.log(`\n通过 ${passed} 项\n`);
