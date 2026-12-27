// A/B/C 批集中修复回归：原件关联、人工补录、材料回滚、图片移动、跨页合并、审批恢复与归档待补。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as migrate from '../src/modules/migrate/index.js';
import { makeZip } from '../src/modules/compose/zip.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; process.exitCode = 1; console.error(`  ✗ ${name}\n    ${error?.stack || error?.message || error}`); }
}

const adapter = createMemoryAdapter();
const faults = { put: null, hardDelete: null };
const originalPut = adapter.put.bind(adapter);
const originalHardDelete = adapter.hardDelete.bind(adapter);
adapter.put = async (table, row) => {
  if (faults.put && faults.put(table, row)) {
    const error = new Error('模拟写入故障');
    error.code = 'E_SIMULATED_WRITE';
    throw error;
  }
  return originalPut(table, row);
};
adapter.hardDelete = async (table, id) => {
  if (faults.hardDelete && faults.hardDelete(table, id)) {
    const error = new Error('模拟物理删除故障');
    error.code = 'E_SIMULATED_DELETE';
    throw error;
  }
  return originalHardDelete(table, id);
};
await data.open({ adapter });
await data.put('user', { id: 'batch-teacher', role: 'teacher', name: 'A批测试老师', status: 'active' });
await data.put('settings', { id: 'session', userId: 'batch-teacher', role: 'teacher', expiresAt: Date.now() + 3600000 });
assert.equal((await auth.session())?.user?.id, 'batch-teacher');

async function approveWithConfirm(id, patch = {}, opts = {}) {
  try {
    return await proof.approve(id, patch, { force: true, ...opts });
  } catch (error) {
    if (error.code !== 'E_APPROVAL_CONFIRM') throw error;
    return proof.approve(id, patch, {
      force: true, ...opts,
      approval: { ...(error.approval ?? {}), confirmed: true, forced: false, reason: '' },
    });
  }
}

const enc = new TextEncoder();
const DOCX_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>1. 求 1+1 的值。</w:t></w:r></w:p>
<w:p><w:r><w:t>答案：2</w:t></w:r></w:p>
</w:body></w:document>`;
const docxBytes = () => makeZip([{ name: 'word/document.xml', data: enc.encode(DOCX_XML) }]);
const BLANK_PDF = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>
endobj
xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000062 00000 n 
0000000119 00000 n 
trailer
<< /Size 4 /Root 1 0 R >>
startxref
190
%%EOF
`;
const PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));

console.log('\nA 批集中修复回归（A/B/C）\n');

/* ---------------- A. 原件保存与人工补录 ---------------- */

await test('A1/A4 Word 原件保存失败：明确报错并阻止创建无原件草稿', async () => {
  const beforeDrafts = (await adapter.all('draft')).length;
  const beforeDocs = (await adapter.all('sourceDoc')).length;
  faults.put = (table) => table === 'sourceDoc';
  await assert.rejects(
    () => importer.importDocx(docxBytes(), { fileName: '原件保存失败测试.docx', subject: 'math' }),
    (error) => error.code === 'E_SOURCE_SAVE_FAILED' && /原始文件保存失败/.test(error.message),
    '必须抛出 E_SOURCE_SAVE_FAILED',
  );
  faults.put = null;
  assert.equal((await adapter.all('draft')).length, beforeDrafts, '原件保存失败后不能出现新草稿');
  assert.equal((await adapter.all('sourceDoc')).length, beforeDocs, '不能留下半截原件记录');
});

await test('A4 saveSourceDoc 超上限/无效输入明确拒绝，不返回空字符串', async () => {
  await assert.rejects(
    () => importer.saveSourceDoc('too-big.pdf', new Uint8Array(11), { maxBytes: 10 }),
    (error) => error.code === 'E_SOURCE_TOO_LARGE',
  );
  await assert.rejects(
    () => importer.saveSourceDoc('bad.pdf', 'not-bytes'),
    (error) => error.code === 'E_SOURCE_INVALID',
  );
  await assert.rejects(
    () => importer.saveSourceImage('not-data-url'),
    (error) => error.code === 'E_SOURCE_INVALID',
  );
});

