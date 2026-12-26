// P0-1 入库闸门 + P1-1 原页证据：纯函数回归
import assert from 'node:assert/strict';
import {
  evaluateApproval, sourceKindOf, sourceRefOf, riskScoreOf, forcedApproval,
} from '../src/modules/proof/approval.js';
import { parseBatchAnswerText, matchPendingBatchAnswers } from '../src/modules/proof/batch-answers.js';
import { readFileSync } from 'node:fs';

const proofModuleSource = readFileSync(new URL('../src/modules/proof/index.js', import.meta.url), 'utf8');
const approvalStart = proofModuleSource.indexOf('export async function approve(');
const approvalEnd = proofModuleSource.indexOf('export async function dedupePending', approvalStart);
const approvalSource = proofModuleSource.slice(approvalStart, approvalEnd);
for (const field of [
  'stemImages', 'optionImages', 'formulaImages', 'formulaLatex', 'regions',
  'figureConflict', 'figureConflictDetails', 'formulaPending', 'imagePending',
  'mathFailed', 'confidence', 'confidenceWhy', 'materialRole', 'part', 'sourceText',
]) {
  assert.ok(approvalSource.includes(field + ':'),
    '确认入库必须保留草稿字段：' + field);
}

const ok = (name) => console.log(`  ✓ ${name}`);
console.log('P0-1 入库闸门 / P1-1 原页证据');
ok('确认入库保留题干图、选项图、公式、版面区域、识别风险及材料子题字段');

// ---- 来源类型推断 ----
assert.equal(sourceKindOf({ source: 'PDF 导入 · 2025卷.pdf' }), 'pdf');
assert.equal(sourceKindOf({ source: 'PDF 图片识别 · scan.pdf' }), 'image');
assert.equal(sourceKindOf({ source: '图片导入 · p1.png' }), 'image');
assert.equal(sourceKindOf({ source: 'Word 导入 · a.docx' }), 'docx');
assert.equal(sourceKindOf({ source: 'Markdown 导入 · a.md' }), 'md');
assert.equal(sourceKindOf({ sourceKind: 'json', source: '' }), 'json');
assert.equal(sourceKindOf({ source: '粘贴导入' }), 'paste');
assert.equal(sourceKindOf({}), 'paste');
ok('来源类型推断 8 种');

// ---- 硬阻断：PDF/图片连原件凭证都没有 ----
const noEvidence = evaluateApproval({ source: 'PDF 导入 · x.pdf', stem: '1. 已知 x=2，求 x 的值。', no: '1' });
assert.equal(noEvidence.sourceKind, 'pdf');
assert.equal(noEvidence.sourceOk, false);
assert.ok(noEvidence.blockers.some((b) => b.code === 'SOURCE_MISSING'), '无凭证 PDF 必须硬阻断');
assert.equal(noEvidence.needsConfirm, true);
ok('无凭证 PDF → SOURCE_MISSING 硬阻断');

const noEvidenceImg = evaluateApproval({ source: '图片导入 · p.png', stem: '2. 求 1+1 的值。', no: '2' });
assert.ok(noEvidenceImg.blockers.some((b) => b.code === 'SOURCE_MISSING'), '无凭证图片必须硬阻断');
ok('无凭证图片 → SOURCE_MISSING 硬阻断');

// ---- 不误伤：文字层 PDF 有 sourceDocId，可回指 → 不硬拦 ----
const pdfText = evaluateApproval({
  source: 'PDF 导入 · x.pdf', sourceDocId: 'doc-123', page: 1, no: '1',
  stem: '3. 已知集合 A={1,2}，B={2,3}，求 A∩B。',
});
assert.equal(pdfText.blockers.length, 0, '有 sourceDocId 的文字层 PDF 不该硬拦');
assert.equal(pdfText.sourceOk, true);
assert.ok(pdfText.warnings.some((w) => w.code === 'SOURCE_INCOMPLETE'), '缺预切图应软提醒');
ok('文字层 PDF 有原件 → 不硬拦，只软提醒缺预切图');

// ---- 不误伤：图片题有 data 原图 ----
const imgWithData = evaluateApproval({
  source: '图片导入 · p.png', images: ['data:image/png;base64,AAA'], no: '1',
  stem: '4. 圆的面积公式是什么？',
});
assert.equal(imgWithData.blockers.length, 0, '有原图的图片题不该硬拦');
assert.equal(imgWithData.sourceOk, true);
ok('图片题有 data 原图 → 不硬拦');

