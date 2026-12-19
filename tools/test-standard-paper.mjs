// 标准卷模块回归：整卷判定 + A3 四页渲染 + 导出尺寸。
// 注：题库「题目预览」已按用户要求收敛为单题卡；整卷视图只在试卷归档 / 组卷预览使用。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { isFromPaper, standardPaperHtml, buildPrintableHtml, PREVIEW_CSS, bindSizeToggle } from '../src/modules/standard-paper/index.js';

const qs = [
  { id: '1', stem: '已知集合 A={1,2}，求子集个数', type: 'choice', options: ['2', '4', '8', '16'], answer: 'B', group: '2026春考数学模拟卷（一）' },
  { id: '2', stem: '如图在四棱锥P-ABCD中求证 PA∥面BDE', type: 'solve', answer: '证明略', source_file: '2026春考.pdf' },
  { id: '3', stem: '计算 log₂8', type: 'fill', answer: '3' },
];

await test('来源判定：整卷录入 vs 单题录入', () => {
  assert.equal(isFromPaper(qs[0]), true, '有 group 算整卷');
  assert.equal(isFromPaper(qs[1]), true, 'PDF 来源算整卷');
  assert.equal(isFromPaper(qs[2]), false, '单题不算整卷');
  assert.equal(isFromPaper(null), false);
});

await test('A3 标准卷：四页同屏、卷头只在第1页、密封线', () => {
  const h = standardPaperHtml({ title: '测试卷', questions: qs });
  assert.match(h, /第 1 页/);
  assert.match(h, /第 2 页/);
  assert.match(h, /第 3 页/);
  assert.match(h, /第 4 页/);
  assert.equal((h.match(/class="head"/g) || []).length, 1, '卷头只在第1页');
  assert.match(h, /class="seal"/, '有密封线');
  assert.equal((h.match(/class="sheet"/g) || []).length, 2, '两张 A3');
  assert.match(h, /第一张 A3/);
  assert.match(h, /第二张 A3/);
  assert.match(h, /data-stdsize/, '有 A4 切换按钮');
});

await test('题目内容进标准卷：题干/选项/答案都在', () => {
  const h = standardPaperHtml({ title: '测试卷', questions: qs });
  assert.ok(h.includes('子集个数'));
  assert.ok(h.includes('四棱锥'));
  assert.ok(h.includes('答：'));
  assert.ok(h.includes('A．'), '选项带字母编号');
});

await test('预览 CSS：A3 两栏、A4 拆独立竖版、打印复位', () => {
  assert.match(PREVIEW_CSS, /grid-template-columns:23mm 1fr 1fr/);
  assert.match(PREVIEW_CSS, /\[data-mode="a4"\]\{display:contents\}/);
  assert.match(PREVIEW_CSS, /width:210mm;min-height:297mm/);
  assert.match(PREVIEW_CSS, /@media print/);
});

await test('A4 切换：bindSizeToggle 暴露接口', () => {
  assert.match(bindSizeToggle.toString(), /data-stdsize/);
  assert.match(bindSizeToggle.toString(), /dataset\.mode = mode/);
  assert.match(bindSizeToggle.toString(), /a4mode/);
});

await test('导出尺寸：A3 420×297 横向，A4 210×297 纵向', () => {
  for (const [size, want] of [['a3', '420mm 297mm'], ['a4', '210mm 297mm']]) {
    const h = buildPrintableHtml({ title: '测试卷', questions: qs, size });
    assert.ok(h.includes(want), size + ' 导出尺寸应为 ' + want);
    assert.match(h, /@media print/);
    assert.ok(h.includes('子集个数'), '导出含题目内容');
  }
});

await test('接入点：题库题目预览只留单题卡，整卷标准版已移除', () => {
  const views = readFileSync('src/screens/bank/views.js', 'utf8');
  const preview = readFileSync('src/screens/bank/preview.js', 'utf8');
  for (const [name, src] of [['views.js', views], ['preview.js', preview]]) {
    assert.doesNotMatch(src, /data-view-paper/, name + ' 不该再有整卷标准版切换');
    assert.doesNotMatch(src, /data-view-single/, name + ' 不该再有单题卡切换');
    assert.doesNotMatch(src, /data-view-export/, name + ' 不该再有导出标准卷按钮');
    assert.doesNotMatch(src, /data-standard-paper/, name + ' 不该再有标准卷卡槽');
  }
  assert.doesNotMatch(views, /看法：/, '看法切换条整行已删');
  assert.match(views, /data-qblock/, '单题卡题面仍在');
  assert.match(preview, /data-qblock/, '单题卡答案展开逻辑仍在');
  assert.doesNotMatch(preview, /standardPaperHtml/, '预览不再挂载整卷标准卷');
  assert.doesNotMatch(preview, /qblock\.hidden/, '单题卡不再被隐藏');
  // 整卷能力没删：归档页仍用标准卷渲染与导出，模块函数继续测
  assert.match(readFileSync('src/screens/bank/paper-archive.js', 'utf8'), /buildPrintableHtml/, '整卷导出仍在试卷归档页');
});

await test('数据只有一份：标准卷不改题目、不写库', () => {
  const src = readFileSync('src/modules/standard-paper/index.js', 'utf8');
  assert.doesNotMatch(src, /data\.put\(/, '不写数据库');
  assert.doesNotMatch(src, /localStorage/, '不另存本地');
});

console.log('\n标准卷视图回归通过\n');
