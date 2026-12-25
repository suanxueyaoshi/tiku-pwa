/**
 * 题目与原始文件之间的定位状态。
 * 只有老师亲自框选并确认后才标为 confirmed；自动切图只是候选，不能冒充人工核验。
 */
export function sourceMappingOf(d = {}) {
  const hasSource = Boolean(d.sourceDocId || d.source_file || d.sourceRef?.present || d.sourceRef?.sourceDocId);
  const hasCrop = typeof d.sourceCrop === 'string' && d.sourceCrop.startsWith('data:');
  const hasPageAnchor = (Number.isInteger(Number(d.sourcePage)) && Number(d.sourcePage) > 0)
    || (Array.isArray(d.sourcePages) && d.sourcePages.some((page) => Number.isInteger(Number(page)) && Number(page) > 0));
  if (!hasSource && !hasCrop) return { state: 'missing', label: '缺少原始文件' };
  if (d.sourceMappingStatus === 'pending') return { state: 'pending', label: '原件已存 · 待定位' };
  if (d.sourceMappingStatus === 'teacher-confirmed' && (hasCrop || hasPageAnchor)) {
    return { state: 'confirmed', label: '老师已确认位置' };
  }
  if (hasCrop) return { state: 'automatic', label: '自动定位 · 请核对' };
  return { state: 'pending', label: '原件已存 · 待定位' };
}
