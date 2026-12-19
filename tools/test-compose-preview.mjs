// 组卷「我的卷子」预览回归（2026-12-06）：
//   1) 列表要有「预览」入口，和题库试卷归档共用 A3 标准卷；
//   2) 按题号切题 / 按图切题的讲评卷，题目不在题库里，预览不能整卷显示「题目已删除」。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import { standardPaperHtml } from '../src/modules/standard-paper/index.js';
import { seedDemo } from './fixtures-demo.mjs';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(p, 'utf8');

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n组卷「我的卷子」预览（列表入口 / 讲评卷题面兜底）\n');

await test('取题：正式卷查题库，Word 讲评卷用 item.question 快照', async () => {
  const q = await bank.save({
    type: 'choice', stem: '题库里的正式题', options: ['A．1', 'B．2'], parts: [{ answer: 'A' }],
  });
  const paper = {
    items: [
      { questionId: q.id, score: 5, group: '一、选择题' },
      {
        questionId: 'rw_1', score: 10, group: '二、解答题',
        question: { type: 'solve', stem: 'Word 切出的题干', parts: [{ answer: '42' }] },
      },
    ],
  };
  const qs = await compose.previewQuestions(paper);
  assert.equal(qs.length, 2);
  assert.equal(qs[0].stem, '题库里的正式题');
  assert.equal(qs[1].stem, 'Word 切出的题干');
  assert.equal(qs[1].parts[0].answer, '42');
  assert.equal(qs[1]._i, 1);
});

await test('取题：按图切题讲评卷用 item.image，答案／提示跟着卷面走', async () => {
  const paper = {
    origin: 'review-images',
    items: [{
      questionId: 'review_img_x_0', image: 'data:image/png;base64,AAA',
      answer: 'A', hint: '提示一', score: 5, group: '',
    }],
  };
  const qs = await compose.previewQuestions(paper);
  assert.equal(qs.length, 1);
  assert.deepEqual(qs[0].images, ['data:image/png;base64,AAA']);
  assert.equal(qs[0].parts[0].solution, '提示一');
});

await test('卷面渲染：讲评卷题面真的出现在 A3 预览里，不是「题目已删除」', async () => {
  const qs = await compose.previewQuestions({
    items: [
      { questionId: 'rw_1', question: { type: 'solve', stem: 'Word 题干甲', parts: [] } },
      { questionId: 'review_img_x_0', image: 'data:image/png;base64,BBB' },
    ],
  });
  const html = standardPaperHtml({ title: '讲评卷', questions: qs, answers: 'none', sizeToggle: false });
  assert.ok(html.includes('Word 题干甲'), '题干上卷面');
  assert.ok(html.includes('data:image/png;base64,BBB'), '题图上卷面');
  assert.ok(!html.includes('题目已删除'), '没有占位题');
});

await test('31 题整卷：A3 自动续张，预览不再只显示前 24 题', () => {
  const qs = Array.from({ length: 31 }, (_, i) => ({
    id: `q${i}`, stem: `第${i + 1}题`, type: 'fill', parts: [],
  }));
  const html = standardPaperHtml({ title: '31 题卷', questions: qs, answers: 'none', sizeToggle: false });
  assert.ok(html.includes('第31题'), '最后一题在卷面上');
  assert.equal((html.match(/class="sheet"/g) || []).length, 3, '三张 A3');
  assert.ok(html.includes('共 6 页'), '页码总数跟着变');
});

await test('组卷详情也走同一个取题入口，打开讲评卷不再整卷空白', () => {
  const src = read('src/screens/compose.js');
  assert.ok(src.includes('compose.previewQuestions(p)'), '详情取题走统一入口');
  assert.ok(!/map\[id\] = await bank\.get\(id\)/.test(src), '不再只查题库');
  assert.ok(src.includes('const ids = (p.items ?? []).map((it) => it.questionId);'), '题数/归档仍用到的 ids 变量还在');
});

await test('我的卷子列表有「预览」按钮，打开归档同款弹窗', () => {
  const src = read('src/screens/compose.js');
  assert.ok(src.includes('data-preview-paper='), '每行都有预览按钮');
  assert.ok(src.includes('openPaperPreview('), '按钮接到预览弹窗');
  const modal = read('src/ui/paper-preview-modal.js');
  assert.ok(modal.includes('standardPaperHtml('), '弹窗用同一份标准卷渲染');
  assert.ok(modal.includes('mountPaperViewer('), '弹窗有缩放与拖拽平移');
  assert.ok(modal.includes("e.key === 'Escape'"), 'Esc 能关弹窗');
  assert.ok(modal.includes('compose.previewQuestions(paper)'), '弹窗也按统一入口取题');
});

console.log(`\n通过 ${passed} 项\n`);