await test('A4 图片原件保存失败：明确报错，不静默继续识别', async () => {
  const before = (await adapter.all('sourceDoc')).length;
  faults.put = (table, row) => table === 'sourceDoc' && row?.kind === 'image';
  await assert.rejects(
    () => importer.importFile('保存失败.png', PNG, { subject: 'math' }),
    (error) => error.code === 'E_SOURCE_SAVE_FAILED',
  );
  faults.put = null;
  assert.equal((await adapter.all('sourceDoc')).length, before);
});

await test('A2 PDF 扫描件进入人工补录：保留原件 sourceDocId、文件名和页码', async () => {
  const result = await importer.importFile('扫描版试卷.pdf', enc.encode(BLANK_PDF), { subject: 'math', manualFallback: true });
  assert.equal(result.kind, 'pdf-manual');
  assert.equal(result.manual, true);
  assert.ok(result.sourceDocId, '人工补录结果必须带 sourceDocId');
  assert.equal(result.page, 1);
  assert.equal(result.sourcePage, 1);
  const doc = await data.get('sourceDoc', result.sourceDocId);
  assert.equal(doc.kind, 'pdf');
  assert.equal(doc.name, '扫描版试卷.pdf');
});

await test('A3 图片 OCR 文字不足转人工补录：保留原件 sourceDocId 与页码', async () => {
  const result = await importer.importFile('拍照题目.png', PNG, { subject: 'math', manualFallback: true });
  assert.equal(result.manual, true);
  assert.ok(result.sourceDocId, '图片人工补录必须保留 sourceDocId');
  assert.equal(result.sourceFileName, '拍照题目.png');
  assert.equal(result.page, 1);
  assert.equal(result.sourcePage, 1);
  const doc = await data.get('sourceDoc', result.sourceDocId);
  assert.equal(doc.kind, 'image');
  const importSrc = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
  assert.match(importSrc, /sourceDocId: r\.sourceDocId/);
  assert.match(importSrc, /sourcePage: r\.sourcePage \?\? r\.page \?\? 1/);
  assert.match(importSrc, /if \(!r\.sourceDocId\) throw new Error/);
});

await test('A9 PDF 不再声称有 20MB 上限：说明与实际 maxBytes: 0 一致', () => {
  const importerSrc = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');
  const sourcePageSrc = readFileSync(new URL('../src/screens/proof/source-page.js', import.meta.url), 'utf8');
  assert.ok(!/20MB/.test(`${importerSrc}\n${sourcePageSrc}`), '不能再保留 20MB 上限的错误说明');
  assert.match(importerSrc, /kind: 'pdf', maxBytes: 0/);
});

await test('A7 addDrafts 中途失败：自动回滚新草稿，回滚失败明确报告', async () => {
  const before = (await adapter.all('draft')).length;
  // 第二道草稿写入失败；第一道必须被回滚删除
  let putCount = 0;
  faults.put = (table, row) => {
    if (table !== 'draft') return false;
    putCount += 1;
    return putCount === 2;
  };
  await assert.rejects(
    () => proof.addDrafts([
      { no: 'ROLLBACK-1', stem: '回滚测试第一题。', type: 'fill', subject: 'math' },
      { no: 'ROLLBACK-2', stem: '回滚测试第二题。', type: 'fill', subject: 'math' },
    ]),
    /模拟写入故障/,
  );
  faults.put = null;
  assert.equal((await adapter.all('draft')).length, before, '中途失败后不能留下半批草稿');

  // 回滚本身失败：必须抛出 E_IMPORT_ROLLBACK 并带 rollbackErrors
  putCount = 0;
  faults.put = (table) => {
    if (table !== 'draft') return false;
    putCount += 1;
    return putCount === 2;
  };
  const draftIdForDelete = (await adapter.all('draft')).length;
  faults.hardDelete = (table) => table === 'draft';
  await assert.rejects(
    () => proof.addDrafts([
      { no: 'ROLLBACK-3', stem: '回滚失败测试第一题。', type: 'fill', subject: 'math' },
      { no: 'ROLLBACK-4', stem: '回滚失败测试第二题。', type: 'fill', subject: 'math' },
    ]),
    (error) => error.code === 'E_IMPORT_ROLLBACK' && Array.isArray(error.rollbackErrors) && error.rollbackErrors.length === 1,
  );
  faults.put = null;
  faults.hardDelete = null;
  // 清理回滚失败留在库里的测试草稿
  for (const row of await adapter.all('draft')) {
    if (String(row.no ?? '').startsWith('ROLLBACK-') && row.id) await data.hardDelete('draft', row.id);
  }
  assert.ok(draftIdForDelete >= 0);
});

