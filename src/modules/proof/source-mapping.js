const positiveIntegerOf = (value) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
};

/**
 * 题目与原始文件之间的定位状态。
 * 只有老师亲自框选并确认后才标为 confirmed；自动切图只是候选，不能冒充人工核验。
 */
export function sourceMappingOf(d = {}) {
  const hasSource = Boolean(d.sourceDocId || d.source_file || d.sourceRef?.present || d.sourceRef?.sourceDocId);
  const hasCrop = typeof d.sourceCrop === 'string' && d.sourceCrop.startsWith('data:');
  const hasPageAnchor = (Number.isInteger(Number(d.sourcePage)) && Number(d.sourcePage) > 0)
    || (Array.isArray(d.sourcePages) && d.sourcePages.some((page) => Number.isInteger(Number(page)) && Number(page) > 0));
  // 裁切图只是原件的一部分；没有完整原始文件凭证，不能冒充已具备原件对照能力。
  if (!hasSource) return { state: 'missing', label: '缺少原始文件' };
  if (d.sourceMappingStatus === 'pending') return { state: 'pending', label: '原件已存 · 待定位' };
  if (d.sourceMappingStatus === 'teacher-confirmed' && (hasCrop || hasPageAnchor)) {
    return { state: 'confirmed', label: '老师已确认位置' };
  }
  if (hasCrop) return { state: 'automatic', label: '自动定位 · 请核对' };
  return { state: 'pending', label: '原件已存 · 待定位' };
}


/**
 * 合并两道草稿的原件定位。只有两边都能证明来自同一份原件，才合并页码/裁切图；
 * 来源身份缺失也视为无法证明相同，宁可要求老师重新定位，不猜测。
 */
export function mergeSourceMapping(a = {}, b = {}) {
  const sourceA = String(a.sourceDocId || a.source_file || '').trim();
  const sourceB = String(b.sourceDocId || b.source_file || '').trim();
  const sameSource = Boolean(sourceA && sourceB && sourceA === sourceB);
  const primary = sourceA ? a : b;
  const pagesOf = (d) => [
    ...(Array.isArray(d.sourcePages) ? d.sourcePages : []),
    ...(d.sourcePage ? [d.sourcePage] : []),
    ...(d.page ? [d.page] : []),
    ...(d.pageEnd ? [d.pageEnd] : []),
  ].map(Number).filter((page) => Number.isInteger(page) && page > 0);
  const sourcePages = sameSource
    ? [...new Set([...pagesOf(a), ...pagesOf(b)])].sort((x, y) => x - y)
    : [];
  const hasAnchor = (d) => pagesOf(d).length > 0
    || (typeof d.sourceCrop === 'string' && d.sourceCrop.startsWith('data:'));
  const regionsOf = (d) => Array.isArray(d.regions) ? d.regions : [];
  const bboxOf = (d) => {
    const box = Array.isArray(d.bbox) ? d.bbox.map(Number) : [];
    return box.length === 4 && box.every(Number.isFinite) ? box : null;
  };
  const mapped = (d) => hasAnchor(d) && (
    d.sourceMappingStatus === 'teacher-confirmed'
    || (d.sourceMappingStatus !== 'pending'
      && typeof d.sourceCrop === 'string' && d.sourceCrop.startsWith('data:'))
  );
  const sourceMappingStatus = sameSource
    && a.sourceMappingStatus === 'teacher-confirmed'
    && b.sourceMappingStatus === 'teacher-confirmed'
    && hasAnchor(a) && hasAnchor(b)
      ? 'teacher-confirmed'
      : sameSource && mapped(a) && mapped(b) ? 'automatic' : 'pending';
  const sourceCrop = sameSource ? (a.sourceCrop || b.sourceCrop || '') : '';
  return {
    sourceDocId: sameSource ? (a.sourceDocId || b.sourceDocId || '') : (primary.sourceDocId || ''),
    source_file: sameSource ? (a.source_file || b.source_file || '') : (primary.source_file || ''),
    sourceFileName: sameSource ? (a.sourceFileName || b.sourceFileName || '') : (primary.sourceFileName || ''),
    sourcePage: sourcePages[0] ?? null,
    sourcePages,
    sourceMappingStatus,
    sourceCrop,
    sourceCropPage: sourceCrop ? positiveIntegerOf(a.sourceCrop ? a.sourceCropPage : b.sourceCropPage) : null,
    sourceCropVersion: sourceCrop ? positiveIntegerOf(a.sourceCrop ? a.sourceCropVersion : b.sourceCropVersion) : null,
    // 不同来源合并后，旧框选只代表其中一半，不能继续展示成整道题的定位。
    bbox: sameSource ? (a.sourceCrop ? bboxOf(a) : b.sourceCrop ? bboxOf(b) : (bboxOf(a) ?? bboxOf(b))) : null,
    regions: sameSource ? [...regionsOf(a), ...regionsOf(b)] : [...regionsOf(primary)],
  };
}

/** 拆题会改变题目覆盖的文字范围；原定位不再能证明对应任一新题，双方都退回待定位。 */
export function splitSourceMapping() {
  return {
    sourcePage: null,
    sourcePages: [],
    sourceMappingStatus: 'pending',
    sourceCrop: '',
    sourceCropPage: null,
    sourceCropVersion: null,
    bbox: null,
    regions: [],
  };
}


/** 构造正式题目入库时应保留的原件来源字段，避免确认入库后丢失定位。 */
export function sourceMappingForApproval(d = {}) {
  const bbox = Array.isArray(d.bbox) ? d.bbox.map(Number) : [];
  const validBbox = bbox.length === 4 && bbox.every(Number.isFinite) ? bbox : null;
  return {
    ...(d.sourceCrop ? {
      sourceCrop: d.sourceCrop,
      sourceCropPage: positiveIntegerOf(d.sourceCropPage ?? d.page),
      sourceFileName: d.sourceFileName ?? '',
      ...(Number.isInteger(Number(d.sourceCropVersion)) && Number(d.sourceCropVersion) > 0 ? { sourceCropVersion: Number(d.sourceCropVersion) } : {}),
    } : {}),
    // 人工确认的版面框也要随正式题保存（Word/文字层 PDF 没有切图时也能核对版面）。
    ...(validBbox ? { bbox: validBbox } : {}),
    sourceDocId: d.sourceDocId ?? '',
    source_file: d.sourceFileName || d.source_file || d.sourceDocId || '',
    ...(Number.isInteger(Number(d.sourcePage)) && Number(d.sourcePage) > 0 ? { sourcePage: Number(d.sourcePage) } : {}),
    ...(Array.isArray(d.sourcePages)
      ? { sourcePages: d.sourcePages.map(Number).filter((n) => Number.isInteger(n) && n > 0) }
      : {}),
    ...(d.sourceMappingStatus ? { sourceMappingStatus: d.sourceMappingStatus } : {}),
  };
}
