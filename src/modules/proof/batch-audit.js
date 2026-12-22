// 批次审计：只核对逐题审批后的记录，不提供批量入库入口。
import { paperIntegrity } from './integrity.js';

export function auditBatch(drafts = [], { bankQuestionIds = [] } = {}) {
  const active = drafts.filter((d) => d.status !== 'rejected');
  const pending = active.filter((d) => d.status === 'pending');
  const approved = active.filter((d) => d.status === 'approved');
  const rejected = drafts.filter((d) => d.status === 'rejected');
  const blockers = [];
  const reviews = [];
  const notes = [];
  if (pending.length) blockers.push({ code: 'PENDING', msg: `还有 ${pending.length} 道题尚未逐题处理` });
  const pi = paperIntegrity(active);
  for (const issue of pi.issues) {
    if (issue.code === 'COVERAGE_NA') reviews.push({ code: issue.code, msg: '缺少可靠的原卷题号真值，无法自动证明无漏题；必须人工对照原卷逐题点数。' });
    else blockers.push({ code: issue.code, msg: issue.msg, id: issue.id ?? null });
  }
  const bankIds = new Set(bankQuestionIds);
  for (const d of approved) {
    const no = d.no || '?';
    if (!d.questionId) blockers.push({ code: 'QUESTION_LINK_MISSING', id: d.id, msg: `第${no}题标记已入库，但缺少题库 questionId` });
    else if (!bankIds.has(d.questionId)) blockers.push({ code: 'QUESTION_NOT_FOUND', id: d.id, msg: `第${no}题关联的题库记录不存在或当前不可读取` });
    const approval = d.approval;
    if (!approval || typeof approval !== 'object') reviews.push({ code: 'APPROVAL_RECEIPT_MISSING', id: d.id, msg: `第${no}题缺少审批回执，需人工复核历史入库记录` });
    else {
      if (Array.isArray(approval.blockers) && approval.blockers.length) blockers.push({ code: 'APPROVAL_BLOCKER_RECORDED', id: d.id, msg: `第${no}题审批回执记录了硬阻断项：${approval.blockers.join('、')}` });
      if (Array.isArray(approval.warnings) && approval.warnings.length && !approval.confirmedAt) blockers.push({ code: 'APPROVAL_CONFIRMATION_MISSING', id: d.id, msg: `第${no}题存在风险提醒，但缺少老师二次确认时间` });
    }
    const hasOriginalReference = Boolean(
      (typeof d.sourceCrop === 'string' && d.sourceCrop.startsWith('data:image/'))
      || (Array.isArray(d.images) && d.images.some((x) => typeof x === 'string' && x.startsWith('data:image/')))
      || String(d.sourceDocId ?? '').trim()
    );
    reviews.push({ code: hasOriginalReference ? 'SOURCE_PAGE_UNVERIFIED' : 'SOURCE_REFERENCE_MISSING', id: d.id,
      msg: hasOriginalReference ? `第${no}题仅有来源引用字段；原件文件是否可打开、页码/裁图是否对应，尚未由本页验证` : `第${no}题没有可识别的原件引用，需人工核对来源` });
    if (!String(d.answer ?? '').trim()) blockers.push({ code: 'ANSWER_MISSING', id: d.id, msg: `第${no}题答案为空` });
    else reviews.push({ code: 'ANSWER_SOURCE_UNVERIFIED', id: d.id, msg: `第${no}题虽有答案文本，但没有可验证的答案来源凭证；需老师对照答案页核验` });
  }
  if (rejected.length) notes.push(`${rejected.length} 道已跳过题不参与本批次题号完整性统计`);
  return { active, pending, approved, rejected, blockers, reviews, notes, integrity: pi, auditable: blockers.length === 0 && reviews.length === 0 };
}
