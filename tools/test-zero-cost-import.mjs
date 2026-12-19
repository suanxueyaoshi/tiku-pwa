// 三条零成本录入通道：Excel/CSV、Word 模板、粘贴增强
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv, mapColumns, rowsToQuestions } from '../src/modules/importer/xlsx.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n零成本录入通道测试\n');

const bankSrc = readFileSync('src/screens/bank.js', 'utf8');
const importSrc = readFileSync('src/screens/import.js', 'utf8') + readFileSync('src/screens/import/batch.js', 'utf8') + readFileSync('src/screens/import/answer-fix.js', 'utf8') + readFileSync('src/screens/import/answers-ui.js', 'utf8');

await test('① CSV 解析：引号、逗号、换行都对', () => {
  const rows = parseCsv('题干,答案\n"含,逗号的题干",A\n"含""引号""的",B');
  assert.equal(rows.length, 3);
  assert.equal(rows[1][0], '含,逗号的题干');
  assert.equal(rows[2][0], '含"引号"的');
});

await test('① 列名识别：中文表头能认出来', () => {
  const rows = parseCsv('题号,题干,A,B,C,D,答案,知识点,难度\n1,X,1,2,3,4,A,集合,易');
  const { mapping, headerRow } = mapColumns(rows);
  assert.equal(headerRow, 0);
  assert.equal(mapping.stem, 1);
  assert.equal(mapping.answer, 6);
  assert.equal(mapping.concept, 7);
});

await test('① 行 → 题目：选项带字母、难度映射、题型推断', () => {
  const rows = parseCsv('题号,题干,A,B,C,D,答案,难度\n1,求 x,1,2,3,4,B,难\n2,填空：x=___,,,,,,易');
  const { mapping, headerRow } = mapColumns(rows);
  const qs = rowsToQuestions(rows, mapping, { skipHeader: headerRow });
  assert.equal(qs.length, 2);
  assert.equal(qs[0].type, 'choice');
  assert.deepEqual(qs[0].options, ['A. 1', 'B. 2', 'C. 3', 'D. 4']);
  assert.equal(qs[0].difficulty, 'hard');
  assert.equal(qs[1].type, 'fill');
});

await test('① 「从 Excel 导入」入口（归到录题页，题库页不再重复放）', () => {
  // 2026-11-15：题库页「导入 ▾」是重复入口，整组删掉；录题页「其他导入方式」里仍有 Excel
  assert.ok(importSrc.includes('openExcelImport'), '录题页要能打开 Excel 导入');
  assert.ok(importSrc.includes('data-intake="excel"') || importSrc.includes('表格 / 题卡'), '录题页要有 Excel / 表格入口');
});

await test('② Word 模板能生成，而且能被我们自己的解析器读回来', async () => {
  const { buildTemplateDocx } = await import('../src/modules/importer/template.js');
  const bytes = await buildTemplateDocx();
  assert.ok(bytes.length > 3000, `模板太小：${bytes.length}`);
  const parser = await import('../src/modules/parser/index.js');
  const r = await parser.parseDocx(bytes);
  assert.ok(r.text.includes('提库'), '模板里应该有标题');
  assert.ok(r.text.includes('答案'), '应该有答案示例');
});

await test('② 导入页有「下载 Word 模板」', () => {
  assert.ok(importSrc.includes('data-dl-template'));
  assert.ok(importSrc.includes('buildTemplateDocx'));
});

await test('③ 粘贴后显示"切出几题"', () => {
  assert.ok(importSrc.includes('data-paste-info'));
  assert.ok(importSrc.includes('showPasteInfo'));
});

await test('③ 统计用的是真正的切题器（不是另写一套）', () => {
  assert.ok(importSrc.includes('importer.splitPaper('));
});

console.log(`\n通过 ${passed} 项\n`);
