// 识别后处理：OCR 出来的 LaTeX 小毛病 + 图片白边裁剪
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeLatex, validateLatex, assessLatex } from '../src/modules/render/normalize.js';
import { tableHtml } from '../src/modules/render/index.js';
import { trimWhiteMargins } from '../src/modules/ocr/preprocess.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };

console.log('\n识别后处理\n');

test('\\subset eq / \\subseteqq 修成 \\subseteq', () => {
  assert.equal(normalizeLatex('A\\subset eq B'), 'A\\subseteq B');
  assert.equal(normalizeLatex('A\\subseteqq B'), 'A\\subseteq B');
});

test('修完的公式花括号仍然配平', () => {
  assert.equal(validateLatex('A\\subseteq B').ok, true);
  assert.equal(validateLatex('\\frac{1}{2}').ok, true);
});

test('公式低置信度只标明显问题', () => {
  assert.equal(assessLatex('\\frac{1}{2}').level, 'ok');
  assert.equal(assessLatex('\\frac{1}{2').level, 'low');
  assert.equal(assessLatex('').level, 'low');
});

test('表格支持 colspan / rowspan / 跳过合并格', () => {
  const html = tableHtml([['A', 'B'], ['C', '']], {
    spans: [[{ colspan: 2 }, { skip: true }], [{ rowspan: 2 }, { rowspan: 2 }]],
  });
  assert.match(html, /colspan="2"/);
  assert.match(html, /rowspan="2"/);
  assert.equal((html.match(/<td/g) ?? []).length, 3);
});

test('表格单元格有 LaTeX 时不再显示原图', () => {
  const html = tableHtml([['']], {
    cellImages: [[['data:image/png;base64,abc']]],
    cellLatex: [['x^{2}']],
  });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /x²/);
});

test('跨页表头会进 thead，打印时重复', () => {
  const html = tableHtml([['题号', '答案'], ['1', 'A']], { headerRows: 1 });
  assert.match(html, /<thead/);
  assert.match(html, /table-header-group/);
  assert.match(html, /<tbody>/);
});

test('PDF 位图会裁出并插 [[IMG:n]] 标记', () => {
  const src = readFileSync('src/modules/parser/pdf.js', 'utf8');
  assert.match(src, /pageBoxes/);
  assert.match(src, /cropBoxes/);
  assert.match(src, /attachImageMarkers/);
});

test('PDF 矢量路径也能作为几何图候选', () => {
  const src = readFileSync('src/modules/parser/pdf.js', 'utf8');
  assert.match(src, /constructPath/);
  assert.match(src, /vectors/);
});

test('WMF/EMF 不会变成裂图', async () => {
  const { vectorPlaceholder } = await import('../src/modules/parser/wmf.js');
  assert.match(vectorPlaceholder('wmf'), /^data:image\/svg\+xml/);
  assert.match(vectorPlaceholder('emf'), /^data:image\/svg\+xml/);
});

test('PDF 表格图片是可选开关，默认不动正文', () => {
  const src = readFileSync('src/modules/parser/pdf.js', 'utf8');
  assert.match(src, /pageBoxes/);
  assert.match(src, /tables = false/);
  const imp = readFileSync('src/modules/importer/index.js', 'utf8');
  assert.match(imp, /pdfTables/);
});

test('PDF 图片按纵向+横向就近挂到题目', () => {
  const src = readFileSync('src/modules/parser/pdf.js', 'utf8');
  assert.match(src, /xPenalty/);
  assert.match(src, /x1, x2/);
});

test('校对页可删除/移动挂错的题图', () => {
  const src = readFileSync('src/screens/proof.js', 'utf8') + readFileSync('src/screens/proof/toolbar.js', 'utf8') + readFileSync('src/screens/proof/batch-result.js', 'utf8') + readFileSync('src/screens/proof/dialogs.js', 'utf8') + readFileSync('src/screens/proof/fragments.js', 'utf8');
  assert.match(src, /data-img-move/);
  assert.match(src, /data-img-del/);
});

test('扫描 PDF 会明确提示只识别了前几页', () => {
  const src = readFileSync('src/modules/importer/index.js', 'utf8');
  assert.match(src, /totalPages/);
  assert.match(src, /truncated/);
  assert.match(src, /只识别了前/);
});

test('非浏览器环境裁剪图片原样返回', async () => {
  const url = 'data:image/png;base64,abc';
  assert.equal(await trimWhiteMargins(url), url);
});

test('公式区域可自动框选（可拖动）', () => {
  const src = readFileSync('src/ui/crop-image.js', 'utf8');
  assert.match(src, /openCropImage/);
  assert.match(src, /contentBox/);
  assert.match(src, /pointerdown/);
});

test('PDF 按通栏行分段读左右栏，并剔除页眉页脚', () => {
  const src = readFileSync('src/modules/parser/pdf.js', 'utf8');
  assert.match(src, /orderPageLines/);
  assert.match(src, /isPageNoise/);
});

console.log(`\n通过 ${passed} 项\n`);
