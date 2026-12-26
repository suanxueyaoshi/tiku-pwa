// 草稿确认入库 → 正式题库回读：使用真实模块与内存数据仓库，不用静态源码断言。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import { normalizeOptionImages } from '../src/modules/render/image-list.js';

let failDraftWriteForId = '';
let failApprovalStatusWriteForId = '';
const adapter = createMemoryAdapter();
const adapterPut = adapter.put.bind(adapter);
adapter.put = async (table, row) => {
  if (table === 'draft' && row.id === failApprovalStatusWriteForId && row.status === 'approved') {
    failApprovalStatusWriteForId = '';
    throw new Error('模拟正式题写入成功后，草稿状态更新失败');
  }
  if (table === 'draft' && row.id === failDraftWriteForId && row.materialId) {
    failDraftWriteForId = '';
    throw new Error('模拟第二道小题关联失败');
  }
  return adapterPut(table, row);
};
await data.open({ adapter });
const userId = 'approve-roundtrip-teacher';
await data.put('user', { id: userId, role: 'teacher', name: '回读测试老师', status: 'active' });
await data.put('settings', {
  id: 'session', userId, role: 'teacher',
  expiresAt: Date.now() + 60 * 60 * 1000,
});
assert.equal((await auth.session())?.user?.id, userId);
await data.put('material', {
  id: 'material-fixture-1', kind: 'text', title: '回读测试材料',
  body: '用于验证材料小题引用的测试材料正文。',
});

async function approveWithWarningConfirmation(id) {
  try {
    return await proof.approve(id, {}, { force: true });
  } catch (error) {
    if (error.code !== 'E_APPROVAL_CONFIRM') throw error;
    return proof.approve(id, {}, {
      force: true,
      approval: { ...error.approval, confirmed: true, forced: false, reason: '' },
    });
  }
}

const draftId = 'approve-roundtrip-draft';
const optionImages = [{ option: 'A', images: ['data:image/png;base64,T1BUSU9O'] }];
const fixture = {
  id: draftId,
  no: 'R-01',
  stem: '回读测试：已知函数 f(x)=x²+1，求 f(2) 的值。',
  options: ['A. 3', 'B. 5'],
  answer: 'B',
  solution: '代入 x=2，得到 5。',
  type: 'choice',
  subject: 'math',
  status: 'pending',
  createdBy: userId,
  images: ['data:image/png;base64,SU1BR0U='],
  stemImages: ['data:image/png;base64,U1RFTQ=='],
  optionImages,
  formulaImages: ['data:image/png;base64,Rk9STVVMQQ=='],
  formulaLatex: ['f(x)=x^2+1'],
  regions: [{ kind: 'diagram', image: 'data:image/png;base64,UkVHSU9O' }],
  tables: [{ rows: [['x', 'f(x)'], ['2', '5']] }],
  figureConflict: true,
  figureConflictDetails: [{ reason: 'fixture-conflict' }],
  formulaPending: true,
  imagePending: true,
  mathFailed: 1,
  confidence: 82,
  confidenceWhy: ['fixture-confidence'],
  materialId: 'material-fixture-1',
  materialRole: 'child',
  part: '(1)',
  blankNo: 1,
  sourceText: '原卷完整文字：回读测试原文。',
  sourceDocId: 'source-doc-fixture-1',
  sourceFileName: '回读测试原卷.pdf',
  source_file: '回读测试原卷.pdf',
  sourceCrop: 'data:image/png;base64,U09VUkNF',
  sourceCropPage: 3,
  sourceCropVersion: 2,
  sourcePage: 3,
  sourcePages: [3, 4],
  sourceMappingStatus: 'pending',
  bbox: [10, 20, 30, 40],
  page: 3,
  pageEnd: 4,
  batchId: 'batch-fixture-1',
};
const added = await proof.addDrafts([fixture]);
assert.equal(added.created, 1);
const actualDraftId = added.ids[0];
const draftBefore = await proof.get(actualDraftId);
assert.equal(draftBefore.sourceMappingStatus, 'pending', '录入草稿时必须保留待定位状态');
assert.equal(draftBefore.sourcePage, 3, '录入草稿时必须保留原卷页码锚点');
assert.deepEqual(draftBefore.sourcePages, [3, 4], '录入草稿时必须保留跨页锚点');

let approved;
try {
  approved = await proof.approve(actualDraftId, {}, { force: true });
} catch (error) {
  if (error.code !== 'E_APPROVAL_CONFIRM') throw error;
  approved = await proof.approve(actualDraftId, {}, {
    force: true,
    approval: { ...error.approval, confirmed: true, forced: false, reason: '' },
  });
}
assert.equal(approved.ok, true);
const saved = await bank.get(approved.questionId);
assert.ok(saved, '正式题库必须能按 ID 回读到刚入库的题目');

