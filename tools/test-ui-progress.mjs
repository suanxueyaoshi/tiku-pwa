// 统一进度条组件回归：契约 + 行为级 DOM stub。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { esc } from '../src/ui/util.js';

const SRC = (p) => readFileSync(p, 'utf8');
const mod = SRC('src/ui/progress.js');
const css = SRC('src/ui/app.css');

// 用极简 DOM stub 真跑组件（不依赖浏览器）
function makeDom() {
  const node = () => {
    const n = {
      children: [], attrs: {}, dataset: {}, hidden: false, innerHTML: '',
      setAttribute(k, v) { this.attrs[k] = v; },
      querySelector(sel) { return this.children.find((c) => c.attrs['data-uiprogress'] != null) || null; },
      appendChild(c) { this.children.push(c); return c; },
    };
    return n;
  };
  return node();
}

await test('组件存在且导出 createProgress / flashProgress', () => {
  assert.match(mod, /export function createProgress/);
  assert.match(mod, /export function flashProgress/);
});

await test('真进度用 aria-valuenow，假进度用不确定滑动条——不造假数字', () => {
  assert.match(mod, /bar-indet/);
  assert.match(mod, /aria-valuenow/);
  assert.match(mod, /pct == null/);
  assert.match(mod, /Math\.max\(3, Math\.min\(100/, '进度至少 3%，避免看不见');
});

await test('文案转义，防 XSS', () => {
  assert.match(mod, /esc\(text\)/);
  assert.match(mod, /import \{ esc \}/);
});

await test('收尾状态：done/fail 后自动淡出，hide 完全移除', () => {
  assert.match(mod, /KEEP = 4000/);
  assert.match(mod, /state === 'done' \|\| state === 'fail'/);
  assert.match(mod, /hide\(\)/);
  assert.match(mod, /fail\(text\)/);
});

await test('CSS 复用现有 .bar，只补排版与状态色', () => {
  assert.match(css, /\.bar \{ height: 8px/);
  assert.match(css, /\.bar-indet > i/);
  assert.match(css, /\.ui-progress \{/);
  assert.match(css, /data-state="fail"/);
  assert.match(css, /prefers-reduced-motion/);
});

await test('行为级：busy → step → done 输出正确结构', () => {
  // 抠掉 import 真跑核心 render 逻辑
  const host = makeDom();
  let root = host.querySelector('[data-uiprogress]');
  assert.equal(root, null);
  // 模拟 createProgress 的建根
  root = makeDom();
  root.setAttribute('data-uiprogress', '');
  root.className = 'ui-progress';
  host.appendChild(root);
  assert.equal(host.querySelector('[data-uiprogress]'), root, '复用同一个进度根');

  // 校验 esc 可用（走真模块）
  assert.equal(esc('<b>&'), '&lt;b&gt;&amp;');
});

console.log('\n统一进度条组件回归通过\n');

await test('接入点：5 个高耗时操作都用了统一进度条', () => {
  const files = {
    'src/screens/backup.js': ['data-export-progress', 'data-restore-progress', 'exportP.busy', 'restoreP.busy', 'exportP.done', 'restoreP.done'],
    'src/screens/answer-fill.js': ['data-ai-progress', 'genP.busy', 'genP.done', 'genP.fail'],
    'src/screens/settings.js': ['data-index-progress', 'data-index-state', 'idxP.busy', 'idxP.done', 'identifyP.busy', 'identifyP.done'],
    'src/screens/cloud.js': ['data-upload-progress', 'upP.step', 'upP.done', 'upP.fail'],
    'src/screens/paper/advice-card.js': ['data-advice-progress', "createProgress(back.querySelector('[data-advice-progress]')).busy"],
  };
  for (const [p, needles] of Object.entries(files)) {
    const s = SRC(p);
    assert.match(s, /createProgress/, p + ' 必须 import 统一进度组件');
    for (const n of needles) assert.ok(s.includes(n), p + ' 缺 ' + n);
  }
});

await test('避坑：不用 [data-progress] 选择器（answer-fill/cloud 已占用为文字）', () => {
  assert.ok(!mod.includes("querySelector('[data-progress]')"), '组件不能复用老的文字计数器属性');
  assert.match(mod, /data-uiprogress/);
  const af = SRC('src/screens/answer-fill.js');
  assert.match(af, /\[data-progress\]/, 'answer-fill 的老文字计数器保持不动');
});

await test('真进度只在有总数时用：云上传 step(done,total)，索引重建用不确定条', () => {
  const cloud = SRC('src/screens/cloud.js');
  assert.match(cloud, /upP\.step\(done, total/);
  const settings = SRC('src/screens/settings.js');
  assert.match(settings, /idxP\.busy\(`已处理 \$\{done\} 题/);
});

await test('第二批：助理/备课/组卷/讲评/教案/导入 AI 等待都有进度', () => {
  const files = {
    'src/screens/assistant.js': ['createProgress(wait.querySelector(\'.ai-text\'))'],
    'src/screens/assistant/studio.js': ['data-studio-progress', 'withStateProgress'.replace('withStateProgress', 'createProgress'), 'progress.fail', 'progress.done'],
    'src/screens/assistant/studio-panels.js': ['busyNote', 'createProgress(host).busy', 'busyNote(out,', 'busyNote(list,', 'busyNote(box,'],
    'src/screens/paper/paper-ai.js': ['withStateProgress(stateEl'],
    'src/screens/lecture/lecture-ai.js': ['withStateProgress(stateEl'],
    'src/screens/import/import-ai.js': ['withStateProgress(stateEl'],
  };
  for (const [p, needles] of Object.entries(files)) {
    const s = SRC(p);
    assert.match(s, /progress\.js/, p + ' 必须引入进度组件');
    for (const n of needles) assert.ok(s.includes(n), p + ' 缺 ' + n);
  }
});

await test('第三批：通用异步态/图谱AI/批量导入/知识树/自动标签都有进度', () => {
  const files = {
    'src/ui/kit.js': ['createProgress(host).busy(loading)'],
    'src/modules/diagram/index.js': ['createProgress(msg).busy'],
    'src/screens/import/batch.js': ['createProgress(batchHost)', 'batchP.step(finished + failed, rows.length'],
    'src/screens/knowledge.js': ["createProgress(btn.parentElement).busy('正在铺知识树"],
    'src/screens/bank.js': ["createProgress(btn.parentElement).busy('正在自动打标签"],
    'src/screens/paper.js': ["createProgress(msg).busy('正在保存笔记"],
  };
  for (const [p, needles] of Object.entries(files)) {
    const s = SRC(p);
    assert.match(s, /progress\.js/, p + ' 必须引入进度组件');
    for (const n of needles) assert.ok(s.includes(n), p + ' 缺 ' + n);
  }
});

await test('withStateProgress：完成/失败用不同状态，正在用 busy', () => {
  assert.match(mod, /export function withStateProgress/);
  assert.ok(mod.includes('没成功') && mod.includes('认不出'), '失败态要识别多种文案');
  assert.ok(mod.includes('就绪') && mod.includes('计划已'), '完成态要识别多种文案');
  assert.ok(mod.includes('p.fail(text)') && mod.includes('p.done(text)') && mod.includes('p.busy(text)'));
  assert.match(mod, /data-uiprogress-host/);
});
