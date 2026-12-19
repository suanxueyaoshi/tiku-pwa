// Word 导出：表格要真表格、图片要真图片
import assert from 'node:assert/strict';
import { buildDocx } from '../src/modules/compose/docx.js';
import { tableXml, imageSize } from '../src/modules/compose/docx-media.js';
import { readZip } from '../src/modules/migrate/zip-read.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\nWord 表格/图片测试\n');

// 1×1 透明 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const paper = { title: '测试卷', items: [{ questionId: 'q1', order: 1, score: 5, group: '一、客观题' }] };
const questions = {
  q1: {
    id: 'q1', type: 'choice', stem: '已知分布列$P(X=1)=a$',
    options: ['A．0.2', 'B．0.3'],
    parts: [{ answer: 'B' }],
    tables: [{ rows: [['X', '0', '1'], ['P', '0.2', 'a']] }],
    images: [PNG],
  },
};

const bytes = buildDocx(paper, questions);
const zip = readZip(bytes);

await test('包里有 media 和 rels', () => {
  assert.ok(zip.has('word/media/image1.png'), '缺图片文件');
  assert.ok(zip.has('word/_rels/document.xml.rels'), '缺关系文件');
});

await test('document.xml 里有真表格 <w:tbl> 和 <w:tblGrid>', async () => {
  const xml = await zip.text('word/document.xml');
  assert.ok(xml.includes('<w:tbl>'));
  assert.ok(xml.includes('<w:tblGrid>'), 'Word 要求表格必须有 tblGrid，否则打不开');
  assert.ok(xml.includes('<w:tr>'));
});

await test('document.xml 里有真图片 <w:drawing>', async () => {
  const xml = await zip.text('word/document.xml');
  assert.ok(xml.includes('<w:drawing>'));
  assert.ok(xml.includes('r:embed="rIdImg1"'));
});

await test('Content_Types 声明了 png', async () => {
  const xml = await zip.text('[Content_Types].xml');
  assert.ok(xml.includes('Extension="png"'));
});

await test('rels 里有 image 关系', async () => {
  const xml = await zip.text('word/_rels/document.xml.rels');
  assert.ok(xml.includes('rIdImg1'));
  assert.ok(xml.includes('media/image1.png'));
});

await test('表格单元格文字进了 XML', async () => {
  const xml = await zip.text('word/document.xml');
  assert.ok(xml.includes('>X<') || xml.includes('>X</w:t>'));
  assert.ok(xml.includes('0.2'));
});

await test('图片尺寸能读出来（PNG 头）', () => {
  const size = imageSize(Buffer.from(PNG.split(',')[1], 'base64'));
  assert.equal(size.w, 1);
  assert.equal(size.h, 1);
});

await test('word/document.xml 是合法 XML（标签闭合）', async () => {
  const xml = await zip.text('word/document.xml');
  // 简单平衡检查：w:p / w:tbl / w:tr / w:tc
  for (const tag of ['w:p', 'w:tbl', 'w:tr', 'w:tc', 'w:drawing']) {
    const open = (xml.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length;
    const close = (xml.match(new RegExp(`</${tag}>`, 'g')) ?? []).length;
    assert.equal(open, close, `${tag} 开合不匹配：${open} vs ${close}`);
  }
});
console.log(`\n通过 ${passed} 项\n`);