for (const field of [
  'images', 'stemImages', 'formulaImages', 'formulaLatex', 'regions', 'tables',
  'figureConflict', 'figureConflictDetails', 'formulaPending', 'imagePending',
  'mathFailed', 'confidence', 'confidenceWhy', 'materialId', 'materialRole',
  'part', 'blankNo', 'sourceText', 'sourceDocId', 'sourceFileName', 'source_file',
  'sourceCrop', 'sourceCropPage', 'sourceCropVersion', 'sourcePage', 'sourcePages',
  'sourceMappingStatus', 'bbox', 'page', 'pageEnd', 'batchId',
]) {
  assert.deepEqual(saved[field], fixture[field], `入库回读字段丢失或改变：${field}`);
}
assert.deepEqual(saved.optionImages, normalizeOptionImages(optionImages));
const copiedQuestion = await bank.copyQuestion(saved.id);
assert.equal(copiedQuestion.proofDraftId, undefined, '复制题目必须清除原草稿的唯一标记');
assert.equal(copiedQuestion.proofDraftFingerprint, undefined, '复制题目不能继承原草稿内容校验值');
assert.equal(saved.parts?.[0]?.answer, fixture.answer);
assert.equal(saved.parts?.[0]?.solution, fixture.solution);

const draftAfter = await proof.get(actualDraftId);
assert.equal(draftAfter.status, 'approved');
assert.equal(draftAfter.questionId, saved.id);

// 故障恢复：正式题已经保存，但草稿状态写入失败；重试必须找回原题，不能再生成一题。
const retryAdded = await proof.addDrafts([{
  no: 'R-IDEMPOTENT',
  stem: '审批中断恢复测试：求 9+8 的值。',
  answer: '17',
  type: 'fill',
  subject: 'math',
}]);
assert.equal(retryAdded.created, 1);
const retryDraftId = retryAdded.ids[0];
failApprovalStatusWriteForId = retryDraftId;
await assert.rejects(
  approveWithWarningConfirmation(retryDraftId),
  /模拟正式题写入成功后，草稿状态更新失败/,
);
const interruptedDraft = await proof.get(retryDraftId);
assert.equal(interruptedDraft.status, 'pending', '模拟故障后草稿应仍待处理');
const savedByMarker = await data.byIndex('question', 'proofDraftId', retryDraftId, 2);
assert.equal(savedByMarker.length, 1, '故障点之前正式题必须已经保存且只有一份');
// 中断期间若老师改了草稿，不能把旧内容的正式题错误地关联到新内容。
await proof.update(retryDraftId, { stem: '中断后老师修改了题干：求 9+9。' });
await assert.rejects(
  approveWithWarningConfirmation(retryDraftId),
  (error) => error.code === 'E_APPROVAL_CONFLICT',
  '内容变化后必须停止自动恢复，不能误标为已入库',
);
assert.equal((await proof.get(retryDraftId)).status, 'pending');
assert.equal(
  (await adapter.all('question')).filter((row) => row.proofDraftId === retryDraftId).length,
  1,
  '草稿修改后仍保留原正式题，不能自动生成第二题',
);
// 即使题干改回原文，修改历史已经变化，也必须停下来核对，不能悄悄丢掉新的纠错记录。
await proof.update(retryDraftId, { stem: '审批中断恢复测试：求 9+8 的值。' });
await assert.rejects(
  approveWithWarningConfirmation(retryDraftId),
  (error) => error.code === 'E_APPROVAL_CONFLICT',
  '题干改回原文但纠错历史已变化，仍需人工核对',
);
assert.equal((await proof.get(retryDraftId)).status, 'pending');

// 全新且未改动的草稿用于验证正常恢复路径。
const cleanRetryAdded = await proof.addDrafts([{
  no: 'R-IDEMPOTENT-CLEAN',
  stem: '审批中断恢复测试：求 5+6 的值。',
  answer: '11',
  type: 'fill',
  subject: 'math',
}]);
assert.equal(cleanRetryAdded.created, 1);
const cleanRetryDraftId = cleanRetryAdded.ids[0];
failApprovalStatusWriteForId = cleanRetryDraftId;
await assert.rejects(
  approveWithWarningConfirmation(cleanRetryDraftId),
  /模拟正式题写入成功后，草稿状态更新失败/,
);
const cleanSavedByMarker = await data.byIndex('question', 'proofDraftId', cleanRetryDraftId, 2);
assert.equal(cleanSavedByMarker.length, 1);
const recoveredApproval = await approveWithWarningConfirmation(cleanRetryDraftId);
assert.equal(recoveredApproval.recovered, true, '未修改的草稿重试应找回原题');
assert.equal(recoveredApproval.questionId, cleanSavedByMarker[0].id);
assert.equal((await proof.get(cleanRetryDraftId)).status, 'approved');
assert.equal(
  (await adapter.all('question')).filter((row) => row.proofDraftId === cleanRetryDraftId).length,
  1,
  '未修改草稿恢复后仍只能有一道正式题',
);
await assert.rejects(
  data.put('question', {
    id: 'duplicate-proof-marker-fixture',
    proofDraftId: retryDraftId,
    stem: '不能重复绑定同一草稿',
    parts: [],
    type: 'fill',
  }),
  /同一录题草稿已经对应正式题目/,
  '数据层必须拒绝同一草稿再次绑定另一道正式题',
);

