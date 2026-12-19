// 第二轮 UI：题库右篮、录题三步、校对主操作。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const bank = readFileSync('src/screens/bank.js', 'utf8');
const cart = readFileSync('src/ui/question-cart.js', 'utf8');
const imp = readFileSync('src/screens/import.js', 'utf8');
const toolbar = readFileSync('src/screens/proof/toolbar.js', 'utf8');
const proof = readFileSync('src/screens/proof.js', 'utf8');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\nUI 第二轮测试\n');

test('题库：题目列表独占整宽，右下角常驻试题篮卡片已移除', () => {
  assert.match(bank, /class="bank-split"/);
  // 右下角常驻卡片及其渲染/绑定已删：试题篮统一走顶栏全局入口 + 列表头「查看选题篮」
  assert.ok(!bank.includes('data-bank-basket'), '不应再有右下角常驻试题篮 aside');
  assert.ok(!bank.includes('data-basket-compose'), '不应再有右下角「去组卷」按钮');
  assert.ok(!bank.includes('paintBasket'), '不应再有面向右下角卡片的 paintBasket');
  assert.match(bank, /data-cart-open/); // 列表头「查看选题篮」入口仍在
  assert.match(cart, /tiku:cart-change/);
});

test('录题：三方式首屏并列 + 文件后先确认学科/页数/费用（步骤条已删）', () => {
  // 首屏直操作方案（2026-11-20）：删三步条，文件/粘贴/拍照三种方式首屏可见
  assert.match(imp, /class="wb-grid"/);
  assert.match(imp, /data-paste-card/, '粘贴区要提到首屏');
  assert.match(imp, /data-camera-btn/, '拍照横条仍在首屏');
  assert.ok(imp.indexOf('data-paste-card') < imp.indexOf('data-more'), '粘贴要排在「更多」折叠区之前');
  assert.ok(!/data-import-steps/.test(imp), '步骤条应已删除');
  // 功能没丢：文件导入前仍先确认学科/页数/费用
  assert.match(imp, /import-preflight/);
  assert.match(imp, /扫描件 · 约 \$\{pages\} 页/, '扫描件自动走整页识别，预估要显示页数');
  assert.match(imp, /文字版 · 直接抽文字 · 预计 ¥0/, '文字版自动抽字，预估要写明不花钱');
  assert.match(imp, /data-pre-start/);
});

test('校对：常用工具直接放出来，无「更多工具」和一键通过', () => {
  assert.ok(!/proof-tools/.test(toolbar), '不应再有更多工具下拉');
  assert.match(toolbar, /data-bulk/);
  assert.match(toolbar, /data-batch-answer/);
  assert.match(toolbar, /data-wipe/);
  assert.match(toolbar, /data-clear/);
  assert.ok(!/data-pass-clean|data-pass-answer/.test(toolbar), '一键通过类按钮应已删除');
  assert.ok(!/一键通过/.test(proof), '校对页不应再提示一键通过');
  assert.match(proof, /确认并下一题/);
});

console.log(`\n通过 ${passed} 项\n`);
