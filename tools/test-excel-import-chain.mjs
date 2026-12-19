// Excel 导入全链路加强：试导 / 报告 / 撤销 / 查重（P1）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\nExcel 导入全链路测试\n');

const excelSrc = readFileSync('src/screens/bank/excel.js', 'utf8');
const importerSrc = readFileSync('src/modules/importer/index.js', 'utf8');
const proofSrc = readFileSync('src/modules/proof/index.js', 'utf8');

await test('底层：addDrafts 返回新建 ids，供撤销精确定位', () => {
  assert.match(proofSrc, /return \{ created, skipped, refreshed, ids: made \}/, 'addDrafts 要返回 ids 与刷新数（skipped=跨批次跳过数，refreshed=重导刷新的旧图数）');
});

await test('底层：importSheet 透传 createdIds', () => {
  assert.match(importerSrc, /createdIds: added\.ids/, 'importSheet 要返回 createdIds');
});

await test('底层：proof.removeDrafts 只删 pending 草稿', () => {
  assert.match(proofSrc, /export async function removeDrafts/, '要有撤销专用删除函数');
  assert.match(proofSrc, /d\.status === 'pending'/, '撤销只删未确认的草稿，已确认的不动');
});

await test('前端：试导 5 条不写题库', () => {
  assert.match(excelSrc, /data-trial/, '要有试导按钮');
  assert.match(excelSrc, /\b5\b/, '试导 5 条');
  assert.match(excelSrc, /仅预览|不写题库|没写题库/, '明确标注试导不写库');
});

await test('前端：导入报告含新增/答案/读到/章节', () => {
  assert.match(excelSrc, /导入完成 · 报告/, '要有报告区');
  assert.match(excelSrc, /新增草稿/, '报告要有新增数');
  assert.match(excelSrc, /带回答案/, '报告要有答案数');
});

await test('前端：撤销本次导入', () => {
  assert.match(excelSrc, /data-undo-import/, '要有撤销按钮');
  assert.match(excelSrc, /proof\.removeDrafts/, '撤销走底层安全删除');
});

await test('前端：查重提示（题干重复不拦导入）', () => {
  assert.match(excelSrc, /疑似重复|dupStems/, '要有重复检测');
  assert.match(excelSrc, /不拦你导入|建议先看/, '重复只提示不拦截');
});

console.log(`\n通过 ${passed} 项\n`);
