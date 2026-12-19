// 「转图片识别」重试按钮回归：旧代码只发空 change，handler 里 files[0] 为空直接 return。
// 钉住三件事：① 原文件用 DataTransfer 塞回选择器；② 预检默认选全页识图；③ 仍保留「开始识别」确认闸门。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

const src = await readFile(new URL('../src/screens/import.js', import.meta.url), 'utf8');

await test('重试函数把原文件塞回选择器，而不是发空 change', () => {
  assert.match(src, /const retryAsImage = \(original\) =>/);
  assert.match(src, /new DataTransfer\(\)/);
  assert.match(src, /dt\.items\.add\(original\)/);
  assert.match(src, /fi\.files = dt\.files/);
  assert.match(src, /fi\.dispatchEvent\(new Event\('change', \{ bubbles: true \}\)\)/);
});

await test('标志先取后清，失败不残留到下一次', () => {
  assert.match(src, /const asImageRetry = forceImageOnRetry;/);
  assert.match(src, /forceImageOnRetry = false;/);
});

await test('从重试进来时预检默认选全页识图，并刷新费用提示', () => {
  assert.match(src, /if \(asImageRetry && strategySel\)/);
  assert.match(src, /strategySel\.value = 'image'/);
  assert.match(src, /updatePdfEstimate\(\)/);
});

await test('两处重试按钮都接上同一个函数，旧的空 change 写法已清除', () => {
  const calls = src.match(/addEventListener\('click', \(\) => retryAsImage\(file\)\)/g) || [];
  assert.equal(calls.length, 2, `应有 2 处重试按钮接上 retryAsImage，实际 ${calls.length}`);
  assert.doesNotMatch(src, /const cb = el\.querySelector\('\[data-pdf-as-image\]'\);\s*if \(cb\) cb\.checked = true;/);
});

await test('仍保留「开始识别」确认闸门，不静默调 AI 花钱', () => {
  assert.match(src, /data-pre-start/);
  assert.match(src, /resolve\(true\)/);
  assert.match(src, /if \(!goOn\) \{ out\.innerHTML = ''; setStep\(1\); return; \}/);
});

console.log(`\n${passed} 项 PDF 重试按钮测试通过`);