// ---- paste / JSON / Word / MD：不误拦 ----
for (const [source, kind] of [
  ['粘贴导入', 'paste'], ['JSON 题卡导入', 'json'],
  ['Word 导入 · a.docx', 'docx'], ['Markdown 导入 · a.md', 'md'],
]) {
  const r = evaluateApproval({ source, stem: '5. 这是一道纯文本题，题干够长。', no: '5' });
  assert.equal(r.sourceKind, kind, `${source} 应识别为 ${kind}`);
  assert.equal(r.blockers.length, 0, `${kind} 不该被原页证据闸门拦住`);
}
ok('paste / JSON / Word / MD 全部不误拦');

// ---- 软提醒：公式未闭合 / mathFailed / 串题；低置信和缺题号只进风险分 ----
const suspicious = evaluateApproval({
  source: '粘贴导入', no: '', confidence: 40, mathFailed: 2,
  stem: '已知 $x^2+1 求（3.本小题）值，选项混进来了，',
});
const codes = suspicious.warnings.map((w) => w.code);
for (const c of ['FORMULA_UNCLOSED', 'MATH_FAILED', 'CROSS_QUESTION']) {
  assert.ok(codes.includes(c), `应给出 ${c} 软提醒`);
}
assert.ok(codes.includes('LOW_CONFIDENCE'), '低置信度必须进入人工确认闸门');
assert.ok(!codes.includes('NO_NUMBER'), '缺题号仍只影响风险排序');
assert.equal(suspicious.blockers.length, 0, '低置信是软提醒，不应硬阻断');
assert.equal(suspicious.needsConfirm, true);
ok('低置信度 → 必须人工二次确认；缺题号仍只排序');

const mediaPending = evaluateApproval({
  source: 'Word 导入', no: '8', formulaPending: true, imagePending: true,
  stem: '一道题干长度足够的测试题，图形和公式需要人工确认。',
});
const mediaCodes = mediaPending.warnings.map((w) => w.code);
assert.ok(mediaCodes.includes('FORMULA_IMAGE_PENDING'));
assert.ok(mediaCodes.includes('IMAGE_PENDING'));
assert.ok(mediaPending.riskScore >= 35);
ok('保留公式图/不可显示题图 → 单题软提醒并提高风险排序');

// ---- 风险分：blocker 100、公式/图像 30~35、串题 25、缺原页 40、低置信 20、标疑 15 ----
assert.ok(riskScoreOf(noEvidence) >= 100, '硬阻断至少 100 分');
assert.ok(riskScoreOf(pdfText) >= 40, '缺预切图应加 40 分');
assert.ok(suspicious.riskScore >= 75, `疑点题风险分应较高，实际 ${suspicious.riskScore}`);
assert.equal(riskScoreOf({ source: '粘贴导入', stem: '6. 一道干净的题目。', no: '6' }), 0);
ok('风险分按权重累加');

// ---- sourceRef 结构 ----
const ref = sourceRefOf({ source: 'PDF 导入 · a.pdf', sourceDocId: 'doc-1', page: 2, pageEnd: 3, bbox: [1, 2, 3, 4], sourceCrop: '' });
assert.deepEqual(ref.sourceKind, 'pdf');
assert.equal(ref.page, 2);
assert.equal(ref.pageEnd, 3);
assert.deepEqual(ref.bbox, [1, 2, 3, 4]);
assert.equal(ref.complete, true);
ok('sourceRef 结构完整');

const locationPending = evaluateApproval({
  source: 'Word 导入 · 原卷.docx', sourceDocId: 'doc-word-1',
  sourceMappingStatus: 'pending', stem: '一道有原件但尚未定位的测试题。', no: '12',
});
assert.ok(locationPending.warnings.some((w) => w.code === 'SOURCE_LOCATION_PENDING'));
assert.equal(locationPending.approval.sourceMappingState, 'pending');
assert.equal(locationPending.blockers.length, 0, '原件存在但未定位应提醒，不应误报缺原件硬阻断');
const locationConfirmed = evaluateApproval({
  source: 'Word 导入 · 原卷.docx', sourceDocId: 'doc-word-1',
  sourceMappingStatus: 'teacher-confirmed', sourcePage: 2,
  stem: '一道已经人工定位的测试题。', no: '13',
});
assert.ok(!locationConfirmed.warnings.some((w) => w.code === 'SOURCE_LOCATION_PENDING'));
assert.equal(locationConfirmed.approval.sourceMappingState, 'confirmed');
const locationAutomatic = evaluateApproval({
  source: 'PDF 导入 · 原卷.pdf', sourceDocId: 'doc-pdf-1',
  sourceCrop: 'data:image/png;base64,AA==', stem: '一道自动切图但未人工确认的测试题。', no: '14',
});
assert.ok(locationAutomatic.warnings.some((w) => w.code === 'SOURCE_LOCATION_REVIEW'));
assert.equal(locationAutomatic.approval.sourceMappingState, 'automatic');
ok('原件已存但待定位、自动定位待核对、老师已确认 → 审批提醒分别处理');

