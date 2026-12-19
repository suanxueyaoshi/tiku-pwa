// 试卷归档 → Word 回归：版式/公式/图/页脚/双版本，一个都不能退化。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { buildArchiveDocx } from '../src/modules/standard-paper/docx.js';

const read = (p) => readFileSync(p, 'utf8');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wFPh5JkAAAAAElFTkSuQmCC';

const qs = [
  { id: 'q1', no: '1', type: 'choice', stem: '求 $\\frac{1}{2}+\\frac{1}{3}$ 的值（  ）', options: ['A．$\\frac{1}{6}$', 'B．$\\frac{5}{6}$', 'C．1', 'D．2'], answer: 'B' },
  { id: 'q2', no: '2', type: 'fill', stem: '函数 $f(x)=x^{2}-3x$ 的单调递增区间是 ______', answer: '$x>\\frac{3}{2}$', solution: '求导后令 $f\'(x)>0$' },
  { id: 'q3', no: '3', type: 'solve', stem: '如图，求证 $PA\\parallel$ 平面 $BDE$', images: [PNG], answer: '证明略', solution: '连 $AC$ 交 $BD$ 于 $O$' },
];

const asText = (bytes) => new TextDecoder('utf-8', { fatal: false }).decode(bytes);

await test('docx 是个合法 zip：五类部件齐全', () => {
  const bytes = buildArchiveDocx({ title: '甲卷', questions: qs });
  assert.equal(bytes[0], 0x50, 'PK 头');
  assert.equal(bytes[1], 0x4b);
  const txt = asText(bytes);
  for (const part of ['[Content_Types].xml', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/header1.xml', 'word/footer1.xml']) {
    assert.ok(txt.includes(part), '包含 ' + part);
  }
});

await test('A3 横版双栏：16838×11906 + landscape + cols=2', () => {
  const txt = asText(buildArchiveDocx({ title: '甲卷', questions: qs, size: 'a3' }));
  assert.match(txt, /<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/);
  assert.match(txt, /<w:cols w:num="2" w:space="425"\/>/);
  assert.match(txt, /<w:headerReference/);
});

await test('A4 纵版单栏 / B4 横版双栏也对', () => {
  const a4 = asText(buildArchiveDocx({ title: '甲卷', questions: qs, size: 'a4' }));
  assert.match(a4, /<w:pgSz w:w="11906" w:h="16838"\/>/);
  assert.match(a4, /<w:cols w:num="1"\/>/);
  const b4 = asText(buildArchiveDocx({ title: '甲卷', questions: qs, size: 'b4' }));
  assert.match(b4, /<w:pgSz w:w="20636" w:h="14570" w:orient="landscape"\/>/);
  assert.match(b4, /<w:cols w:num="2"/);
});

await test('公式走 Word 原生公式（OMML），不是纯文本', () => {
  const txt = asText(buildArchiveDocx({ title: '甲卷', questions: qs }));
  assert.match(txt, /<m:oMath/, '有 OMML 公式');
  assert.match(txt, /<m:f>/, '分式转成了结构式');
  assert.doesNotMatch(txt, /\$\$?\\frac/, '没有把 LaTeX 原样吐进 Word');
});

await test('纯试卷版：正文没有答案；含解析版：另起一页放解析', () => {
  const plain = asText(buildArchiveDocx({ title: '甲卷', questions: qs, withAnswers: false }));
  assert.doesNotMatch(plain, /答：/, '纯试卷不印答案');
  assert.doesNotMatch(plain, /参考答案与解析/);

  const full = asText(buildArchiveDocx({ title: '甲卷', questions: qs, withAnswers: true }));
  assert.match(full, /参考答案与解析/);
  assert.match(full, /<w:br w:type="page"\/>/, '解析前强制换页');
  const at = full.indexOf('参考答案与解析');
  assert.ok(full.indexOf('单调递增区间') < at, '解析排在题目之后');
});

await test('只要答案版：不印题干', () => {
  const key = asText(buildArchiveDocx({ title: '甲卷', questions: qs, answersOnly: true }));
  assert.doesNotMatch(key, /单调递增区间是 ______/, '没有题目正文');
  assert.match(key, /参考答案与解析/);
  assert.match(key, /答：/, '只有答案');
});

await test('题图真嵌进 Word（media + rels + drawing）', () => {
  const bytes = buildArchiveDocx({ title: '甲卷', questions: qs });
  const txt = asText(bytes);
  assert.match(txt, /word\/media\/image1\.png/);
  assert.match(txt, /r:embed="rIdImg1"/);
  assert.match(txt, /<w:drawing>/);
  assert.match(txt, /<Default Extension="png" ContentType="image\/png"\/>/);
});

await test('页脚有「第 X 页 · 共 Y 页」域代码，且选项自适应不排成四行', () => {
  const txt = asText(buildArchiveDocx({ title: '甲卷', questions: qs }));
  assert.match(txt, /w:instr=" PAGE "/);
  assert.match(txt, /w:instr=" NUMPAGES "/);
  // 四个短选项（A．1/6 之类）压在同一段里：中间只隔着公式 XML，没有分段
  assert.match(txt, /A．[\s\S]{0,2000}B．[\s\S]{0,2000}C．/, '短选项并排');
});

await test('浏览器兼容：不再直接依赖 Buffer', () => {
  const src = read('src/modules/compose/docx-media.js');
  assert.match(src, /typeof atob === 'function'/, '浏览器走 atob');
  assert.match(src, /typeof Buffer !== 'undefined'/, 'Node 才用 Buffer');
  assert.doesNotMatch(src, /const bytes = Buffer\.from/, '不再裸用 Buffer.from');
});

console.log('\n试卷归档 Word 导出回归通过\n');
