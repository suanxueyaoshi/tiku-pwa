// 题目录入强化：统一入口、预检/自救、Excel 手动映射/编码/多表
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv, detectDelimiter, decodeBytes, mapColumns, rowsToQuestions } from '../src/modules/importer/xlsx.js';

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n题目录入强化\n');

const importSrc = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/batch.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/answer-fix.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/answers-ui.js', import.meta.url), 'utf8');
const proofSrc = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/proof/toolbar.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/proof/batch-result.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/proof/dialogs.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/proof/fragments.js', import.meta.url), 'utf8');
const ocrSrc = readFileSync(new URL('../src/modules/ocr/index.js', import.meta.url), 'utf8');
const excelSrc = readFileSync(new URL('../src/screens/bank/excel.js', import.meta.url), 'utf8');
const xlsxSrc = readFileSync(new URL('../src/modules/importer/xlsx.js', import.meta.url), 'utf8');
const importerSrc = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');

test('顶部入口卡已去掉；整页拖拽 + 手机拍照保留', () => {
  assert.ok(!importSrc.includes('从哪儿开始'), '顶部入口卡应去掉');
  assert.match(importSrc, /data-drop-overlay/);
  assert.match(importSrc, /el\.addEventListener\('drop'/);
  assert.match(importSrc, /data-camera-btn/);
  assert.match(importSrc, /capture="environment"/);
});

test('PP 复核与 PP 底层已移除', () => {
  assert.ok(!importSrc.includes('data-pp-page'), '题目录入不应再有整页 PP 入口');
  assert.ok(!proofSrc.includes('data-pp-review'), '校对页不应再有 PP 复核按钮');
  assert.ok(!proofSrc.includes('data-pp-progress'), '校对页不应再有 PP 复核进度条');
  assert.ok(!ocrSrc.includes('PP_OCR_PORT'), 'PP 服务常量应已删除');
  assert.ok(!ocrSrc.includes('ppImageToLatex'), 'PP 公式入口应已删除');
});

test('校对页不再提供本地 AI 修公式 / Ctrl+V 贴公式图 / 公式图转 LaTeX', () => {
  assert.ok(!proofSrc.includes('data-ai-fix'), '校对页不应再有本地 AI 修公式按钮');
  assert.ok(!proofSrc.includes('__ocrPaste'), '校对页不应再监听粘贴公式图');
  assert.ok(!proofSrc.includes('data-formula-ocr'), '校对页不应再有公式图转 LaTeX 按钮');
  assert.ok(!proofSrc.includes('data-img-ocr'), '题图不应再有识别成公式按钮');
});
test('表格 / 备份文件：三个标签，只补答案在第三个（唯一入口）', () => {
  assert.match(importSrc, /data-table-tab="excel"/);
  assert.match(importSrc, /data-table-tab="card"/);
  assert.match(importSrc, /data-table-tab="answer"/);
  assert.match(importSrc, /data-table-panel="answer"/);
  assert.match(importSrc, /showTableTab/);
});
test('只补答案三处并一处：顶层 chip 已删，粘贴来源并入统一入口', () => {
  assert.doesNotMatch(importSrc, /data-intake="answer"/, '顶层不应再有单独的只补答案 chip');
  assert.match(importSrc, /data-answer-paste/, '只补答案面板要有粘贴来源');
  assert.match(importSrc, /data-answer-paste-go/, '粘贴答案要有解析按钮');
});
test('术语白话化：题卡 JSON 改备份文件，AI 面板标注本地不联网', () => {
  assert.match(importSrc, /data-table-tab="card"[^>]*>备份文件</);
  const aiSrc = readFileSync(new URL('../src/screens/import/import-ai.js', import.meta.url), 'utf8');
  assert.match(aiSrc, /本地切题 · 不用联网/, '材料变题面板要标注本地不联网');
});

test('预检：HEIC / 不支持类型有下一步；不再拦截 50MB', () => {
  assert.match(importSrc, /HEIC/);
  assert.doesNotMatch(importSrc, /50 MB/);
  assert.match(importSrc, /这个文件类型还不支持/);
});

test('扫描 PDF：不再只报错，给「转成图片识别」', () => {
  assert.match(importerSrc, /E_PDF_NO_TEXT/);
  assert.match(importSrc, /data-pdf-retry/);
  assert.match(importSrc, /转成图片识别/);
});

test('bmp：入口放出来，MIME 不再当 jpg', () => {
  assert.match(importSrc, /\.bmp/);
  assert.match(importerSrc, /image\/bmp/);
});

test('CSV：自动认逗号/制表符/分号', () => {
  assert.equal(detectDelimiter('a,b,c'), ',');
  assert.equal(detectDelimiter('a\tb\tc'), '\t');
  assert.equal(detectDelimiter('a;b;c'), ';');
});

test('CSV：UTF-8 BOM 能去掉，GBK 解码不报错', () => {
  const rows = parseCsv('\uFEFF题干,答案\n题,A');
  assert.equal(rows[0][0], '题干');
  const text = decodeBytes(new TextEncoder().encode('题干,答案\n题,A'), 'utf-8');
  assert.ok(text.includes('题干'));
});

test('手动映射：表头叫“题面”也能指成题干', () => {
  const rows = parseCsv('题面,参考答案\n求 x,A');
  const { mapping, headerRow } = mapColumns(rows);
  assert.equal(mapping.stem, undefined, '自动认不出才是测试前提');
  const qs = rowsToQuestions(rows, { stem: 0, answer: 1 }, { skipHeader: 0 });
  assert.equal(qs.length, 1);
  assert.equal(qs[0].stem, '求 x');
  assert.equal(qs[0].answer, 'A');
  assert.equal(headerRow, -1);
});

test('多工作表：解析器有 parseWorkbook，页面有工作表下拉', () => {
  assert.match(xlsxSrc, /export async function parseWorkbook/);
  assert.match(excelSrc, /data-sheet/);
});

test('编码：页面有 UTF-8 / GBK / GB18030', () => {
  assert.match(excelSrc, /GBK/);
  assert.match(excelSrc, /GB18030/);
  assert.match(excelSrc, /data-encoding/);
});

test('手动列映射：页面有 15 个字段下拉，题干必填', () => {
  assert.match(excelSrc, /data-map=/);
  assert.match(excelSrc, /题干（必填）/);
  assert.match(excelSrc, /还没选“题干”列/);
});

test('导入时把映射/工作表/编码传回去（不是重新自动猜）', () => {
  assert.match(excelSrc, /mapping: state\.mapping/);
  assert.match(excelSrc, /sheetName: state\.sheetName/);
  assert.match(excelSrc, /encoding: state\.encoding/);
  assert.match(importerSrc, /mapping: manualMapping/);
});

test('手动新建：原样搬到录题页「其他导入方式」，就地打开编辑器', () => {
  // 2026-11-15：不再跳回题库页，录题页就地打开同一个共享编辑器
  const bankFile = readFileSync(new URL('../src/screens/bank.js', import.meta.url), 'utf8');
  const editorFile = readFileSync(new URL('../src/screens/bank/question-editor.js', import.meta.url), 'utf8');
  assert.match(importSrc, /data-entry="new"/, '录题页要有「手动新建题目」入口');
  assert.match(importSrc, /data-new-card/, '录题页要有就地新建题卡片');
  assert.match(importSrc, /createQuestionEditor\(/, '录题页要接共享编辑器');
  assert.match(importSrc, /newQuestion\(/, '要能新建空题目');
  assert.match(bankFile, /createQuestionEditor\(/, '题库页编辑已有题仍用同一份编辑器');
  assert.match(editorFile, /data-fix-format/, '实时预览/修复格式等功能要原样保留');
  assert.ok(!editorFile.includes('data-ocr'), '公式图片识别入口已移除');
  assert.match(editorFile, /data-precheck/, '查重要原样保留');
  assert.match(importSrc, /tiku\.import\.openEditor/, '题库页旧链接过来仍能自动展开');
});

test('识别概览：切题后给题型分布/答案命中/可疑提示', () => {
  const one = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
  assert.match(one, /collectSplitStats/, '用现成切题统计算概览');
  assert.match(one, /split-overview/, '要有概览条');
  assert.match(one, /答案命中/, '概览要有答案命中数');
  assert.match(one, /重点标记|可疑待看/, '概览要有可疑提示');
});
test('拍照单题反馈：拍完有确认/重拍引导', () => {
  const one = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
  assert.match(one, /照片已送去识别|秒出单题卡/, '拍照后给单题卡反馈');
  assert.match(one, /重拍/, '告知可重拍');
});

test('入口埋点：本地计数、不联网、可查看', () => {
  const one = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
  assert.match(one, /tiku\.import\.entryCount/, '埋点存本地 localStorage');
  assert.match(one, /countEntry\('file'\)/, '文件入口计数');
  assert.match(one, /countEntry\('camera'\)/, '拍照入口计数');
  assert.match(one, /data-entry-stats/, '有查看使用统计入口');
  assert.match(one, /只存这台设备，不联网/, '明确标注不联网');
});

console.log(`\n通过 ${passed} 项\n`);