await test('A8 材料组创建中途失败：回滚已建材料；回滚失败明确报告', async () => {
  const before = (await adapter.all('material')).length;
  const questions = [
    { no: 'MAT-FAIL-1', stem: '材料组失败测试一。', type: 'fill', subject: 'math' },
    { no: 'MAT-FAIL-2', stem: '材料组失败测试二。', type: 'fill', subject: 'math' },
  ];
  // 给题目预置 materialId 让 attachMaterialGroups 替换它们
  questions.forEach((q, i) => { q.materialId = `g${i}`; });
  const groups = [
    { id: 'g0', text: '材料一正文。', title: '材料一', questionNos: ['MAT-FAIL-1'] },
    { id: 'g1', text: '材料二正文。', title: '材料二', questionNos: ['MAT-FAIL-2'] },
  ];
  let matPuts = 0;
  faults.put = (table) => {
    if (table !== 'material') return false;
    matPuts += 1;
    return matPuts === 2;
  };
  await assert.rejects(
    () => importer.attachMaterialGroups(questions, groups, {}),
    /模拟写入故障/,
  );
  faults.put = null;
  assert.equal((await adapter.all('material')).length, before, '第二次创建失败必须清掉第一次创建的材料');

  matPuts = 0;
  faults.put = (table) => {
    if (table !== 'material') return false;
    matPuts += 1;
    return matPuts === 2;
  };
  faults.hardDelete = (table) => table === 'material';
  await assert.rejects(
    () => importer.attachMaterialGroups(questions, groups, {}),
    (error) => error.code === 'E_MATERIAL_GROUP_ROLLBACK' && error.rollbackErrors?.length === 1,
  );
  faults.put = null;
  faults.hardDelete = null;
  // 清理回滚失败遗留的测试材料
  for (const row of await adapter.all('material')) {
    if (/^材料[一二]正文。$/.test(String(row.body ?? ''))) await data.hardDelete('material', row.id);
  }
  assert.equal((await adapter.all('material')).length, before);
});

/* ---------------- B. 校对、图片、公式与跨页 ---------------- */

await test('B1 图片移动到另一题：第二步失败必须恢复原题图片，不丢失', async () => {
  const added = await proof.addDrafts([
    { no: 'IMG-MOVE-A', stem: '图片移动测试甲。', type: 'fill', subject: 'math', images: ['data:image/png;base64,AAAA'] },
    { no: 'IMG-MOVE-B', stem: '图片移动测试乙。', type: 'fill', subject: 'math', images: ['data:image/png;base64,BBBB'] },
  ]);
  assert.equal(added.created, 2);
  const [fromId, toId] = added.ids;
  const beforeFrom = (await proof.get(fromId)).images;
  const beforeTo = (await proof.get(toId)).images;
  faults.put = (table, row) => table === 'draft' && row.id === toId;
  await assert.rejects(
    () => proof.moveDraftImage(fromId, 0, toId),
    /模拟写入故障/,
  );
  faults.put = null;
  assert.deepEqual((await proof.get(fromId)).images, beforeFrom, '目标题写入失败时原题图片必须恢复');
  assert.deepEqual((await proof.get(toId)).images, beforeTo, '目标题图片不能在失败后残留');
  const moved = await proof.moveDraftImage(fromId, 0, toId);
  assert.equal(moved.ok, true);
  assert.deepEqual((await proof.get(fromId)).images, []);
  assert.deepEqual((await proof.get(toId)).images, [...beforeTo, beforeFrom[0]]);
});

