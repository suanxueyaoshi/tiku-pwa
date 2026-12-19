// Word 图片位置：题干图/选项图要按占位符归位，不能全塞到题末。
import assert from 'node:assert/strict';
import { attachUrlImages } from '../src/modules/importer/markers.js';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\nWord 图片归位测试\n');

test('题干图与选项图分别映射', () => {
  const out = attachUrlImages([{
    stem: '如图[[IMG:0]]，求值',
    options: ['A.[[IMG:1]]', 'B.普通选项', 'C. [[IMG:2]]'],
  }], ['data:stem', 'data:a', 'data:c']);
  assert.equal(out[0].stem, '如图，求值');
  assert.deepEqual(out[0].stemImages, ['data:stem']);
  assert.deepEqual(out[0].optionImages[0], ['data:a']);
  assert.deepEqual(out[0].optionImages[2], ['data:c']);
  assert.deepEqual(out[0].optionImages[1], []);
});

test('校对页渲染题干图/选项图', () => {
  const proof = readFileSync('src/screens/proof.js', 'utf8');
  assert.ok(proof.includes('stemImages'));
  assert.ok(proof.includes('optionImages'));
  assert.ok(proof.includes('imageStrip'));
});

console.log(`\n通过 ${passed} 项\n`);
