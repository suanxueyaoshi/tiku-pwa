// P2 回归：云端 OCR 输出的 Markdown 标题（## 一、…）不能让英语切题器把大题
// 全丢进 preamble；无大题标题的续页/单页拍照不能被整页丢弃；且原文对照不能
// 因此误报红底。评测脚本必须与产品共用同一套 cleanMd，不许再分叉。
//
// 背景（2026-11-15）：11-9 云端评测报告里多页「0 题」曾被当成模型不稳。
// 实测根因是评测脚本自带旧 cleanMd + 英语切题器不认 ## 标题：
//   完整卷 fixture 旧版只切 10 题；修后 54 题且红底 0。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import { splitPaper } from '../src/modules/importer/index.js';
import { diffHtml } from './lib/coverage-html.mjs';
import { cleanMd } from '../src/modules/ai/index.js';

const FIX = (name) => join(process.cwd(), 'tools', 'fixtures', name);
const redCount = (html) => (html.match(/#ffe0e0/g) ?? []).length;
const sourceOf = (r, q) => (r.lines ?? []).slice(q.lineStart ?? 0, q.lineEnd ?? 0).join('\n');

await test('云端 Markdown 大题标题（## 一、…）能被英语切题器识别', () => {
  const md = [
    '# 2025年春季高考英语试题',
    '## 一、英语知识运用（共25小题）',
    '1. He ___ to school every day.',
    'A. go B. goes C. going D. gone',
    '2. She is ___ than her sister.',
    'A. tall B. taller C. tallest D. the tallest',
  ].join('\n');
  const r = splitPaper(md, { subject: 'english' });
  assert.ok(r.questions.length >= 2, `应至少切出 2 题，实际 ${r.questions.length}`);
  const nos = r.questions.map((q) => Number(q.no));
  assert.ok(nos.includes(1) && nos.includes(2), `第 1、2 题都要在：${JSON.stringify(nos)}`);
});

await test('大题标题之前就有题目（续页 / 单页拍照）不能整页丢掉', () => {
  const md = [
    '# 英语试题（第2页）',
    '17. What does the underlined word refer to?',
    'A. A book B. A pen C. A desk D. A bag',
    '18. Which of the following is TRUE?',
    'A. X B. Y C. Z D. W',
    '## 二、阅读理解',
    '19. The passage is mainly about ___.',
    'A. X B. Y C. Z D. W',
  ].join('\n');
  const r = splitPaper(md, { subject: 'english' });
  const nos = r.questions.map((q) => Number(q.no));
  assert.ok(nos.includes(17) && nos.includes(18), `续页 17/18 题不能丢：${JSON.stringify(nos)}`);
});

await test('不含 Markdown 标题的纯文本卷行为不变', () => {
  const txt = [
    '一、英语知识运用',
    '1. He ___ to school every day.',
    'A. go B. goes C. going D. gone',
    '2. She ___ very happy today.',
    'A. is B. are C. am D. be',
  ].join('\n');
  const r = splitPaper(txt, { subject: 'english' });
  assert.ok(r.questions.length >= 2, `纯文本卷仍应切出 2 题，实际 ${r.questions.length}`);
});

await test('云端原始输出整卷：题目数恢复且原文对照零误报红底', () => {
  const file = FIX('英语春考2025-GLMOCR.txt');
  if (!existsSync(file)) return;
  const r = splitPaper(readFileSync(file, 'utf8'), { subject: 'english' });
  assert.ok(r.questions.length >= 30, `云端整卷应切出 30+ 题（旧版只有 10），实际 ${r.questions.length}`);
  for (const q of r.questions) {
    assert.equal(redCount(diffHtml(sourceOf(r, q), q.ownedText ?? '')), 0, `第 ${q.no} 题不该有误报红底`);
  }
});

await test('真实云端逐页输出经产品 cleanMd 后能切出题（样本存在才跑）', () => {
  const f = join(process.cwd(), 'tools', '_tmp_ocr', 'pages-out', '2025年春考英语真题（纯试卷）_p01.png.txt');
  if (!existsSync(f)) return;
  const r = splitPaper(cleanMd(readFileSync(f, 'utf8')), { subject: 'english' });
  assert.ok(r.questions.length >= 20, `p01 应切出 20+ 题，实际 ${r.questions.length}`);
});

await test('静态：评测脚本必须复用产品 cleanMd，不许再自带一份', () => {
  const s = readFileSync(join(process.cwd(), 'tools', 'ocr-cloud-eval.mjs'), 'utf8');
  assert.doesNotMatch(s, /function\s+cleanMd\s*\(/, '评测脚本不许再定义本地 cleanMd（旧版缺题号粘连修复）');
  assert.match(s, /import\s*\{\s*cleanMd\s*\}\s*from\s*'\.\.\/src\/modules\/ai\/index\.js'/, '必须从产品模块导入 cleanMd');
});

await test('静态：英语切题器必须剥离 Markdown 标题前缀', () => {
  const s = readFileSync(join(process.cwd(), 'src', 'modules', 'importer', 'english.js'), 'utf8');
  assert.match(s, /replace\(\/\^#\{1,6\}\\s\+\/,/, 'rawLines 必须剥离 # 标题前缀，否则云端整卷大题全落进 preamble');
});