await test('B2/B4 跨页合并保留完整原件/页码/图片/公式/来源；跨原件必须阻止', async () => {
  const shared = {
    type: 'choice', subject: 'math', sourceDocId: 'merge-same-doc', sourceFileName: '跨页卷.pdf',
    sourceMappingStatus: 'teacher-confirmed', answer: '', solution: '',
  };
  const addedA = await proof.addDrafts([
    {
      ...shared, no: 'MERGE-1', page: 3, pageEnd: 3, stem: '跨页合并测试第一页，',
      stemImages: ['data:image/png;base64,U1RFQQ=='], images: ['data:image/png;base64,SU1HQQ=='],
      optionImages: [[ 'data:image/png;base64,T1Ax' ], []],
      formulaImages: ['data:image/png;base64,Rk9STUE='], formulaLatex: ['\\frac{1}{2}'],
      regions: [{ kind: 'diagram', page: 3, image: 'data:image/png;base64,UkVHMQ==' }],
      tables: [{ rows: [['x', '1']] }], figureConflict: true, figureConflictDetails: [{ reason: 'a' }],
      confidence: 88, confidenceWhy: ['why-a'], mathFailed: 1, formulaPending: true,
    },
  ]);
  const addedB = await proof.addDrafts([
    {
      ...shared, no: '', page: 4, pageEnd: 4, stem: '跨页合并测试第二页续写。',
      stemImages: ['data:image/png;base64,U1RFVEI='], images: ['data:image/png;base64,SU1HQg=='],
      optionImages: [[], ['data:image/png;base64,T1Ay']],
      formulaImages: ['data:image/png;base64,Rk9STUI='], formulaLatex: ['x^2+1'],
      regions: [{ kind: 'diagram', page: 4, image: 'data:image/png;base64,UkVHMk==' }],
      tables: [{ rows: [['y', '2']] }], figureConflictDetails: [{ reason: 'b' }],
      confidence: 80, confidenceWhy: ['why-b'], mathFailed: 2, imagePending: true,
    },
  ]);
  assert.equal(addedA.created, 1);
  assert.equal(addedB.created, 1);
  const [aId] = addedA.ids; const [bId] = addedB.ids;
  await proof.mergeDrafts(aId, bId, { reason: '跨页续写' });
  const merged = await proof.get(aId);
  assert.ok(merged.stem.includes('跨页合并测试第一页') && merged.stem.includes('跨页合并测试第二页'));
  assert.equal(merged.sourceDocId, 'merge-same-doc');
  assert.equal(merged.sourceFileName, '跨页卷.pdf');
  assert.deepEqual(merged.sourcePages, [3, 4]);
  assert.equal(merged.page, 3);
  assert.equal(merged.pageEnd, 4);
  assert.deepEqual(merged.formulaLatex, ['\\frac{1}{2}', 'x^2+1']);
  assert.equal(merged.formulaImages.length, 2);
  assert.equal(merged.stemImages.length, 2);
  assert.equal(merged.optionImages[0].length, 1);
  assert.equal(merged.optionImages[1].length, 1);
  assert.equal(merged.regions.length, 2);
  assert.equal(merged.tables.length, 2);
  assert.equal(merged.figureConflict, true);
  assert.equal(merged.figureConflictDetails.length, 2);
  assert.equal(merged.formulaPending, true);
  assert.equal(merged.imagePending, true);
  assert.equal(merged.mathFailed, 3);
  assert.deepEqual(merged.confidenceWhy, ['why-a', 'why-b']);
  assert.equal((await proof.get(bId)).status, 'rejected');

  // 不同原件的两道题必须阻止合并，两边原样保留
  const crossA = await proof.addDrafts([{ no: 'CROSS-1', stem: '跨原件测试甲，', type: 'fill', subject: 'math', sourceDocId: 'doc-cross-a', sourcePage: 1, sourceMappingStatus: 'teacher-confirmed' }]);
  const crossB = await proof.addDrafts([{ no: 'CROSS-2', stem: '跨原件测试乙。', type: 'fill', subject: 'math', sourceDocId: 'doc-cross-b', sourcePage: 2, sourceMappingStatus: 'teacher-confirmed' }]);
  await assert.rejects(
    () => proof.mergeDrafts(crossA.ids[0], crossB.ids[0]),
    (error) => error.code === 'E_CROSS_SOURCE_MERGE' && /不同|无法证明/.test(error.message),
  );
  assert.equal((await proof.get(crossA.ids[0])).status, 'pending');
  assert.equal((await proof.get(crossA.ids[0])).sourceDocId, 'doc-cross-a');
  assert.equal((await proof.get(crossB.ids[0])).status, 'pending');
  assert.equal((await proof.get(crossB.ids[0])).sourceDocId, 'doc-cross-b');
});

