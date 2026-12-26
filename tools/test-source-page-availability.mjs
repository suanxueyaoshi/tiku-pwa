// 原件页面入口必须识别所有可用的页码锚点，包括仅有 sourceCropPage 的旧草稿。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import { canShowSourcePage, sourceMappedPagesOf } from '../src/screens/proof/source-page.js';

await data.open({ adapter: createMemoryAdapter() });
data.setActor({ id: 'test-teacher', role: 'teacher', name: '测试教师' });
await data.put('sourceDoc', {
  id: 'source-page-availability-pdf',
  kind: 'pdf',
  name: '原件.pdf',
  dataUrl: 'data:application/pdf;base64,JVBERi0=',
});

// 已确认的跨页列表只接受正整数；列表全无效时回退到单页锚点。
assert.deepEqual(sourceMappedPagesOf({
  sourceMappingStatus: 'teacher-confirmed',
  sourcePages: [0, 3, -1, '4', 3],
  sourcePage: 5,
}), [3, 4]);
assert.deepEqual(sourceMappedPagesOf({
  sourceMappingStatus: 'teacher-confirmed',
  sourcePages: [4, 2, 3, 2],
  sourcePage: 5,
}), [2, 3, 4], '跨页原件必须按实际页码顺序展示，不能按老师点击顺序拼接');
assert.deepEqual(sourceMappedPagesOf({
  sourceMappingStatus: 'teacher-confirmed',
  sourcePages: [0, -2, '无效'],
  sourcePage: 5,
}), [5]);
assert.deepEqual(sourceMappedPagesOf({
  sourceMappingStatus: 'teacher-confirmed',
  sourcePages: [0],
  sourcePage: 0,
}), []);
assert.deepEqual(sourceMappedPagesOf({
  sourceMappingStatus: 'automatic',
  sourcePages: [8],
  sourceCropPage: 6,
}), [6]);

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

// 页面打开、切图识别与重裁都必须复用上述页码规则；避免某个入口仍使用旧页码。
const sourcePageModule = await (await import('node:fs/promises')).readFile(
  new URL('../src/screens/proof/source-page.js', import.meta.url), 'utf8',
);
const openSourceAt = sourcePageModule.indexOf('export async function openSourcePage');
const cropQuestionAt = sourcePageModule.indexOf('export async function cropQuestionImages');
const recropAt = sourcePageModule.indexOf('export async function recropSourceForDraft');
assert.ok(openSourceAt >= 0 && sourcePageModule.slice(openSourceAt).includes('sourceMappedPagesOf(d)'));
assert.ok(cropQuestionAt >= 0 && sourcePageModule.slice(cropQuestionAt).includes('sourceMappedPagesOf(d)'));
assert.ok(recropAt >= 0 && sourcePageModule.slice(recropAt).includes('Number(requestedPage) || mappedPages[0]'));
// Word 预览只能用老师确认的页码筛选；自动定位不能让页面首次打开就隐藏整份原件。
const proofSourcePageModule = await (await import('node:fs/promises')).readFile(
  new URL('../src/screens/proof/source-page.js', import.meta.url), 'utf8',
);
assert.match(proofSourcePageModule, /let selectedPages = d\?\.sourceMappingStatus === 'teacher-confirmed' \? sourceMappedPagesOf\(d\) : \[\]/,
  'Word 原件未人工确认时必须显示全文，不能把自动定位当作老师确认');
console.log('✓ PDF 原页查看、切图识别、重裁与 Word 页标记共用统一页码规则');