// 索引查询也必须遵守私有题目隔离，不能因恢复查询泄露其他老师的记录。
const privateMarker = 'private-marker-from-another-teacher';
await data.put('question', {
  id: 'private-marker-question',
  proofDraftId: privateMarker,
  stem: '私有记录隔离测试',
  parts: [],
  type: 'fill',
});
data.setActor({ id: 'different-teacher', role: 'teacher' });
assert.deepEqual(await data.byIndex('question', 'proofDraftId', privateMarker, 2), []);
data.setActor({ id: userId, role: 'teacher' });

// 通过正式“合并为材料题”流程建立 lead/child，并分别入库回读。
const materialDrafts = await proof.addDrafts([
  {
    no: 'R-04', stem: '材料题导入测试：阅读下面材料。',
    type: 'fill', subject: 'math', source: '粘贴导入',
  },
  {
    no: 'R-05', stem: '根据材料，求 6+7 的值。',
    type: 'fill', subject: 'math', source: '粘贴导入', answer: '13',
  },
]);
assert.equal(materialDrafts.created, 2);
const materialGroup = await proof.groupAsMaterial(materialDrafts.ids[0], {
  count: 2,
  body: '测试材料正文：这是供两道小题共同使用的材料。',
  title: '回读测试材料',
});
const materialRecord = await data.get('material', materialGroup.materialId);
assert.equal(materialRecord.body, '测试材料正文：这是供两道小题共同使用的材料。');
const groupedDrafts = await Promise.all(materialDrafts.ids.map((id) => proof.get(id)));
assert.deepEqual(groupedDrafts.map((row) => row.materialRole), ['lead', 'child']);
assert.deepEqual(groupedDrafts.map((row) => row.blankNo), [1, 2]);
for (let i = 0; i < materialDrafts.ids.length; i++) {
  let result;
  try {
    result = await proof.approve(materialDrafts.ids[i], {}, { force: true });
  } catch (error) {
    if (error.code !== 'E_APPROVAL_CONFIRM') throw error;
    result = await proof.approve(materialDrafts.ids[i], {}, {
      force: true,
      approval: { ...error.approval, confirmed: true, forced: false, reason: '' },
    });
  }
  const question = await bank.get(result.questionId);
  assert.equal(question.materialId, materialGroup.materialId);
  assert.equal(question.materialRole, i === 0 ? 'lead' : 'child');
  assert.equal(question.blankNo, i + 1);
}
assert.equal((await data.get('material', materialGroup.materialId)).body, materialRecord.body,
  '两道小题入库后，共享材料记录仍应存在');

// 材料组关联中途失败：必须恢复所有草稿原状，并清理刚创建的材料记录。
const rollbackDrafts = await proof.addDrafts([
  { no: 'R-06', stem: '材料组回滚测试：材料说明。', type: 'fill', subject: 'math' },
  { no: 'R-07', stem: '材料组回滚测试：根据材料作答。', type: 'fill', subject: 'math' },
]);
assert.equal(rollbackDrafts.created, 2);
const rollbackMaterialCount = (await adapter.all('material')).length;
const pendingForRollback = await proof.list({ status: 'pending' });
const rollbackStart = pendingForRollback.findIndex((row) => row.id === rollbackDrafts.ids[0]);
assert.ok(rollbackStart >= 0 && pendingForRollback[rollbackStart + 1]?.id,
  '失败回滚测试必须能读取到连续的两道测试草稿');
const rollbackGroupIds = pendingForRollback.slice(rollbackStart, rollbackStart + 2).map((row) => row.id);
failDraftWriteForId = rollbackGroupIds[1];
await assert.rejects(
  proof.groupAsMaterial(rollbackGroupIds[0], {
    count: 2, body: '这条材料记录应在失败后清理。', title: '失败回滚测试',
  }),
  /模拟第二道小题关联失败/,
);
assert.deepEqual(new Set(rollbackGroupIds), new Set(rollbackDrafts.ids),
  '回滚测试选中的两道草稿必须正好是本次新建的测试草稿');