await test('B6 同一原卷重新导入：保留老师确认的页码/切图/版面；换原卷则清空旧定位', async () => {
  const base = {
    no: 'REIMPORT-1', stem: '同一原卷确认定位保留测试。', type: 'fill', subject: 'math',
    sourceDocId: 'doc-reimport-same', sourceFileName: '原卷.pdf',
    sourceMappingStatus: 'teacher-confirmed', sourcePage: 5, sourcePages: [5, 6],
    page: 5, pageEnd: 6, sourceCrop: 'data:image/png;base64,T0xEQ1JPUA==',
    sourceCropPage: 5, sourceCropVersion: 2, bbox: [1, 2, 3, 4],
    regions: [{ kind: 'diagram', page: 5, image: 'data:image/png;base64,T0xEUkVH' }],
  };
  const first = await proof.addDrafts([base]);
  assert.equal(first.created, 1);
  const again = await proof.addDrafts([{
    ...base, page: 1, pageEnd: 1, sourcePage: 1, sourcePages: [1],
    sourceCrop: 'data:image/png;base64,TkVXQ1JPUA==', sourceCropPage: 1,
    sourceCropVersion: 9, bbox: [9, 9, 9, 9], regions: [],
    sourceMappingStatus: 'automatic',
  }]);
  assert.equal(again.refreshed, 1);
  const kept = await proof.get(first.ids[0]);
  assert.equal(kept.sourceMappingStatus, 'teacher-confirmed');
  assert.equal(kept.sourcePage, 5);
  assert.deepEqual(kept.sourcePages, [5, 6]);
  assert.equal(kept.sourceCrop, 'data:image/png;base64,T0xEQ1JPUA==');
  assert.equal(kept.sourceCropPage, 5);
  assert.equal(kept.sourceCropVersion, 2);
  assert.deepEqual(kept.bbox, [1, 2, 3, 4]);
  assert.equal(kept.page, 5);
  assert.equal(kept.pageEnd, 6);
  assert.deepEqual(kept.regions, base.regions);

  // 换原卷：旧确认定位、页码、切图与版面全部清空
  await proof.addDrafts([{
    ...base, sourceDocId: 'doc-reimport-other', sourceFileName: '新原卷.pdf',
    sourceMappingStatus: '', sourcePage: null, sourcePages: [], page: undefined, pageEnd: undefined,
    sourceCrop: '', sourceCropPage: null, sourceCropVersion: null, bbox: null, regions: [],
  }]);
  const switched = await proof.get(first.ids[0]);
  assert.equal(switched.sourceDocId, 'doc-reimport-other');
  assert.equal(switched.sourceMappingStatus, 'pending');
  assert.equal(switched.sourcePage ?? null, null);
  assert.deepEqual(switched.sourcePages ?? [], []);
  assert.equal(switched.sourceCrop, '');
  assert.equal(switched.bbox ?? null, null);
  assert.equal(switched.regions?.length ?? 0, 0);
  assert.notEqual(switched.page, 5);
});

