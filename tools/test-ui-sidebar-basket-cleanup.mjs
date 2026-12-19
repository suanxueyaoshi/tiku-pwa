// 2026-11-19 界面两处调整：
// ① 自动隐藏侧栏竖向铺满画面（top 从 var(--top-h) 改 0）
// ② 题库页右下角常驻试题篮卡片移除、题目列表独占整宽
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/ui/app.css', 'utf8');
const bank = readFileSync('src/screens/bank.js', 'utf8');
const qcart = readFileSync('src/ui/question-cart.js', 'utf8');

let passed = 0;
const t = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n界面调整测试（侧栏铺满 + 右下试题篮移除）\n');

await t('自动隐藏侧栏：.side 从视口最顶端铺到底，不再被顶栏切掉一条', () => {
  const block = css.match(/\.app\[data-auto-side="on"\] \.side \{[^}]*\}/);
  assert.ok(block, '应存在自动隐藏模式的 .side 规则');
  assert.match(block[0], /\btop:\s*0\b/, 'top 应为 0（铺满整屏高度）');
  assert.match(block[0], /\bbottom:\s*0\b/);
  assert.ok(!/top:\s*var\(--top-h\)/.test(block[0]), '不应再从顶栏下方才开始');
});

await t('自动隐藏侧栏：左边缘感应区同步铺满全高', () => {
  const block = css.match(/\.app\[data-auto-side="on"\] \.side-edge \{[^}]*\}/);
  assert.ok(block, '应存在 .side-edge 规则');
  assert.match(block[0], /\btop:\s*0\b/);
  assert.match(block[0], /\bbottom:\s*0\b/);
  assert.ok(!/top:\s*var\(--top-h\)/.test(block[0]));
});

await t('题库：右下角常驻试题篮 aside 已删除', () => {
  assert.ok(!bank.includes('class="bank-basket"'), '不应再有 .bank-basket 卡片');
  assert.ok(!bank.includes('data-bank-basket'));
  assert.ok(!bank.includes('data-basket-open'));
  assert.ok(!bank.includes('data-basket-compose'));
});

await t('题库：paintBasket 及其无用 import 一并清掉', () => {
  assert.ok(!bank.includes('paintBasket'));
  assert.ok(!bank.includes('setComposePendingAll'));
  assert.ok(!bank.includes('TYPES as VTYPES'), 'VTYPES 只服务已删的 paintBasket');
  assert.ok(!qcart.includes('setComposePendingAll'), 'question-cart 里的死函数也应删除');
});

await t('题库：题目列表独占整宽（bank-split 改单列）', () => {
  const rule = css.match(/\.bank-split \{[^}]*\}/);
  assert.ok(rule, '应存在 .bank-split 规则');
  assert.match(rule[0], /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.ok(!/248px/.test(rule[0]), '不应再给右侧篮留 248px 列');
  assert.ok(!/\.bank-basket[\s.{]/.test(css), 'CSS 里不应残留 .bank-basket 样式块');
});

await t('试题篮功能不丢：顶栏全局入口 + 列表头「查看选题篮」仍在', () => {
  assert.match(bank, /data-cart-count/);   // 列表头「试题篮 N」
  assert.match(bank, /data-cart-open/);    // 列表头「查看选题篮」
  assert.match(bank, /openQuestionCart/);  // 打开全局面板
  assert.match(qcart, /data-qcart-compose/); // 面板内「去组卷中心」自动带入
});

console.log(`\n通过 ${passed} 项\n`);
