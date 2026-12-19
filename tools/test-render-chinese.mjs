// 语文呈现规范回归（标准 E）：材料卡 / 分条答案 / 例文折叠 / 两栏选项判定
import assert from 'node:assert/strict';
import { test } from './lib/harness.mjs';
import { materialCardHtml, chineseAnswerHtml, chineseSolutionHtml, MATERIAL_TYPE_LABELS } from '../src/modules/render/index.js';

await test('材料卡：长现代文折叠成标题行，短诗文默认展开', () => {
  const long = materialCardHtml({ subKind: 'literary', title: '牡丹的风骨', author: '顾晓蕊', body: '一'.repeat(2314) });
  assert.ok(long.startsWith('<details'), '长文应是 <details> 折叠卡');
  assert.ok(long.includes('牡丹的风骨') && long.includes('顾晓蕊'), '标题作者在摘要行');
  assert.ok(/展开全文/.test(long), '折叠提示带字数');
  const poem = materialCardHtml({ subKind: 'poem', title: '阙题', body: '道由白云尽，春与青溪长。' });
  assert.ok(poem.startsWith('<div'), '短诗默认展开');
  assert.ok(poem.includes('mat-badge') && poem.includes('古诗'));
});

await test('材料卡：文言文译文独立折叠、应用文表格原样', () => {
  const m = materialCardHtml({ subKind: 'classical', title: '烛之武退秦师', body: '晋侯、秦伯围郑……', translation: '晋文公联合秦穆公包围郑国……' });
  assert.ok(m.includes('参考译文'), '译文折叠块标题');
  assert.ok(!m.startsWith('<details'), '文言文正文默认展开');
  const t = materialCardHtml({ subKind: 'applied', title: '实习总结', kind: 'table', body: '', tables: [{ rows: [['总结', ''], ['正文', '']] }] });
  assert.ok(t.includes('<table'), '表格用 tableHtml 渲染');
  assert.ok(MATERIAL_TYPE_LABELS['essay-material'] === '作文材料');
});

await test('分条答案：单字母大徽章、①②③ 逐条（D2/D3）', () => {
  assert.equal(chineseAnswerHtml('B', { subject: 'chinese' }), '<span class="ans-letter">B</span>');
  const multi = chineseAnswerHtml('在童年记忆中，牡丹是……；\n它承载了……；\n突出了……', { subject: 'chinese' });
  assert.ok(multi.includes('ans-lines') && (multi.match(/class="ans-line"/g) ?? []).length === 3, '三条答案逐条渲染');
  assert.ok(multi.includes('①'), '条号徽章');
  const math = chineseAnswerHtml('$x=1$', { subject: 'math' });
  assert.ok(!math.includes('ans-lines'), '数学答案不套语文版式');
});

await test('解析：【例文】块折叠、审题立意在外（D4）', () => {
  const html = chineseSolutionHtml('【例文】\n站在新的起点\n人生路上……\n【详解】这是一则命题作文题。\n立意：\n1.新起点……', { subject: 'chinese' });
  assert.ok(html.includes('例文'), '例文折叠块');
  const m = html.match(/<details[^>]*>[\s\S]*?<\/details>/g) ?? [];
  assert.ok(m.length === 1, '例文一个折叠块');
  assert.ok(html.includes('这是一则命题作文题'), '审题部分在折叠块外');
  const plain = chineseSolutionHtml('解：由已知得……', { subject: 'math' });
  assert.ok(!plain.includes('<details'), '数学解析不折叠');
});