await test('B8 自动合并遇到写入故障：保留题目 ID、失败阶段与原因，并回滚已写一半的状态', async () => {
  const paper = { key: 'merge-failure-paper', title: '合并故障测试卷' };
  const added = await proof.addDrafts([
    { no: 'MF-1', page: 2, stem: '自动合并故障测试第一页，', type: 'fill', subject: 'math', paper, source: 'PDF 导入 · m.pdf' },
    { no: '', page: 3, stem: '自动合并故障测试第二页续写。', type: 'fill', subject: 'math', paper, source: 'PDF 导入 · m.pdf' },
  ]);
  assert.equal(added.created, 2);
  const [aId, bId] = added.ids;
  const beforeA = await proof.get(aId);
  faults.put = (table, row) => table === 'draft' && row.id === bId && row.status === 'rejected';
  const r = await proof.autoMergeCrossPage({ only: 'all' });
  faults.put = null;
  const hit = r.failed.find((item) => item.aId === aId && item.bId === bId);
  assert.ok(hit, '写入故障必须进入 failed，不能当成普通 skipped');
  assert.equal(hit.stage, 'write-target-draft');
  assert.match(hit.reason, /模拟写入故障/);
  assert.equal(r.skippedItems.some((item) => item.aId === aId), false, '非业务冲突不能混进 skippedItems');
  const afterA = await proof.get(aId);
  assert.equal(afterA.status, 'pending');
  assert.equal(afterA.stem, beforeA.stem, '合并失败后第一题题干必须恢复');
  assert.equal((await proof.get(bId)).status, 'pending', '合并失败后第二题仍保持待校对');

  const importerSrc = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');
  assert.ok(!/autoMergeCrossPage\(\)\s*\.catch\(\(\) => \(\{ merged: \[\]/.test(importerSrc), '导入层不能再吞掉自动合并异常');
  assert.match(importerSrc, /crossPage\.failed/);
  assert.match(importerSrc, /stage: error\?\.stage \|\| 'auto-merge'/);
});

await test('B9 批量填答案部分失败：明确返回成功/失败题目，不谎报全部完成', async () => {
  const added = await proof.addDrafts([
    { no: 'ANS-701', stem: '批量答案测试一。', type: 'fill', subject: 'math', answer: '' },
    { no: 'ANS-702', stem: '批量答案测试二。', type: 'fill', subject: 'math', answer: '' },
  ]);
  assert.equal(added.created, 2);
  const [id1, id2] = added.ids;
  faults.put = (table, row) => table === 'draft' && row.id === id2 && row.answer === 'B';
  const res = await proof.applyAnswers([{ no: 'ANS-701', answer: 'A' }, { no: 'ANS-702', answer: 'B' }]);
  faults.put = null;
  assert.equal(res.pendingMatched, 1, '只有第一题成功');
  assert.equal(res.failed.length, 1, '失败题必须单列');
  assert.equal(res.failed[0].id, id2);
  assert.equal(res.failed[0].stage, 'write-pending-draft');
  assert.match(res.failed[0].reason, /模拟写入故障/);
  assert.equal((await proof.get(id1)).answer, 'A');
  assert.equal((await proof.get(id2)).answer, '', '失败题不能被写成半成品');

  // 按答案键写入同样逐项报告失败
  const addedKey = await proof.addDrafts([
    { no: 'ANS-703', stem: '批量答案测试三。', type: 'fill', subject: 'math', answer: '' },
  ]);
  faults.put = (table, row) => table === 'draft' && row.id === addedKey.ids[0] && row.answer === 'C';
  const keyRes = await proof.applyAnswerKey({ 'ANS-703': { answer: 'C' } });
  faults.put = null;
  assert.equal(keyRes.filled, 0);
  assert.equal(keyRes.failed.length, 1);
  assert.equal(keyRes.failed[0].id, addedKey.ids[0]);
  assert.equal(keyRes.failed[0].stage, 'write-draft');
});

/* ---------------- C. 审批、字段回读与归档待补 ---------------- */

await test('C4/C6 正式题完整回读：无切图的 Word 也保留人工确认页码与版面框', async () => {
  const added = await proof.addDrafts([{
    no: 'WORD-BBOX-1', stem: '正式题回读版面框测试。', type: 'fill', subject: 'math',
    sourceDocId: 'word-bbox-doc', sourceFileName: '版面框测试.docx', source: 'Word 导入 · 版面框测试.docx',
    sourceMappingStatus: 'teacher-confirmed', sourcePage: 3, sourcePages: [3], bbox: [5, 6, 7, 8],
    page: 3, pageEnd: 3,
  }]);
  const approved = await approveWithConfirm(added.ids[0]);
  const saved = await bank.get(approved.questionId);
  assert.equal(saved.sourceDocId, 'word-bbox-doc');
  assert.equal(saved.sourcePage, 3);
  assert.deepEqual(saved.sourcePages, [3]);
  assert.equal(saved.sourceMappingStatus, 'teacher-confirmed');
  assert.deepEqual(saved.bbox, [5, 6, 7, 8], '无切图的 Word 版面框也必须进入正式题');
  assert.equal(saved.parts[0].answer, '');
});

await test('C7/C8 整卷归档挂接失败：不静默吞掉，记为 archivePending 并可幂等重试', async () => {
  const paper = { key: 'archive-retry-paper', title: '归档重试测试卷' };
  const added = await proof.addDrafts([{
    no: 'ARCHIVE-1', stem: '归档挂接失败恢复测试。', type: 'fill', subject: 'math', answer: '42', paper,
    source: 'PDF 导入 · 归档卷.pdf', sourceDocId: 'archive-doc-1', sourcePage: 1,
  }]);
  const draftId = added.ids[0];
  faults.put = (table, row) => table === 'question' && row.paperKey === 'archive-retry-paper' && row.paperId;
  const approved = await approveWithConfirm(draftId);
  faults.put = null;
  assert.equal(approved.ok, true);
  assert.ok(approved.archivePending, '归档失败必须在结果中明确返回 archivePending');
  assert.equal(approved.archivePending.key, 'archive-retry-paper');
  assert.match(approved.archivePending.lastError, /模拟写入故障/);
  const question = await bank.get(approved.questionId);
  assert.ok(question, '正式题仍然已经入库');
  assert.equal(question.paperId ?? null, null, '归档挂接失败后题目不能带半套 paperId');
  const draftAfterFail = await proof.get(draftId);
  assert.equal(draftAfterFail.status, 'approved');
  assert.equal(draftAfterFail.archivePending?.key, 'archive-retry-paper');
  const archivesAfterFail = (await adapter.all('paperArchive')).filter((a) => a.key === 'archive-retry-paper' && !a.deleted);
  assert.equal(archivesAfterFail.length, 0, '归档挂接失败时新建的档案必须回滚，不能一边有一边没有');

  const repaired = await proof.retryPendingArchives();
  assert.equal(repaired.repaired, 1);
  assert.deepEqual(repaired.failed, []);
  const draftAfterRetry = await proof.get(draftId);
  assert.equal(draftAfterRetry.archivePending ?? null, null);
  const questionAfter = await bank.get(approved.questionId);
  const archives = (await adapter.all('paperArchive')).filter((a) => a.key === 'archive-retry-paper' && !a.deleted);
  assert.equal(archives.length, 1);
  assert.equal(questionAfter.paperId, archives[0].id);
  assert.deepEqual(archives[0].questionIds, [approved.questionId]);

  const again = await proof.retryPendingArchives();
  assert.equal(again.repaired, 0, '归档重试必须幂等，不重复挂接');
  assert.equal(
    (await adapter.all('paperArchive')).filter((a) => a.key === 'archive-retry-paper' && !a.deleted).length,
    1,
    '重复重试不能生成第二份档案',
  );
});

await test('C9 刷新校对页时会识别并重试 archivePending（不是只留在内存里）', () => {
  const screen = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
  assert.match(screen, /proof\.retryPendingArchives\(\)/, '校对页刷新时必须调用归档待补重试');
  assert.match(screen, /st\.archivePending/, '统计徽标必须显示归档待补数量');
  assert.match(screen, /res\.archivePending/, '审批成功但归档失败时必须给老师明确提示');
  assert.match(screen, /res\.indexPending/, '索引待补时必须给老师明确提示');
});

await test('C2/C3 审批中断后草稿被修改：拒绝误关联旧正式题（沿用已有流程）', async () => {
  const added = await proof.addDrafts([{ no: 'INTERRUPT-1', stem: '审批中断修改测试原题。', type: 'fill', subject: 'math', answer: '7' }]);
  const draftId = added.ids[0];
  let failStatus = true;
  faults.put = (table, row) => {
    if (table === 'draft' && row.id === draftId && row.status === 'approved' && failStatus) {
      failStatus = false;
      return true;
    }
    return false;
  };
  await assert.rejects(() => approveWithConfirm(draftId), /模拟写入故障/);
  faults.put = null;
  assert.equal((await proof.get(draftId)).status, 'pending');
  await proof.update(draftId, { stem: '审批中断后老师修改了题干。' });
  await assert.rejects(
    () => approveWithConfirm(draftId),
    (error) => error.code === 'E_APPROVAL_CONFLICT',
  );
  assert.equal((await adapter.all('question')).filter((q) => q.proofDraftId === draftId).length, 1);
});

console.log(`\n通过 ${passed} 项，失败 ${failed} 项\n`);
if (failed) process.exitCode = 1;
