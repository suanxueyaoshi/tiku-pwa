// 日常体验：导入拖拽、题库筛选清空/记住状态、黑板重命名
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n日常体验\n');

const importSrc = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/batch.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/answer-fix.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/import/answers-ui.js', import.meta.url), 'utf8');
const bankSrc = readFileSync(new URL('../src/screens/bank.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/bank/toolbar.js', import.meta.url), 'utf8');
const filterSrc = readFileSync(new URL('../src/screens/bank/filters.js', import.meta.url), 'utf8');
const boardSrc = readFileSync(new URL('../src/screens/board.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/background.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/lecture-panel.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/switcher.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/ui/app.css', import.meta.url), 'utf8');

test('导入：文件可以拖到页面任意位置', () => {
  assert.match(importSrc, /data-drop-overlay/);
  assert.match(importSrc, /window\.DataTransfer/);
  assert.match(css, /\.drop-overlay/);
});

test('导入：粘贴后 Ctrl+Enter 直接切题', () => {
  assert.match(importSrc, /Ctrl|ctrlKey/);
  assert.match(importSrc, /data-split/);
});

test('题库：行距可调 + 手机底部快捷', () => {
  assert.match(bankSrc, /data-density/);
  assert.match(css, /density-compact/);
  assert.match(bankSrc, /data-view/);
  assert.match(css, /bank-cards/);
  assert.match(css, /mobile-quick/);
  assert.match(readFileSync('src/modules/shell/index.js', 'utf8'), /data-mobile-quick/);
});

test('导入/校对自动补年级、来源、章节', () => {
  const importer = readFileSync('src/modules/importer/index.js', 'utf8');
  const proofMod = readFileSync('src/modules/proof/index.js', 'utf8');
  assert.match(importer, /inferAll/);
  assert.match(proofMod, /inferAll/);
  assert.match(proofMod, /merged\.grade/);
  assert.match(proofMod, /merged\.chapterPath/);
});

test('校对入库前重复题要确认，取消则跳过', () => {
  const proofSrc = readFileSync('src/screens/proof.js', 'utf8') + readFileSync('src/screens/proof/toolbar.js', 'utf8') + readFileSync('src/screens/proof/batch-result.js', 'utf8') + readFileSync('src/screens/proof/dialogs.js', 'utf8') + readFileSync('src/screens/proof/fragments.js', 'utf8');
  assert.match(proofSrc, /E_DUPLICATE_CONFIRM/);
  assert.match(proofSrc, /重复题，跳过/);
});

test('我的题目查重 + 选题篮可滚动', () => {
  const pub = readFileSync('src/screens/bank/public-dedup.js', 'utf8');
  assert.match(pub, /openMyDedup/);
  assert.match(bankSrc, /data-my-dedup/);
  const cart = readFileSync('src/ui/question-cart.js', 'utf8');
  assert.match(cart, /qcart-body/);
  assert.match(readFileSync('src/ui/app.css', 'utf8'), /\.qcart-body\s*\{[^}]*overflow:auto/);
});

test('导入/校对会去掉同一道题的重复草稿', () => {
  assert.match(readFileSync('src/modules/importer/index.js', 'utf8'), /dedupeDrafts/);
  assert.match(readFileSync('src/modules/proof/index.js', 'utf8'), /dedupePending/);
});

test('单独的参考答案 Word 不生成题目，需选试卷后才回填', () => {
  const src = readFileSync('src/modules/importer/index.js', 'utf8');
  const ui = readFileSync('src/screens/import.js', 'utf8');
  assert.match(src, /answer-key/);
  assert.match(src, /answerKey: answers/);
  assert.match(ui, /data-answer-key-scope/);
  assert.match(ui, /proof\.applyAnswerKey\(r\.answerKey/);
});

test('校对页：区分已保存原件但无页图，与缺少原件', () => {
  const proofSrc = readFileSync('src/screens/proof.js', 'utf8');
  const mappingSrc = readFileSync('src/modules/proof/source-mapping.js', 'utf8');
  assert.match(proofSrc, /sourceRef\?\.sourceDocId \|\| d\?\.sourceDocId/);
  assert.match(mappingSrc, /原件已存 · 待定位/);
  assert.match(mappingSrc, /老师已确认位置/);
  assert.match(proofSrc, /data-source-mapping-badge/);
});

test('校对页：批次摘要与下一处异常入口存在', () => {
  const proofSrc = readFileSync('src/screens/proof.js', 'utf8');
  const toolbar = readFileSync('src/screens/proof/toolbar.js', 'utf8');
  assert.match(proofSrc, /data-batch-progress/);
  assert.match(toolbar, /data-next-issue/);
  assert.match(proofSrc, /state\.issues\.get\(ordered\[i\]\.id\)/);
});

test('题库：清空筛选按钮可用', () => {
  assert.match(bankSrc, /data-clear-filters/);
  assert.match(filterSrc, /updateFilterCount/);
});

test('题库：「含已停用」真的会触发筛选', () => {
  assert.match(filterSrc, /data-f-retired/);
  assert.match(filterSrc, /includeRetired/);
});

test('题库：回来时筛选控件显示上次条件', () => {
  assert.match(filterSrc, /state\.q\[inp\.dataset\.f\]/);
});

test('黑板：重命名 + 点名字切换', () => {
  assert.match(boardSrc, /data-rename/);
  assert.match(boardSrc, /board\.rename/);
  assert.match(boardSrc, /data-open/);
  assert.ok(!boardSrc.includes('选哪一块黑板'), '不要再让用户输入序号');
});

console.log(`\n通过 ${passed} 项\n`);
