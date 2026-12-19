// 全站错误提示汉化回归：英文技术报错不许直接露给老师。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { humanError } from '../src/ui/errors.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n错误提示汉化回归\n');

test('截图里的 postMessage/ArrayBuffer 报错翻成中文', () => {
  const raw = "Failed to execute 'postMessage' on 'Worker': An ArrayBuffer is detached and could not be cloned.";
  const msg = humanError(new Error(raw));
  assert.ok(msg.includes('文件读取中断'), msg);
  assert.ok(!/Failed to execute|ArrayBuffer|postMessage/.test(msg), msg);
});

test('未知英文技术错误也有中文兜底', () => {
  const msg = humanError(new Error('InvalidStateError: transaction ended early'));
  assert.ok(/[\u4e00-\u9fff]/.test(msg), msg);
  assert.ok(!msg.includes('InvalidStateError'), msg);
});

test('老师自己写的中文提示原样保留', () => {
  assert.equal(humanError(new Error('这道题缺答案，请补一下')), '这道题缺答案，请补一下');
});

test('错误码仍走原来的中文对照表', () => {
  assert.ok(humanError({ code: 'E_NOT_FOUND', message: 'whatever' }).includes('找不到'));
});

test('通知条本身也过一遍汉化', () => {
  const src = readFileSync('src/modules/shell/index.js', 'utf8');
  assert.ok(/export function toast\(message[^\n]*\)\s*\{\s*\/\/[\s\S]{0,200}message = humanError\(message\)/.test(src), 'toast 应该兜底汉化');
});

test('主要页面不再直接显示 err.message', () => {
  const files = [
    'src/screens/import.js', 'src/screens/login.js', 'src/screens/backup.js',
    'src/screens/paper.js', 'src/screens/paper/advice-card.js', 'src/screens/proof.js',
    'src/screens/compose.js', 'src/screens/compose/detail.js', 'src/screens/settings.js',
    'src/screens/bank/preview.js', 'src/screens/bank/public-dedup.js',
    'src/screens/bank/question-editor.js', 'src/screens/bank/paper-archive.js',
    'src/screens/textbook.js', 'src/screens/proof/dialogs.js', 'src/screens/proof/source-page.js',
  ];
  const bad = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    if (/esc\((?:err|e)\.message\)|(?:textContent)\s*=\s*(?:err|e)\.message|toast\((?:err|e)\.message/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], `这些页面还在直接弹原始错误：${bad.join(', ')}`);
});

console.log(`\n通过 ${passed} 项\n`);
