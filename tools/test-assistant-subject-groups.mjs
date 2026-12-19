// AI 助理（含悬浮面板共用页）：题干预览不露半截公式源码；讲题区与出处渲染走 mathStr。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { stemPreview } from '../src/modules/assistant/subject-groups.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const assistantPage = read('src/screens/assistant.js');
const css = read('src/ui/app.css');

await test('题干预览：公式整体换成占位，不会露半截 $ 源码', () => {
  const p = stemPreview('求不等式$\\frac {\\left| 2 m - 2 \\right|}{3}$ < 2 的解集（ ）', 18);
  assert.ok(!p.text.includes('\\frac'));
  assert.ok(!p.text.includes('$'));
  assert.ok(p.text.includes('[公式]'));
  assert.equal(p.more, true);
  const plain = stemPreview('已知集合 A={x|0<x<4}，求 A∩B', 40);
  assert.equal(plain.text, '已知集合 A={x|0<x<4}，求 A∩B');
  assert.equal(plain.more, false);
});

await test('讲题区与回答出处也不乱码', () => {
  assert.match(assistantPage, /renderMod\.mathStr\(x\.stem\)/);
  assert.match(assistantPage, /renderMod\.mathStr\(x\.solution\)/);
  assert.match(assistantPage, /stemPreview\(String\(r\.stem \|\| ''\)\)/);
});

await test('重叠的两张老卡已并入工作台，页面不再出现旧入口', () => {
  assert.ok(!assistantPage.includes('data-suggest'), '出题建议卡已并入工作台');
  assert.ok(!assistantPage.includes('data-mkpaper-card'), '自动出练习卷卡已并入工作台');
  assert.ok(!assistantPage.includes('suggestQuestions'), '旧找题逻辑已并入工作台');
  assert.ok(!assistantPage.includes('practice-card'), 'practice-card 模块已移除');
  assert.match(css, /\.ai-subject /);
});
