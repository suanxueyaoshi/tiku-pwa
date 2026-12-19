// Word 上下标：x² 不能变成 x2
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as parser from '../src/modules/parser/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\nWord 上下标测试\n');

const FILE = '_产出/_test01.docx';
if (!existsSync(FILE)) {
  console.log('（缺测试文件，跳过）');
  process.exit(0);
}

const { text } = await parser.parseDocx(new Uint8Array(readFileSync(FILE)));

await test('上标写成 ^{...}（不是拍平的 x2）', () => {
  assert.ok(/\^\{/.test(text), '没有 ^{');
  assert.ok(text.includes('x^{2}'), '没找到 x^{2}');
});

await test('下标写成 _{...}（log 的底数）', () => {
  assert.ok(/log_\{2\}8/.test(text), '没找到 log_{2}8');
});

await test('指数 2^{0.3} 也读对了', () => {
  assert.ok(text.includes('2^{0.3}'), '没找到 2^{0.3}');
});

await test('不再出现"拍平"的坏写法（x2>4）', () => {
  assert.ok(!/\bx2>4/.test(text), '还是有 x2>4');
});

console.log(`\n通过 ${passed} 项\n`);
