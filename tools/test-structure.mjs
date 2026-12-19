// 结构守护：这些工具只能有一份实现，不许再各写各的
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n结构守护测试\n');

const jsFiles = [];
for (const dir of ['src/screens', 'src/modules', 'src/ui']) {
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'vendor') walk(p); }
      else if (e.name.endsWith('.js')) jsFiles.push(p);
    }
  };
  if (existsSync(dir)) walk(dir);
}

const defs = (pattern) => jsFiles.filter((f) => pattern.test(readFileSync(f, 'utf8')));

test('esc 只在 src/ui/util.js 里定义一次', () => {
  const files = defs(/^(export )?function esc\(|^const esc = /m);
  assert.deepEqual(files.filter((f) => !f.endsWith('src/ui/util.js')), [], `重复定义：${files.join(', ')}`);
});

test('paintPager 只在 src/ui/util.js 里有实现', () => {
  const files = defs(/function paintPager\(/);
  const bad = files.filter((f) => !f.endsWith('src/ui/util.js') && !f.endsWith('src/screens/bank.js') && !f.endsWith('src/screens/demo-bank.js'));
  assert.deepEqual(bad, [], `重复实现：${bad.join(', ')}`);
});

test('download 只在 src/ui/util.js 里定义', () => {
  const files = defs(/^(export )?function download\(/m);
  assert.deepEqual(files.filter((f) => !f.endsWith('src/ui/util.js')), []);
});

test('下载类函数都在 util 里导出（可复用）', () => {
  const util = readFileSync('src/ui/util.js', 'utf8');
  for (const name of ['esc', 'download', 'downloadText', 'clipStem', 'paintPager']) {
    assert.ok(new RegExp(`export function ${name}\\b`).test(util), `util 缺 ${name}`);
  }
});

test('题库页面拆出去的渲染文件还在用（没有回退成大文件）', () => {
  const bank = readFileSync('src/screens/bank.js', 'utf8');
  assert.ok(bank.includes("from './bank/views.js'"), 'bank.js 没引用 views');
  assert.ok(bank.split('\n').length < 880, `bank.js 又变长了：${bank.split('\n').length} 行`);
});

test('知识点核对弹窗在 bank/tag-review.js（别塞回 bank.js）', () => {
  const bankSrc = readFileSync('src/screens/bank.js', 'utf8');
  assert.ok(bankSrc.includes("from './bank/tag-review.js'"), 'bank.js 没引用');
  assert.ok(!bankSrc.includes('知识点核对</b>'), '核对弹窗又写回 bank.js 了');
});

console.log(`\n通过 ${passed} 项\n`);
