// A3 卷面排版回归：选项 4/2/1 列自适应 + 每题留白可调。
// 答案页开关已存在（纯试卷/含解析、导出面板三档），这里不重复测。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { optionCols, blankStyle, standardPaperHtml, buildPrintableHtml } from '../src/modules/standard-paper/index.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

await test('短选项 4 列，中等 2 列，长选项 1 列', () => {
  assert.equal(optionCols(['集合', '函数', '方程', '不等式']), 4);
  assert.equal(optionCols(['这是一个比较长的选项内容', '另一个也不短的选项内容']), 2);
  assert.equal(optionCols(['这是一个非常非常长的选项内容读完要花好几秒而且还要继续往下写']), 1);
  assert.equal(optionCols([]), 1);
});

await test('公式按可见宽度算，不因 LaTeX 命令长就挤成单列', () => {
  assert.equal(optionCols(['$\\frac{1}{2}$', '$\\sqrt{3}$', '$x^2$', '$\\pi$']), 4);
});

await test('留白档位钳在 0~40mm，0 不产生样式', () => {
  assert.equal(blankStyle(0), '');
  assert.equal(blankStyle(16), ' style="padding-bottom:16mm"');
  assert.equal(blankStyle(999), ' style="padding-bottom:40mm"');
  assert.equal(blankStyle(-5), '');
});

await test('预览 HTML：选项带列数类，题目带留白样式', () => {
  const html = standardPaperHtml({
    title: '测试卷',
    questions: [{ type: 'choice', stem: '题干', options: ['集合', '函数', '方程', '不等式'] }],
    blankMm: 16,
  });
  assert.match(html, /class="opts cols-4"/);
  assert.match(html, /padding-bottom:16mm/);
});

await test('打印 HTML：同样跟随列数与留白，默认仍是无留白', () => {
  const html = buildPrintableHtml({
    title: '测试卷',
    questions: [{ type: 'choice', stem: '题干', options: ['短', '短', '短', '短'] }],
    blankMm: 8,
  });
  assert.match(html, /class="opts cols-4"/);
  assert.match(html, /padding-bottom:8mm/);
  const five = buildPrintableHtml({ questions: [{ stem: '题干', options: ['短', '短', '短', '短', '短'] }] });
  assert.match(five, /class="opts cols-2"/);   // 5 个选项不能硬塞 4 列
  const plain = standardPaperHtml({ questions: [{ stem: '题干' }] });
  assert.doesNotMatch(plain, /padding-bottom:/);
});

const docxSrc = await readFile(new URL('../src/modules/standard-paper/docx.js', import.meta.url), 'utf8');
const archiveSrc = await readFile(new URL('../src/screens/bank/paper-archive.js', import.meta.url), 'utf8');
await test('Word 导出同步留白，归档页有留白控件并接到预览/打印/导出', () => {
  assert.match(docxSrc, /if \(blankMm > 0\)/);
  assert.match(docxSrc, /Math\.round\(Number\(blankMm\) \* 56\)/);
  assert.match(archiveSrc, /data-pa-blank/);
  assert.match(archiveSrc, /BLANK_OPTIONS = \[0, 8, 16, 24\]/);
  assert.match(archiveSrc, /blankMm: blankMm|blankMm,/);
  assert.match(archiveSrc, /buildArchiveDocx\(\{[\s\S]{0,180}blankMm/);
});

console.log(`\n${passed} 项卷面排版测试通过`);