for (const id of rollbackGroupIds) {
  const restored = await proof.get(id);
  assert.equal(restored.materialId ?? null, null, '失败后草稿不能残留半组材料关系');
  assert.equal(restored.materialRole ?? null, null);
  assert.equal(restored.blankNo ?? null, null);
}
assert.equal((await adapter.all('material')).length, rollbackMaterialCount,
  '失败后不能留下孤立材料记录');

// 重导同一道题但来源文件变了：旧文件的人工定位不能跟到新文件上。
const oldSourceQuestion = {
  no: 'R-02',
  stem: '重导来源切换测试：求 2+3。',
  type: 'fill',
  subject: 'math',
  sourceDocId: 'old-source-doc',
  sourceFileName: '旧原卷.pdf',
  page: 7,
  pageEnd: 8,
  sourceCrop: 'data:image/png;base64,T0xEU09VUkNF',
  sourceCropPage: 7,
  sourceCropVersion: 1,
  sourcePage: 7,
  sourcePages: [7, 8],
  sourceMappingStatus: 'teacher-confirmed',
  bbox: [1, 2, 30, 40],
};
const firstImport = await proof.addDrafts([oldSourceQuestion]);
assert.equal(firstImport.created, 1);
const newSourceImport = {
  ...oldSourceQuestion,
  sourceDocId: 'new-source-doc',
  sourceFileName: '新原卷.pdf',
  sourceCrop: '',
  sourceCropPage: null,
  sourcePage: null,
  sourcePages: [],
  sourceMappingStatus: '',
  bbox: null,
};
delete newSourceImport.page;
delete newSourceImport.pageEnd;
const refreshedImport = await proof.addDrafts([newSourceImport]);
assert.equal(refreshedImport.refreshed, 1);
const refreshedDraft = (await proof.list({ status: 'pending' })).find((row) => row.no === 'R-02');
assert.ok(refreshedDraft, '重新导入后原草稿仍应存在');
assert.equal(refreshedDraft.sourceDocId, 'new-source-doc');
assert.equal(refreshedDraft.sourceFileName, '新原卷.pdf');
assert.equal(refreshedDraft.sourceCrop, '', '不能把旧原卷切图挂到新原卷');
assert.equal(refreshedDraft.sourcePage, null, '不能把旧原卷页码带到新原卷');
assert.equal(refreshedDraft.page, null, '不能把旧原卷页范围带到新原卷');
assert.equal(refreshedDraft.pageEnd, null, '不能把旧原卷结束页带到新原卷');
assert.deepEqual(refreshedDraft.sourcePages, [], '不能把旧原卷跨页范围带到新原卷');
assert.equal(refreshedDraft.sourceMappingStatus, 'pending', '新原卷必须重新定位确认');
assert.equal(refreshedDraft.bbox, null, '不能把旧原卷版面框带到新原卷');

// 同一份原卷重导但没有生成新切图时，保留老师已确认的原件定位。
const sameSourceQuestion = {
  ...oldSourceQuestion,
  no: 'R-03',
  stem: '同一原卷定位保留测试：求 4+5。',
  sourceDocId: 'same-source-doc',
  sourceFileName: '同一原卷.pdf',
};
await proof.addDrafts([sameSourceQuestion]);
await proof.addDrafts([{
  ...sameSourceQuestion,
  sourceCrop: '',
  sourceCropPage: null,
  sourcePage: null,
  sourcePages: [],
  sourceMappingStatus: '',
  bbox: null,
}]);
const sameSourceDraft = (await proof.list({ status: 'pending' })).find((row) => row.no === 'R-03');
assert.equal(sameSourceDraft.sourceCrop, sameSourceQuestion.sourceCrop);
assert.equal(sameSourceDraft.sourceMappingStatus, 'teacher-confirmed');
assert.equal(sameSourceDraft.sourcePage, sameSourceQuestion.sourcePage);
assert.deepEqual(sameSourceDraft.sourcePages, sameSourceQuestion.sourcePages);
assert.deepEqual(sameSourceDraft.bbox, sameSourceQuestion.bbox);

console.log('✓ 草稿 approve → bank.get 真实回读成功');
console.log('✓ 题干图、选项图、公式图/LaTeX、区域图、表格、识别风险字段均保留');
console.log('✓ 材料小题身份、原件文件/页码/切图/版本、跨页信息均保留');
console.log('✓ 答案与解析写入正式题目第一小问');
