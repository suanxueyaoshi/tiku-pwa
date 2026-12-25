// PDF 字节复用回归：pdf.js 会把 ArrayBuffer transfer 给 Worker，入口必须先复制。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { copyPdfBytes } from '../src/modules/parser/pdf.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\nPDF 字节复用回归\n');

test('Uint8Array 复制后原字节还在', () => {
  const src = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  const copy = copyPdfBytes(src);
  assert.notEqual(copy.buffer, src.buffer);
  assert.deepEqual([...copy], [...src]);
  assert.equal(src[0], 0x25, '原数组不能被转移');
});

test('ArrayBuffer 也能复制', () => {
  const src = new ArrayBuffer(4);
  new Uint8Array(src).set([1, 2, 3, 4]);
  const copy = copyPdfBytes(src);
  assert.ok(copy instanceof Uint8Array);
  assert.notEqual(copy.buffer, src);
  assert.deepEqual([...copy], [1, 2, 3, 4]);
});

test('所有 pdf.js 入口都用了复制后的字节', () => {
  const src = readFileSync('src/modules/parser/pdf.js', 'utf8');
  const blocks = src.split('getDocument({').slice(1);
  assert.ok(blocks.length >= 4, `getDocument 入口数量异常：${blocks.length}`);
  for (const block of blocks) {
    assert.ok(block.slice(0, 240).includes('data: copyPdfBytes(bytes)'), '有 PDF 入口没有复制输入字节');
  }
  assert.ok(!/\\bdata: bytes\\b/.test(src), '不能再直接把调用方的 bytes 交给 pdf.js');
});

console.log(`\n通过 ${passed} 项\n`);
