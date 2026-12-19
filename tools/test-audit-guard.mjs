// 静态检查器本身的回归测试（直接调函数，不启子进程）
import assert from 'node:assert/strict';
import { checkSource } from '../tools/lib/check-source.mjs';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n静态检查器测试\n');

const problems = (src) => checkSource(src, 'probe.js');

await test('调用了没定义的函数 → 抓到', () => {
  const p = problems('export function r() { return tpl(); }');
  assert.equal(p.length, 1);
  assert.ok(p[0].includes('tpl'));
});

await test('模板里嵌模板的调用 → 抓到（这次踩的坑）', () => {
  const src = 'export function r() { return `<div>${x().map((y) => `<b>${y}</b>`).join("")}</div>`; }';
  const p = problems(src);
  assert.equal(p.length, 1);
  assert.ok(p[0].includes('x'));
});

await test('用了没导入的模块 → 抓到', () => {
  const p = problems('export function r() { return ocr.localStatus(); }');
  assert.equal(p.length, 1);
  assert.ok(p[0].includes('ocr'));
});

await test('正常代码 → 不误报', () => {
  const src = [
    "import * as a from './a.js';",
    "import { b } from './b.js';",
    'export function r() {',
    '  const list = [1, 2];',
    '  return a.go() + b(list.map((x) => x * 2));',
    '}',
    '',
  ].join('\n');
  assert.deepEqual(problems(src), []);
});

await test('字符串里的"函数名("不算调用', () => {
  const p = problems('export function r() { return "fakeFn("; }');
  assert.deepEqual(p, []);
});

await test('注释里的东西不算', () => {
  const p = problems('// 这里提到 fakeFn()\nexport function r() { return 1; }');
  assert.deepEqual(p, []);
});

await test('对象方法简写不算未定义', () => {
  const src = 'const o = { draw(ctx) { return ctx; } }; export function r() { return o.draw(1); }';
  assert.deepEqual(problems(src), []);
});

await test('参数名不算未定义', () => {
  const src = 'export function r({ a, b = [] }) { return a + b.length; }';
  assert.deepEqual(problems(src), []);
});

console.log(`\n通过 ${passed} 项\n`);
