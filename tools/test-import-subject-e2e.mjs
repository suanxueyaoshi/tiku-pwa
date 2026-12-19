// P0 回归（2026-11-14）：英语卷入库不能标成数学题、不能挂数学知识点/章节。
// 起因：老师反馈「录题时点了英语没生效，英语卷入库后是数学题，还自动标上数学知识点」。
// 三个根因：
//   ① 导入页 hidden input 默认 value="math"，页面重绘/切页后选择丢失就静默按数学入库；
//      importFile 又只按文件名猜学科，没把 'auto' 交给 splitPaper 用整卷正文判定。
//   ② proof.approve 的自动标知识点用全量 concept 库，不看学科；
//      auto-tag 的数学话题正则会命中英文单词（a_?n→and、sin/cos/tan→using/cost/standard）。
//   ③ 章节推断用全量 chapter 库，不看学科。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh } from './lib/harness.mjs';
import * as importer from '../src/modules/importer/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as concept from '../src/modules/concept/index.js';
import * as chapter from '../src/modules/bank/chapter.js';
import { splitPaper } from '../src/modules/importer/index.js';
import { detectSubject } from '../src/modules/importer/profiles.js';

const SYNTH = readFileSync(new URL('./fixtures/英语合成完整卷.txt', import.meta.url), 'utf-8');

console.log('\n英语卷入库学科 / 知识点端到端回归\n');

await test('整卷内容能自动判定成 english（不是 math）', () => {
  assert.equal(detectSubject(SYNTH), 'english');
  const r = splitPaper(SYNTH, { subject: 'auto' });
  assert.ok(r.questions.length > 0);
  assert.ok(r.questions.every((q) => q.subject === 'english'), 'auto 时每题都应是 english');
});

await test('显式选英语时，全部题目是 english', () => {
  const r = splitPaper(SYNTH, { subject: 'english' });
  assert.ok(r.questions.every((q) => q.subject === 'english'));
});

await test('导入页默认学科是 auto，且选择会持久化（源码级断言）', () => {
  const ui = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
  assert.match(ui, /value="\$\{initialSubject\}"/);
  assert.match(ui, /readSubject\(\)/);
  assert.match(ui, /saveSubject\(v\)/);
  assert.doesNotMatch(ui, /value="math"/, '不能再硬编码默认数学');
  assert.doesNotMatch(ui, /\|\| 'math'/, '兜底不能再是 math');
  assert.match(ui, /data-subject-current/, '学科选择要有可见反馈');
});

await test('importFile 在没指定学科时把 auto 传下去（不再只按文件名猜）', () => {
  const src = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');
  assert.match(src, /const chosen = \(\) => \(o\.subject && o\.subject !== 'auto' \? o\.subject : 'auto'\)/);
});

await test('真实入库：英语题不挂数学知识点 / 数学章节', async () => {
  await openFresh({ seed: true, login: { account: '13800000001', password: 'zhang12345' } });
  // 种上数学知识点与数学章节，模拟老师真实题库
  for (const n of ['三角函数', '集合', '函数', '概率', '统计', '不等式', '数列', '立体几何']) {
    if (!(await concept.list({ subject: 'math' })).some((c) => c.name === n)) {
      await concept.create({ name: n, subject: 'math' });
    }
  }
  await chapter.seedSubjectChapters('math').catch(() => {});
  assert.ok((await concept.list({ subject: 'math' })).length >= 8);

  // 走 createDrafts（粘贴导入路径）+ 校对入库，等价于录题页选「自动判定」
  const out = await importer.createDrafts(SYNTH, { source: '回归测试', subject: 'auto' });
  assert.ok(out.created > 0);
  const drafts = await proof.list();
  assert.ok(drafts.length > 0);
  assert.ok(drafts.every((d) => d.subject === 'english'), `草稿学科应全是 english，实际 ${[...new Set(drafts.map((d) => d.subject))]}`);

  for (const d of drafts.slice(0, 5)) {
    const res = await proof.approve(d.id, {}, { force: true });
    const q = await bank.get(res.questionId);
    assert.equal(q.subject, 'english', `第 ${q.no} 题入库后学科`);
    assert.deepEqual(q.conceptIds ?? [], [], `第 ${q.no} 题不该自动挂数学知识点`);
    assert.equal(q.chapterPath ?? '', '', `第 ${q.no} 题不该挂数学章节`);
  }
});

await test('数学题的自动知识点标注没被误关掉', async () => {
  await openFresh({ seed: false, login: { account: '13800000001', password: 'zhang12345' } });
  if (!(await concept.list({ subject: 'math' })).some((c) => c.name === '数列')) {
    await concept.create({ name: '数列', subject: 'math' });
  }
  const added = await proof.addDrafts([{
    no: 1, stem: '已知等差数列$\\{a_n\\}$中，$S_n$是前$n$项和，求通项公式',
    subject: 'math', type: 'fill', options: [], answer: 'a_n',
  }]);
  const drafts = await proof.list();
  const d = drafts[drafts.length - 1];
  const res = await proof.approve(d.id, {}, { force: true });
  const q = await bank.get(res.questionId);
  assert.ok((q.conceptIds ?? []).length > 0, '数学题仍应自动标上「数列」');
  assert.equal(q.conceptSource, 'auto');
  assert.equal(added.created, 1);
});
