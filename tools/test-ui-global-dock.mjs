// 全局悬浮入口回归：选题篮搬到顶栏「待校对」后，AI 助理接管右下角并常驻最上层。
// 这些是 DOM/布局约束，用静态断言守住挂载点与层级，避免后续改版悄悄把入口弄丢。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';

const SRC = (p) => readFileSync(join(process.cwd(), 'src', ...p.split('/')), 'utf8');
const shell = SRC('modules/shell/index.js');
const cart = SRC('ui/question-cart.js');
const ai = SRC('ui/ai-assistant.js');
const assistant = SRC('screens/assistant.js');
const css = SRC('ui/app.css');
const main = SRC('main.js');
const bank = SRC('screens/bank.js');

await test('顶栏顺序：录题 → 待校对 → 选题篮，选题篮紧跟待校对', () => {
  const iImport = shell.indexOf('data-btn="quick-import"');
  const iProof = shell.indexOf('data-btn="quick-proof"');
  const iSlot = shell.indexOf('data-qcart-slot');
  assert.ok(iImport >= 0 && iProof > iImport && iSlot > iProof, '三个入口都得在 topbar 且顺序正确');
  assert.match(shell, /class="quick-count" data-quick-count/);
  assert.match(shell, /slot\.hidden = !show/);
});

await test('待校对数量常显（0 也显示），选题篮数量来自题库', () => {
  assert.match(shell, /count\.textContent = String\(n\)/);
  assert.match(shell, /count\.hidden = false/);
  assert.doesNotMatch(shell, /count\.hidden = !st\.pending/, '不再把 0 藏起来');
  assert.match(cart, /data-qcart-count/);
  assert.match(cart, /data-qcart-total/);
  assert.match(cart, /bank\.cartQuestions\(/); // 2026-11-19：带 includeInvalid 参数显示失效题，断言放宽到调用即可
});

await test('选题篮是全局单例：入口进顶栏插槽，面板挂 body，题库页复用同一实例', () => {
  assert.match(cart, /anchor \?\? document\.body/);
  assert.match(cart, /document\.body\.appendChild\(panel\)/);
  assert.match(cart, /if \(instance\)/);
  for (const fn of ['openQuestionCart', 'closeQuestionCart', 'refreshQuestionCart', 'getQuestionCart']) {
    assert.match(cart, new RegExp(`export function ${fn}\\b`));
  }
  assert.match(bank, /openQuestionCart\(\)/);
  assert.match(bank, /refreshQuestionCart\(\)/);
  assert.doesNotMatch(bank, /mountQuestionCart/, '题库页不能自己再建一份选题篮');
  assert.match(main, /mountQuestionCart\(\{ anchor:/);
});

await test('AI 助理占原右下角位置，层级高于页面浮层；选题篮面板改为顶部展开', () => {
  assert.match(css, /\.ai-dock \{[^}]*position:fixed/);
  assert.match(css, /\.ai-dock \{[^}]*right:18px; bottom:24px/);
  assert.match(css, /\.ai-dock \{[^}]*z-index:10020/);
  assert.match(css, /\.qcart-panel \{[^}]*top:calc\(var\(--top-h\) \+ 8px\)/);
  assert.match(css, /\.ai-panel\[hidden\] \{ display:none; \}/);
  assert.match(css, /\.qcart-body \{ overflow:auto/);
  assert.doesNotMatch(css, /\.qcart-root/, '旧的右下角选题篮根节点应已移除');
  assert.match(css, /@media print \{ \.ai-dock, \.qcart-panel/);
  assert.ok(css.includes('.ai-dock { right:10px; bottom:calc(76px + env(safe-area-inset-bottom, 0px)); }'),
    '小屏悬浮球必须抬到手机底部快捷栏之上');
});

await test('悬浮 AI 助理复用完整助理页：五项功能一个不少 + 配置/完整页入口', () => {
  assert.match(ai, /import\('\.\.\/screens\/assistant\.js'\)/);
  assert.match(ai, /screen\.render\(body\)/);
  assert.match(ai, /document\.body\.appendChild\(root\)/);
  assert.match(ai, /if \(instance\) return instance/);
  for (const k of ['classInsight', 'getChatReply', 'explain']) {
    assert.ok(assistant.includes(k), `AI 助理页缺少 ${k}`);
  }
  assert.match(ai, /data-ai-settings/);
  assert.match(ai, /data-ai-full/);
  assert.match(main, /mountAiAssistant\(\)/);
});

await test('未登录不弹空面板，Esc 可收起，跳转组卷/题库时顺手收起', () => {
  assert.match(ai, /toast\('先登录，再用 AI 助理'\)/);
  assert.match(ai, /e\.key === 'Escape'/);
  assert.match(ai, /\[data-go-compose\], \[data-go-bank\]/);
});
