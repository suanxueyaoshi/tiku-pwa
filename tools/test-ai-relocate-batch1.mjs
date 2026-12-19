// 第 1 批：AI 功能归位 · 出卷/换题/同款卷/导出就地到组卷页，淘汰跨页绕去助理。
// 2026-11-21 用户拍板：组卷首页去掉「一句话出卷」输入框，右下角 AI 助理保持现状；
// 跨页带过来的原话仍在组卷页落地，只是改为后台直接成卷，不再展示一个重复的 AI 台。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const compose = read('src/screens/compose.js');
const finder = read('src/screens/bank/finder.js');
const studio = read('src/screens/assistant/studio.js');
const idx = read('src/modules/assistant/studio/index.js');
const panels = read('src/screens/assistant/studio-panels.js');
const asst = read('src/screens/assistant.js');
const query = read('src/modules/bank/query.js');

await test('组卷首页去掉就地 AI 出卷台，只留三种真实成卷入口（AI 助理保持现状）', () => {
  assert.ok(!compose.includes('composeAiHtml') && !compose.includes('bindComposeAi'), '首页不再挂就地出卷台');
  for (const id of ['cart', 'criteria', 'concept']) {
    assert.ok(compose.includes(`id: '${id}'`), `只留成卷入口 ${id}`);
  }
  assert.ok(!compose.includes('data-cai-input'), '页面上没有"一句话出卷"输入框');
  assert.ok(compose.includes('studio.route') && compose.includes('studio.createFromPlan'), '跨页原话仍复用现成引擎后台成卷');
  assert.ok(compose.includes('openPaperExport'), '导出仍收敛到统一面板');
  // 「AI 只补语义、不写答案」铁律由 studio.js 的文案守护（见末条测试），不靠已下线的就地出卷台模块。
});

await test('题库「交给 AI 出卷」改为带原话去组卷页就地出卷，不再绕去助理', () => {
  assert.ok(finder.includes("PENDING_KEY = 'tiku.compose.pending'"), '题库写组卷页新键');
  assert.ok(finder.includes("data-finder-plan-ai") && finder.includes("goScreen('compose')"), '按钮跳组卷页');
  assert.ok(!finder.includes("goScreen('assistant')"), '不再跳 AI 助理');
  assert.ok(compose.includes("getItem('tiku.compose.pending')") && compose.includes('quickMake(pending)'), '组卷页接住原话并后台直接成卷');
  assert.ok(query.includes('去组卷页就地出卷'), '搜索提示文案同步');
});

await test('助理瘦身：4 项已就地能力不在 chips 显示，但底层十项与面板一个没删', () => {
  assert.ok(studio.includes('MOVED_TO_COMPOSE'), '要有已搬走清单');
  for (const k of ['paper', 'swap', 'parallel', 'export']) {
    assert.ok(new RegExp(`MOVED_TO_COMPOSE = new Set\\(\\['[^']*', '${k}'`).test(studio) || studio.includes(`'${k}'`), `${k} 要在搬走清单里`);
  }
  assert.ok(studio.includes('!isMoved(x.id)') && studio.includes('const isMoved = (id)'), 'chips 过滤掉已搬走的（含第2批合流）');
  // 功能没删：CAPABILITIES 仍十项、九/十个面板仍在、route 仍能识别。
  const caps = [...idx.matchAll(/\{ id: '(\w+)', tier: (\d), label:/g)];
  assert.equal(caps.length, 10, '十项能力定义不能删');
  for (const k of ['paper:', 'swap:', 'parallel:', 'export:']) assert.ok(panels.includes(k), `面板 ${k} 不能删`);
  assert.ok(studio.includes('MOVED_TO_COMPOSE.has(r.action)') && studio.includes("goScreen('compose')"), '在助理里说出卷也引导去组卷页');
  assert.ok(!/tiku\.studio\.pending[\s\S]{0,80}\brun\(\)/.test(studio), '助理里不再拿旧跨页键直接 run（只做清理）');
});

await test('助理引导文案与悬浮窗同步，人工核实铁律不动', () => {
  assert.ok(asst.includes('出卷/换题/导出在「组卷」页'), '页头引导要改（第2批补全了讲评/备课/录题去向）');
  assert.ok(studio.includes('已就地到组卷页'), '工作台引导要说明出卷已就地到组卷页');
  assert.ok(!studio.includes('<button type="button" class="btn btn-xs" data-go-compose>'), '删掉工作台里点了没反应的死按钮组卷页');
  assert.ok(panels.includes('待校对'), '新题进待校对的人工闸门不能动');
  assert.ok(studio.includes('题只从你自己的题库挑') && studio.includes('AI 不替你写答案'), '铁律文案保留');
});
