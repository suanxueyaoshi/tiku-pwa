// 题图形态兼容回归：校对页崩在 "(images ?? []).map is not a function"。
// 根因是 JSON / Paddle 通道把 optionImages 写成一维数组或单张字符串，
// 而校对页按「每个选项一组图」的二维数组渲染。这里锁住归一与合并口径。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  mergeOptionImages, normalizeImageSources, normalizeOptionImages,
} from '../src/modules/render/image-list.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n题图形态兼容测试\n');

test('字符串 / 空值 / 一维 / 二维 / 对象都能归一成字符串数组', () => {
  assert.deepEqual(normalizeImageSources(null), []);
  assert.deepEqual(normalizeImageSources(undefined), []);
  assert.deepEqual(normalizeImageSources(''), []);
  assert.deepEqual(normalizeImageSources('data:image/jpeg;base64,A'), ['data:image/jpeg;base64,A']);
  assert.deepEqual(normalizeImageSources(['a', '', 'a', null]), ['a']);
  assert.deepEqual(normalizeImageSources([['a'], ['b', 'a'], 'c']), ['a', 'b', 'c']);
  assert.deepEqual(normalizeImageSources([{ url: 'u' }, { dataUrl: 'd' }, { src: 's' }]), ['u', 'd', 's']);
});

test('一维选项图每张独占一个槽，已是二维的保留原有分组', () => {
  assert.deepEqual(normalizeOptionImages(['A图', 'B图']), [['A图'], ['B图']]);
  assert.deepEqual(normalizeOptionImages([['A图', 'A2'], [], ['C图']]), [['A图', 'A2'], [], ['C图']]);
  assert.deepEqual(normalizeOptionImages('单张'), [['单张']]);
  assert.deepEqual(normalizeOptionImages(null), []);
});

test('合并选项图按槽位对齐，不串选项、不重复', () => {
  assert.deepEqual(
    mergeOptionImages([['A1'], ['B1']], [['A2'], ['B2'], ['C1']]),
    [['A1', 'A2'], ['B1', 'B2'], ['C1']],
  );
  // 老草稿：字符串 / 一维也得能安全合并，不能把 URL 拆成单字符。
  assert.deepEqual(
    mergeOptionImages('data:A', ['data:B']),
    [['data:A', 'data:B']],
  );
});

test('校对页不再裸调 .map，草稿入库前统一选项图形态', () => {
  const proof = readFileSync('src/screens/proof.js', 'utf8');
  assert.doesNotMatch(proof, /return \(images \?\? \[\]\)\.map/, '老写法遇到字符串图字段会炸整页');
  assert.match(proof, /normalizeImageSources\(images\)\.map/, '渲染前必须归一');
  assert.match(proof, /normalizeImageSources\(d\?\.optionImages\)/, '孤儿图判定也要兼容老草稿');

  const drafts = readFileSync('src/modules/proof/index.js', 'utf8');
  assert.match(drafts, /optionImages: normalizeOptionImages\(/, '草稿落库前归一');
  assert.match(drafts, /optionImages: mergeOptionImages\(a\.optionImages, b\.optionImages\)/, '合并按槽位');
});

console.log(`\n通过 ${passed} 项\n`);