// ---- 强制入库必须填原因 ----
const verdict = evaluateApproval({ source: '粘贴导入', no: '7', stem: '7. 一道题干够长的题。' });
assert.throws(() => forcedApproval(verdict.approval, ''), (e) => e.code === 'E_REASON_REQUIRED');
const forced = forcedApproval(verdict.approval, '老师确认原题就没有题号');
assert.equal(forced.forced, true);
assert.equal(forced.reason, '老师确认原题就没有题号');
ok('强制入库必须填原因');



// ---- 手动批量答案：重复题号绝不跨批次误写 ----
const parsedAnswers = parseBatchAnswerText('1 A\n2 B\n');
assert.equal(parsedAnswers.get('1'), 'A');
const answerPlan = matchPendingBatchAnswers(parsedAnswers, [
  { id: 'a1', no: '1', batchId: 'paper-a' },
  { id: 'a2', no: '1', batchId: 'paper-b' },
  { id: 'a3', no: '2', batchId: 'paper-a' },
]);
assert.deepEqual(answerPlan.matched.map((x) => x.draft.id), ['a3']);
assert.deepEqual(answerPlan.ambiguous.map((x) => x.no), ['1']);
assert.deepEqual(answerPlan.unmatched, []);
ok('重复题号跨批次 → 标记歧义并跳过；唯一题号才写入');

const lowByFields = evaluateApproval({
  source: '粘贴导入', no: '1', type: 'choice', confidence: 99,
  stem: '求 x。', options: [],
});
assert.ok(lowByFields.warnings.some((w) => w.code === 'LOW_CONFIDENCE'),
  '识别器分数高不能掩盖选择题缺选项');
assert.equal(lowByFields.needsConfirm, true);
ok('字段完整度低 → 即使识别器分数高也必须人工确认');

const fullStemNoOptions = evaluateApproval({
  source: '粘贴导入', no: '2', type: 'choice', confidence: 100,
  stem: '已知函数 f(x)=x²+1，求 f(2) 的值。', options: [],
});
assert.ok(fullStemNoOptions.warnings.some((w) => w.code === 'CHOICE_OPTIONS_MISSING'),
  '题干完整时缺少选择题选项也必须独立触发确认');
assert.equal(fullStemNoOptions.needsConfirm, true);
ok('完整题干 + 完全缺少选项 → 不得因综合分恰好为70而绕过确认');

const numericDrift = evaluateApproval({
  source: '粘贴导入', no: '9',
  stem: '已知一个数，求它的值。',
  sourceText: '第 9 题（14 分）：已知 12、24、36、48 四个数，求它们的平均数。',
});
assert.ok(!numericDrift.warnings.some((w) => w.code === 'CONTENT_AUDIT'),
  '原文数字漂移可能混入题号/分值，不能单凭数字数量拦截入库');

const formulaRisk = evaluateApproval({
  source: '粘贴导入', no: '10', stem: '求\\left( x+1 的值。',
});
assert.ok(formulaRisk.warnings.some((w) => w.code === 'CONTENT_AUDIT'),
  '明确的公式异常必须进入人工确认闸门');
assert.equal(formulaRisk.needsConfirm, true);
ok('明确公式异常 → 必须对照原卷确认后才能入库');

const answerPending = evaluateApproval({
  source: '粘贴导入', no: '11', type: 'fill', stem: '求函数的定义域。', answer: '',
});
assert.ok(!answerPending.warnings.some((w) => w.code === 'LOW_CONFIDENCE'),
  '答案可能后续单独导入，缺答案不能伪装成识别置信度为零');
ok('答案待补 → 不伪装成低识别置信度');

console.log('全部通过');
