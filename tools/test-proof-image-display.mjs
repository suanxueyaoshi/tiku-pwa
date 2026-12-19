// 校对页题图显示回归：docx 图在数据里挂对了，但显示层把 images 超集当孤儿图 → 图乱。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, data, auth } from './lib/harness.mjs';
import * as proof from '../src/modules/proof/index.js';

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

const mkDraft = async (patch) => {
  const r = await data.put('draft', {
    stem: '题干', options: ['A', 'B'], answer: '', solution: '',
    images: [], stemImages: [], optionImages: [[], []],
    status: 'pending', confidence: 100, ...patch,
  });
  return r.id;
};

await test('跨页合并：后一页的题干图/选项图要一起并，不能只并 images', async () => {
  const A = 'data:image/png;base64,AAAA', B = 'data:image/png;base64,BBBB';
  const C = 'data:image/png;base64,CCCC';
  const a = await mkDraft({ stem: '上页', stemImages: [A], optionImages: [[C], []] });
  const b = await mkDraft({ stem: '下页', stemImages: [B], optionImages: [[], [C]] });
  await proof.mergeDrafts(a, b, { reason: '跨页续写' });
  const merged = await data.get('draft', a);
  assert.deepEqual(merged.stemImages, [A, B], '两页的题干图都在');
  assert.deepEqual(merged.optionImages[0], [C], '选项A的图保留');
  assert.deepEqual(merged.optionImages[1], [C], '选项B的图也并进来了');
  assert.deepEqual(merged.images, [], 'images 超集也并了（本例两边都空）');
});

await test('校对页显示口径：题干只认 stemImages，images 不铺出来', () => {
  const src = readFileSync('src/screens/proof.js', 'utf8');
  assert.match(src, /function stemPictureSources/, '有统一的题干图口径函数');
  assert.match(src, /function stemImageStrip/, '题干图走独立渲染入口（带移除按钮）');
  assert.match(src, /stemImageStrip\(d\)/, '题干/预览都走这个口径');
  assert.match(src, /imageStrip\(\[s\]\)/, '单图渲染仍复用 imageStrip，没重复写一套');
  assert.match(src, /data-stem-img-del=/, '挂错的题干图有移除入口');
  assert.match(src, /stemImages = list\.filter/, '移除只动 stemImages，不碰原卷切图');
  assert.match(src, /function orphanPictureSources/, '孤儿图单独判定');
  // 关键：不能再有「stem/option 空才显示 images」的旧门槛
  assert.doesNotMatch(src, /!hasPlacedImages\(d\)/, '旧的错误门槛已删');
  // 孤儿图判定必须同时排除 stemImages 和 optionImages，否则选项图会被误判成孤儿
  const fn = src.slice(src.indexOf('function orphanPictureSources'), src.indexOf('function orphanPictureSources') + 500);
  assert.match(fn, /optionImages/, '孤儿图判定排除了选项图');
});

await test('孤儿图仍有搬运入口（删除/移到上一题）', () => {
  const src = readFileSync('src/screens/proof.js', 'utf8');
  assert.match(src, /data-img-del=/, '删除按钮还在');
  assert.match(src, /data-img-move="-1"/, '移到上一题还在');
  assert.match(src, /orphanPictureSources\(d\)\.map/, '搬运入口只挂真孤儿图');
});

console.log('\n校对页题图显示回归通过\n');
