// 英语呈现规范回归（标准 E 复用）：材料卡徽章文案对照 english.js 产出的 subKind。
import assert from 'node:assert/strict';
import { test } from './lib/harness.mjs';
import { materialCardHtml, MATERIAL_TYPE_LABELS, mathStr } from '../src/modules/render/index.js';

await test('材料卡徽章：英语各 subKind 显示中文题型名', () => {
  for (const [subKind, label] of [
    ['reading', '阅读理解'], ['cloze', '完形填空'], ['seven', '七选五'],
    ['grammar', '语法填空'], ['dialogue', '补全对话'], ['listening', '听力材料'],
  ]) {
    const html = materialCardHtml({ subKind, title: `第 ${subKind} 材料`, body: 'A reading passage about daily life...' });
    assert.ok(html.includes('mat-badge'), `${subKind} 应有徽章`);
    assert.ok(html.includes(label), `${subKind} 徽章应是「${label}」，实际：${html.match(/mat-badge">([^<]*)</)?.[1]}`);
  }
});

await test('材料卡：英语篇章正文照常渲染、不做数学化', () => {
  const html = materialCardHtml({ subKind: 'reading', title: 'Passage A', body: 'The sun rises in the east. It costs $5.' });
  assert.ok(html.includes('The sun rises in the east'));
  assert.ok(html.includes('mat-body'));
});

await test('MATERIAL_TYPE_LABELS 含全部英语类型', () => {
  for (const k of ['reading', 'cloze', 'seven', 'grammar', 'dialogue', 'passage', 'listening']) {
    assert.ok(MATERIAL_TYPE_LABELS[k], `缺英语徽章 ${k}`);
  }
});

await test('填空横线渲染成干净下划线（修复 _(_()_) 乱码）', () => {
  const samples = ['$___$', '$_{\\ }$', '$__(they)$', 'Inside $___$ and $__(word)$ blanks.'];
  for (const s of samples) {
    const html = materialCardHtml({ subKind: 'grammar', title: 't', body: s });
    assert.ok(html.includes('class="fill-blank"'), `「${s}」应渲染为填空横线，实际：${html}`);
    assert.ok(!/_\(_/.test(html), `「${s}」不应再出现 _(_ 乱码，实际：${html}`);
  }
});

await test('填空横线带提示词时显示 fb-hint（语法填空底词）', () => {
  const html = materialCardHtml({ subKind: 'grammar', title: 't', body: '$__(they)$' });
  assert.ok(html.includes('fb-hint') && html.includes('they'), `应显示提示词 they，实际：${html}`);
});

await test('真实数学不被误判成填空（x^2 + y_2 仍按公式渲染）', () => {
  const html = materialCardHtml({ subKind: 'reading', title: 't', body: 'Solve $x^2 + y_2 = 5$.' });
  assert.ok(!html.includes('fill-blank'), `数学公式不应渲染成填空横线，实际：${html}`);
});

// 2026 山东春季高考英语真题实测：题干是裸 ______，被 autoWrapMath 误包成 $整句英文______$。
// 已入库的旧数据同样要兜住，不能要求老师重新导入一遍。
await test('整句英文被误包成 $...$ 的旧数据：还原成正文 + 干净横线', () => {
  const samples = [
    '— $Excuse me. ______$?',
    '$Inside the space station, there is fresh air ______.$',
    '$______ robots danced with human performers.$',
    '$__(they) is a pronoun.$',
    '$_{\\ }$ $_{\\ }$ $_{\\ }$',
  ];
  for (const s of samples) {
    const html = mathStr(s);
    assert.ok(html.includes('class="fill-blank"'), `「${s}」应有填空横线，实际：${html}`);
    assert.ok(!/_\(_|_\(\)/.test(html), `「${s}」不应再出现 _(_ 乱码，实际：${html}`);
    assert.ok(!html.includes('math-plain'), `「${s}」不应降级成 math-plain，实际：${html}`);
  }
});

await test('裸填空题干（新导入数据）就地画横线，句子其余部分原样保留', () => {
  const html = mathStr('— Excuse me. ______?\n— Go straight ahead and turn left.');
  assert.ok(html.includes('fill-blank'), html);
  assert.ok(html.includes('Excuse me.') && html.includes('?'), `英文正文不能丢，实际：${html}`);
  assert.ok(html.includes('<br>'), `换行要保留，实际：${html}`);
  assert.ok(!html.includes('______'), `不应残留原始下划线，实际：${html}`);
});

await test('真下标 x_{2} / log_{2}8 不被误判成填空横线', () => {
  for (const s of ['$x_{2}+y_{3}=5$', '$log_{2}8=3$', 'Solve $x^2 + y_2 = 5$.']) {
    const html = mathStr(s);
    assert.ok(!html.includes('fill-blank'), `「${s}」是真数学，不该变横线，实际：${html}`);
  }
});

await test('\\underline{\\hspace{2cm}} 这类 Word 公式横线画成干净下划线', () => {
  const html = mathStr('Name $\\underline{\\hspace{2cm}}$ Age');
  assert.ok(html.includes('fill-blank') && !html.includes('hspace'), html);
});
