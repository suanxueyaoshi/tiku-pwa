// P1-4 组卷导出双模式：原图卷（只印原页）/ 可编辑卷（文字为主）
import assert from 'node:assert/strict';
import { effectivePaper, exportFileName } from '../src/modules/compose/export-options.js';
import { buildDocx } from '../src/modules/compose/docx.js';

console.log('\n导出双模式\n');
let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const crop = 'data:image/png;base64,iVBORw0KGgo=';

test('effectivePaper：可编辑卷是默认，文字/图都开', () => {
  const p = effectivePaper({ title: '卷', items: [] }, {});
  assert.equal(p.renderMode, 'editable');
  assert.equal(p.renderText, true);
  assert.equal(p.renderImage, true);
});

test('effectivePaper：原图卷关文字、留图', () => {
  const p = effectivePaper({ title: '卷', items: [] }, { render: 'original' });
  assert.equal(p.renderMode, 'original');
  assert.equal(p.renderText, false);
  assert.equal(p.renderImage, true);
  assert.equal(p.withAnswers, false, '不写库，只改内存副本');
});

test('文件名区分两种模式', () => {
  const a = exportFileName({ title: '春考数学' }, { render: 'editable', format: 'docx' });
  const b = exportFileName({ title: '春考数学' }, { render: 'original', format: 'docx' });
  assert.ok(a.includes('春考数学'));
  assert.ok(b.includes('原图卷'), '原图卷文件名要带标记');
  assert.notEqual(a, b);
});

test('docx 原图卷：带原页裁图的题只印图，不印重排文字', () => {
  const paper = effectivePaper({
    title: '卷', items: [{ questionId: 'q1', score: 5 }],
    layout: { paper: 'A4', orientation: 'portrait', columns: 1, answerSpace: 0 },
  }, { render: 'original' });
  const q = {
    id: 'q1', type: 'fill', stem: '这道题干应该不出现在原图卷里',
    answer: '42', parts: [{ answer: '42' }], sourceCrop: crop, images: [], options: [],
  };
  const bytes = buildDocx(paper, { q1: q }, {});
  const xml = new TextDecoder().decode(bytes);
  // 找 document.xml 那段：base64 图在 media 里，正文 XML 里只有关系引用，不出现题干文字
  const docPart = xml.slice(xml.indexOf('<w:document'), xml.indexOf('</w:document>') + 14);
  assert.ok(!docPart.includes('这道题干应该不出现在原图卷里'), '原图卷不该印重排题干');
  assert.ok(!docPart.includes('【答】42'), '原图卷不该印重排解析');
});

test('docx 可编辑卷：照旧印文字题干（没原图也不空）', () => {
  const paper = effectivePaper({
    title: '卷', items: [{ questionId: 'q1', score: 5 }],
    layout: { paper: 'A4', orientation: 'portrait', columns: 1, answerSpace: 0 },
  }, { render: 'editable' });
  const q = { id: 'q1', type: 'fill', stem: '可编辑卷要印这段题干', answer: '42', parts: [{ answer: '42' }], images: [], options: [] };
  const xml = new TextDecoder().decode(buildDocx(paper, { q1: q }, {}));
  assert.ok(xml.includes('可编辑卷要印这段题干'), '可编辑卷该印题干');
});

test('docx 原图卷：没原页凭证的题照旧印文字，不印空白', () => {
  const paper = effectivePaper({
    title: '卷', items: [{ questionId: 'q1', score: 5 }],
    layout: { paper: 'A4', orientation: 'portrait', columns: 1, answerSpace: 0 },
  }, { render: 'original' });
  const q = { id: 'q1', type: 'fill', stem: 'Word题没有原页图也要印文字', answer: '', parts: [], images: [], options: [] };
  const xml = new TextDecoder().decode(buildDocx(paper, { q1: q }, {}));
  assert.ok(xml.includes('Word题没有原页图也要印文字'), '无原图凭证时退回文字，不能空白');
});

console.log(`\n通过 ${passed} 项\n`);
