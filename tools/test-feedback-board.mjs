// 方案第 2 层回归：原因码 → change_log → 看板 → 难例池，以及只提示不自动套用。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import { seedDemo } from './fixtures-demo.mjs';
import {
  FLAG_REASONS, isReason, reasonLabel, reasonEntry, summarizeReasons, hardCasePool,
} from '../src/modules/proof/feedback.js';
import { buildFeedbackPack, feedbackPackText, FEEDBACK_FORMAT } from '../src/modules/proof/feedback-pack.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

console.log('\n修正看板 / 原因码 / 难例回流回归\n');

await test('原因码表：8 类，每类都能反查标签，非法码被拒', () => {
  assert.equal(FLAG_REASONS.length, 8);
  for (const r of FLAG_REASONS) {
    assert.equal(isReason(r.id), true);
    assert.equal(reasonLabel(r.id), r.label);
  }
  assert.equal(isReason('nonsense'), false);
  assert.equal(reasonLabel('nonsense'), '');
});

await test('原因码只收合法值，不合法不写日志', () => {
  assert.equal(reasonEntry('nonsense'), null);
  const e = reasonEntry('formula-empty', { at: 7, by: 't1', note: '第 3 题' });
  assert.equal(e.field, 'flagReason');
  assert.equal(e.reason, 'formula-empty');
  assert.equal(e.to, '公式没认出来 / 空');
  assert.equal(e.note, '第 3 题');
  assert.equal(e.source, 'teacher');
});

await test('原因统计：按次数降序，给出可执行提示', () => {
  const logs = [
    ...Array.from({ length: 7 }, () => reasonEntry('formula-empty')),
    ...Array.from({ length: 3 }, () => reasonEntry('table-wrong')),
    { field: 'answer', to: 'A', source: 'teacher' },
  ];
  const s = summarizeReasons(logs);
  assert.equal(s.total, 10);
  assert.equal(s.items[0].code, 'formula-empty');
  assert.equal(s.items[0].n, 7);
  assert.match(s.hints[0], /公式还原/);
  assert.match(s.hints[1], /表格按线聚簇/);
});

await test('难例池：只收标记的题，带原文件/规则版本/改动数', () => {
  const pool = hardCasePool([
    { id: 'a', flagged: true, flagReason: 'no-messed', flagNote: '题号 12-2 丢了', source_file: '2023.docx', version: 'r7', change_log: [1, 2], flaggedAt: 200, stem: '已知函数 f(x)…' },
    { id: 'b', flagged: false, stem: '正常题' },
  ]);
  assert.equal(pool.length, 1);
  assert.equal(pool[0].sourceFile, '2023.docx');
  assert.equal(pool[0].ruleVersion, 'r7');
  assert.equal(pool[0].changeCount, 2);
  assert.match(pool[0].reasonText, /题号乱/);
});

await test('错例包：只收改过的草稿，带原页/原文/引擎/改前改后', () => {
  const pack = buildFeedbackPack([
    { id: 'a', no: 3, sourceFileName: '卷A.pdf', page: 2, bbox: [1, 2, 3, 4], sourceText: 'sln α', ocrModel: 'glm-ocr', rulesVersion: 'r1', change_log: [{ field: 'stem', before: 'sln', after: 'sin', reason: 'recognize' }] },
    { id: 'b', no: 4, stem: '没改过', change_log: [] },
  ]);
  assert.equal(pack.format, FEEDBACK_FORMAT);
  assert.equal(pack.count, 1);
  assert.equal(pack.cases[0].sourceFile, '卷A.pdf');
  assert.equal(pack.cases[0].page, 2);
  assert.equal(pack.cases[0].ocrModel, 'glm-ocr');
  assert.equal(pack.cases[0].changeLog[0].before, 'sln');
  assert.equal(JSON.parse(feedbackPackText(pack)).count, 1);
});

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
await proof.addDrafts([{
  no: 1, stem: '已知函数 f(x)，求定义域', type: 'choice',
  options: ['A. 甲', 'B. 乙', 'C. 丙', 'D. 丁'], answer: 'A',
  subject: 'math',
}]);

await test('真实链路：标记原因码进草稿 change_log', async () => {
  const [d] = await proof.list();
  const r = await proof.setFlag(d.id, { on: true, reason: 'formula-empty', note: '第 2 题公式空' });
  assert.equal(r.flagged, true);
  assert.equal(r.reason, 'formula-empty');
  const after = await proof.get(d.id);
  assert.equal(after.flagReason, 'formula-empty');
  assert.equal(after.flagNote, '第 2 题公式空');
  assert.equal(after.change_log.length, 1);
  assert.equal(after.change_log[0].field, 'flagReason');
  assert.equal(after.change_log[0].reason, 'formula-empty');
});

await test('取消标记：原因码与日志条目保留（历史不抹掉）', async () => {
  const [d] = await proof.list();
  await proof.setFlag(d.id, { on: false });
  const after = await proof.get(d.id);
  assert.equal(after.flagged, false);
  assert.equal(after.flagReason, '');
  assert.equal(after.flaggedAt, null);
  assert.equal(after.change_log.length, 1, '不抹掉已经发生的修正记录');
});

await test('规则缺口看板已下线；标记原因仍留痕且不自动套用规则', () => {
  const dlg = readFileSync('src/screens/proof/dialogs.js', 'utf8');
  assert.doesNotMatch(dlg, /openGapBoard/);
  assert.doesNotMatch(dlg, /autoApply|autoFix/);
  const screen = readFileSync('src/screens/proof.js', 'utf8');
  assert.doesNotMatch(screen, /data-gap/);
  assert.doesNotMatch(screen, /correctionBoard/);
  assert.match(screen, /askChoice/);
});

console.log(`\n通过 ${passed} 项\n`);
