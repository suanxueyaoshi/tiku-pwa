// AI 工作台 · 界面与集成静态回归：十项能力都在、悬浮助理自动复用、铁律没被改掉
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const page = read('src/screens/assistant.js');
const studio = read('src/screens/assistant/studio.js');
const panels = read('src/screens/assistant/studio-panels.js');
const idx = read('src/modules/assistant/studio/index.js');
const css = read('src/ui/app.css');
const dock = read('src/ui/ai-assistant.js');

const caps = [...idx.matchAll(/\{ id: '(\w+)', tier: (\d), label: '([^']+)'/g)]
  .map((m) => ({ id: m[1], tier: Number(m[2]), label: m[3] }));
const panelKeys = [...panels.matchAll(/^  (\w+): \{/gm)].map((m) => m[1]);

await test('能力清单正好十项，三个梯队都有，且每项都有对应面板', () => {
  assert.equal(caps.length, 10);
  assert.deepEqual(caps.map((x) => x.tier), [1, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
  assert.deepEqual(caps.map((x) => x.id),
    ['paper', 'swap', 'parallel', 'material', 'homework', 'review', 'memory', 'grading', 'export', 'prep']);
  for (const c of caps) assert.ok(panelKeys.includes(c.id), `${c.label} 少了界面面板`);
  for (const k of panelKeys) assert.ok(caps.some((c) => c.id === k), `多出来的面板 ${k} 没登记能力`);
});

await test('助理页把备课任务放在对话主线旁，原有能力一个没丢', () => {
  assert.ok(page.includes('studioHtml()') && page.includes('data-chat-card'), '任务入口与对话卡都要在');
  assert.match(page, /bindStudio\(el, \{/);
  assert.match(page, /showExplain:/);
  for (const k of ['classInsight', 'getChatReply', 'explain', 'data-chat-card']) {
    assert.ok(page.includes(k), `原有能力 ${k} 不能丢`);
  }
  assert.ok(!page.includes('suggestQuestions'), '出题建议已并入工作台');
  assert.ok(!page.includes('pickByConcepts'), '自动出练习卷已并入工作台');
  assert.equal((page.match(/<input\b/g) ?? []).length, 1, '全程只保留一个输入框');
  assert.ok(!page.includes('data-chat-input'), '第二个输入框已删除');
});

await test('一个输入框 + 一排动作；说人话走 route，追问走 refine，偏好能记住', () => {
  assert.match(studio, /data-studio-input/);
  assert.match(studio, /data-studio-run/);
  assert.match(studio, /data-chip/);
  assert.match(studio, /studio\.route\(/);
  assert.match(studio, /studio\.refine\(/);
  assert.match(studio, /studio\.loadContext\(/);
  assert.match(studio, /studio\.profileSummary/);
  assert.match(studio, /r\.action === 'chat'/, '听不懂时交回问助理，不硬做出卷');
  assert.match(studio, /deps\.focusChat/);
  assert.match(idx, /export async function route/);
  assert.match(idx, /loadContext\(\{ days/);
});

await test('十个动作都能点到、都能落到真实能力上（不是空壳按钮）', () => {
  assert.match(panels, /data-plan-create/, '① 计划可改后成卷');
  assert.match(panels, /studio\.createFromPlan/);
  assert.match(panels, /data-swap-pick/, '② 换一题');
  assert.match(panels, /studio\.rankSwapCandidates/);
  assert.match(panels, /data-parallel-go/, '③ 同款卷 / AB 卷');
  assert.match(panels, /studio\.createParallelPaper/);
  assert.match(panels, /data-mat-go/, '④ 材料变题');
  assert.match(panels, /studio\.fromFile/);
  assert.match(panels, /data-hw-go/, '⑤ 错题作业');
  assert.match(panels, /studio\.createHomeworkPapers/);
  assert.match(panels, /data-rv-go/, '⑥ 讲评包');
  assert.match(panels, /studio\.reviewPackHtml/);
  assert.match(panels, /data-mem-save/, '⑦ 助理记事儿');
  assert.match(panels, /data-gd-go/, '⑧ 批改回流');
  assert.match(panels, /studio\.applyGrading/);
  assert.match(panels, /studio\.summarizeGrading/);
  assert.match(panels, /data-dl=/, '⑨ 能直接用');
  assert.match(panels, /studio\.deliver/);
  assert.match(panels, /data-prep-go/, '⑩ 备课杂活');
  assert.match(panels, /studio\.createPrepPack/);
});

await test('数据闭环：批改结果能直接喂给作业和讲评包，卷子能直接拿去导出/换题', () => {
  assert.match(panels, /c\.state\.lastGrading/, '批改汇总结果要传下去');
  assert.match(panels, /data-act="homework"/);
  assert.match(panels, /data-act="review"/);
  assert.match(panels, /data-act="export"/);
  assert.match(panels, /data-act="swap"/);
  assert.match(panels, /data-act="parallel"/);
  assert.match(panels, /data-go-proof/, '材料变题后能直达待校对');
});

await test('铁律：题只从自己题库挑、不采信 AI 答案、题干走公式渲染', () => {
  assert.match(studio, /题只从你自己的题库挑/);
  assert.match(studio, /AI 不替你写答案/);
  assert.match(studio, /待校对/);
  assert.match(panels, /stemHtml\(/, '题目预览要渲染公式，不露 LaTeX 源码');
  assert.match(read('src/modules/assistant/studio/llm.js'), /ai\.isReady\(\)/, '没接 AI 必须能降级');
  assert.match(read('src/modules/assistant/studio/llm.js'), /fallback/);
  const grade = read('src/modules/assistant/studio/grading.js');
  assert.match(grade, /auto: true/, '批改结果要算进正确率，不能被当待人工判');
  assert.match(grade, /老师批过了/);
});

await test('悬浮助理与独立页同源，样式与打印都跟上', () => {
  assert.match(dock, /import\('\.\.\/screens\/assistant\.js'\)/);
  assert.match(dock, /screen\.render\(body\)/);
  assert.match(css, /\.ai-studio \{/);
  assert.match(css, /\.ai-studio-chips/);
  assert.match(css, /\.ai-studio-chips \.btn\[aria-pressed="true"\]/);
  assert.match(css, /@media print \{ \.ai-studio \{ display:none !important; \} \}/);
});
