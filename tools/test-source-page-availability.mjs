// 原件页面入口必须识别所有可用的页码锚点，包括仅有 sourceCropPage 的旧草稿。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import { canShowSourcePage } from '../src/screens/proof/source-page.js';

await data.open({ adapter: createMemoryAdapter() });
data.setActor({ id: 'test-teacher', role: 'teacher', name: '测试教师' });
await data.put('sourceDoc', {
  id: 'source-page-availability-pdf',
  kind: 'pdf',
  name: '原件.pdf',
  dataUrl: 'data:application/pdf;base64,JVBERi0=',
});

const sourceDocId = 'source-page-availability-pdf';
assert.deepEqual(await canShowSourcePage({ sourceDocId }), {
  ok: false, reason: '没有页码',
});
assert.deepEqual(await canShowSourcePage({ sourceDocId, sourceCropPage: 0 }), {
  ok: false, reason: '没有页码',
});
assert.deepEqual(await canShowSourcePage({ sourceDocId, sourceCropPage: 6 }), {
  ok: true, kind: 'pdf', name: '原件.pdf',
});
assert.deepEqual(await canShowSourcePage({ sourceDocId, sourcePage: 4 }), {
  ok: true, kind: 'pdf', name: '原件.pdf',
});
assert.deepEqual(await canShowSourcePage({ sourceDocId, sourcePages: [2, 3] }), {
  ok: true, kind: 'pdf', name: '原件.pdf',
});
assert.deepEqual(await canShowSourcePage({ sourceDocId, page: 1 }), {
  ok: true, kind: 'pdf', name: '原件.pdf',
});

console.log('✓ 原件页面入口识别 page/sourcePage/sourcePages/sourceCropPage');
