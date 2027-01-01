import assert from 'node:assert/strict';
import { sourceMappingOf, mergeSourceMapping, splitSourceMapping, sourceMappingForApproval } from '../src/modules/proof/source-mapping.js';

assert.deepEqual(sourceMappingOf({}), { state: 'missing', label: '缺少原始文件' });
assert.deepEqual(sourceMappingOf({ sourceCrop: 'data:image/png;base64,AA==' }), { state: 'missing', label: '缺少原始文件' });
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
  sourceDocId: 'word-pending', sourcePages: [2, 3], sourceMappingStatus: 'pending',
}), { state: 'pending', label: '原件已存 · 待定位' });

assert.deepEqual(sourceMappingOf({
  sourceDocId: 'word-2', sourcePages: [2, 3], sourceMappingStatus: 'teacher-confirmed',
}), { state: 'confirmed', label: '老师已确认位置' });


const sameSourceA = {
  sourceDocId: 'same-doc', sourcePage: 2, sourcePages: [2],
  sourceMappingStatus: 'teacher-confirmed',
};
const sameSourceB = {
  sourceDocId: 'same-doc', sourcePage: 3, sourcePages: [3],
  sourceMappingStatus: 'teacher-confirmed',
};
assert.deepEqual(mergeSourceMapping(sameSourceA, sameSourceB), {
  sourceDocId: 'same-doc', source_file: '', sourceFileName: '', sourcePage: 2, sourcePages: [2, 3],
  sourceMappingStatus: 'teacher-confirmed', sourceCrop: '', sourceCropPage: null, sourceCropVersion: null, bbox: null, regions: [],
});
assert.equal(mergeSourceMapping(
  { sourceDocId: 'doc-a', sourceCrop: 'data:image/png;base64,AA==', sourceMappingStatus: 'teacher-confirmed' },
  { sourceDocId: 'doc-b', sourceCrop: 'data:image/png;base64,BB==', sourceMappingStatus: 'teacher-confirmed' },
).sourceCrop, '');
assert.equal(mergeSourceMapping(
  { sourceDocId: 'doc-a', sourcePage: 1, sourceMappingStatus: 'teacher-confirmed' },
  { sourceDocId: 'doc-a', sourcePage: 2, sourceMappingStatus: 'pending' },
).sourceMappingStatus, 'pending');
assert.equal(mergeSourceMapping(
  { sourcePage: 1, sourceMappingStatus: 'teacher-confirmed' },
  { sourcePage: 2, sourceMappingStatus: 'teacher-confirmed' },
).sourceMappingStatus, 'pending');
assert.deepEqual(splitSourceMapping(), {
  sourcePage: null, sourcePages: [], sourceMappingStatus: 'pending',
  sourceCrop: '', sourceCropPage: null, sourceCropVersion: null, bbox: null, regions: [],
});

assert.equal(mergeSourceMapping(
  { sourceDocId: 'same-doc', sourceCrop: 'data:image/png;base64,AA==' },
  { sourceDocId: 'same-doc', sourceCrop: 'data:image/png;base64,BB==' },
).sourceMappingStatus, 'automatic');
assert.equal(mergeSourceMapping(
  { sourceDocId: 'same-doc', sourcePage: 1 },
  { sourceDocId: 'same-doc', sourcePage: 2 },
).sourceMappingStatus, 'pending');
assert.equal(mergeSourceMapping(
  { sourceDocId: 'doc-a', sourceCrop: 'data:image/png;base64,AA==', sourceMappingStatus: 'teacher-confirmed' },
  { sourceDocId: 'doc-b', sourceCrop: 'data:image/png;base64,BB==', sourceMappingStatus: 'teacher-confirmed' },
).sourceMappingStatus, 'pending');

assert.deepEqual(sourceMappingForApproval({
  sourceDocId: 'word-doc', sourceFileName: '试卷.docx',
  sourcePage: 4, sourcePages: [4, 5, 0, 'bad'],
  sourceMappingStatus: 'teacher-confirmed',
}), {
  sourceDocId: 'word-doc', source_file: '试卷.docx',
  sourcePage: 4, sourcePages: [4, 5],
  sourceMappingStatus: 'teacher-confirmed',
});
assert.deepEqual(sourceMappingForApproval({
  sourceDocId: 'pdf-doc', sourceCrop: 'data:image/png;base64,AA==',
  sourceCropPage: 2, sourceFileName: '试卷.pdf', bbox: [1, 2, 3, 4],
  sourceCropVersion: 3, sourceMappingStatus: 'teacher-confirmed',
}), {
  sourceCrop: 'data:image/png;base64,AA==', sourceCropPage: 2,
  sourceFileName: '试卷.pdf', bbox: [1, 2, 3, 4], sourceCropVersion: 3,
  sourceDocId: 'pdf-doc', source_file: '试卷.pdf',
  sourceMappingStatus: 'teacher-confirmed',
});

const retainedKnown = mergeSourceMapping(
  { sourcePage: 1, sourceMappingStatus: 'pending' },
  { sourceDocId: 'known-doc', sourcePage: 4, sourceFileName: 'known.pdf', sourceMappingStatus: 'teacher-confirmed' },
);
assert.equal(retainedKnown.sourceDocId, 'known-doc');
assert.equal(retainedKnown.sourceFileName, 'known.pdf');
assert.equal(retainedKnown.sourceMappingStatus, 'pending');



assert.deepEqual(mergeSourceMapping(
  { sourceDocId: 'same-doc', regions: [{ page: 1, bbox: [1, 2, 3, 4] }] },
  { sourceDocId: 'same-doc', regions: [{ page: 2, bbox: [5, 6, 7, 8] }] },
).regions, [{ page: 1, bbox: [1, 2, 3, 4] }, { page: 2, bbox: [5, 6, 7, 8] }]);
assert.deepEqual(mergeSourceMapping(
  { sourceDocId: 'doc-a', regions: [{ page: 1, bbox: [1, 2, 3, 4] }] },
  { sourceDocId: 'doc-b', regions: [{ page: 9, bbox: [5, 6, 7, 8] }] },
).regions, [{ page: 1, bbox: [1, 2, 3, 4] }]);

assert.deepEqual(mergeSourceMapping(
  { sourceDocId: 'same-doc', regions: { invalid: true }, bbox: ['bad'], sourceCrop: 'data:image/png;base64,AA==', sourceCropPage: 'bad' },
  { sourceDocId: 'same-doc', regions: null, bbox: [1, 2, 3, 4], sourceCrop: '' },
).regions, []);
assert.equal(mergeSourceMapping(
  { sourceDocId: 'same-doc', sourceCrop: 'data:image/png;base64,AA==', sourceCropPage: 'bad', sourceCropVersion: '2.5' },
  { sourceDocId: 'same-doc' },
).sourceCropPage, null);
assert.equal(sourceMappingForApproval({
  sourceDocId: 'pdf-doc', sourceCrop: 'data:image/png;base64,AA==', sourceCropPage: 'bad',
}).sourceCropPage, null);

console.log('✓ source mapping states, merges, splits and approval metadata');
