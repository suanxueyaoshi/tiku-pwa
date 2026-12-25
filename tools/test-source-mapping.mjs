import assert from 'node:assert/strict';
import { sourceMappingOf, mergeSourceMapping, splitSourceMapping } from '../src/modules/proof/source-mapping.js';

assert.deepEqual(sourceMappingOf({}), { state: 'missing', label: '缺少原始文件' });
assert.deepEqual(sourceMappingOf({ sourceDocId: 'doc-1' }), { state: 'pending', label: '原件已存 · 待定位' });
assert.deepEqual(sourceMappingOf({ sourceDocId: 'doc-1', sourceCrop: 'data:image/png;base64,AA==' }), {
  state: 'automatic', label: '自动定位 · 请核对',
});
assert.deepEqual(sourceMappingOf({
  sourceDocId: 'doc-1', sourceCrop: 'data:image/png;base64,AA==', sourceMappingStatus: 'teacher-confirmed',
}), { state: 'confirmed', label: '老师已确认位置' });
assert.deepEqual(sourceMappingOf({
  sourceRef: { present: true },
}), { state: 'pending', label: '原件已存 · 待定位' });
assert.deepEqual(sourceMappingOf({
  sourceDocId: 'mixed-source', sourceCrop: 'data:image/png;base64,AA==', sourceMappingStatus: 'pending',
}), { state: 'pending', label: '原件已存 · 待定位' });

assert.deepEqual(sourceMappingOf({
  sourceDocId: 'word-1', sourcePage: 3, sourceMappingStatus: 'teacher-confirmed',
}), { state: 'confirmed', label: '老师已确认位置' });

assert.deepEqual(sourceMappingOf({
  sourceDocId: 'word-2', sourcePages: [2, 3], sourceMappingStatus: 'teacher-confirmed',
}), { state: 'confirmed', label: '老师已确认位置' });

console.log('✓ source mapping states: missing / pending / automatic / confirmed');
