// 切图对照：界面接线守护——对照弹窗只展示不覆盖、题号透传、只有 PDF 才有原页图。
// （按题号对齐的纯函数模块已移除；生产走 source-page.js 切图 + dialogs.js 展示）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

await test('铁律：对照弹窗只展示，源码里没有「图覆盖文字」的写库路径', () => {
  const dlg = readFileSync(new URL('../src/screens/proof/dialogs.js', import.meta.url), 'utf8');
  const fn = dlg.slice(dlg.indexOf('export function openCropCompare'), dlg.indexOf('export function openImageZoom'));
  assert.match(fn, /不会用图覆盖文字/);
  assert.doesNotMatch(fn, /proof\.update|approve|valuePatch/, '对照弹窗不写草稿、不入库');
  assert.match(fn, /onEdit/, '分歧由人点回去改');
});

await test('接线：paper.js 透传题号，校对页有切图按钮且 Word 卷随看原页隐藏', () => {
  const paper = readFileSync(new URL('../src/screens/paper.js', import.meta.url), 'utf8');
  assert.match(paper, /no: String\(b\.no \?\? ''\)/, '切图保留 no');
  const screen = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
  assert.match(screen, /dataset\.cropCompare|data-crop-compare/);
  assert.match(screen, /cropQuestionImages\(d\)/);
  assert.match(screen, /openCropCompare\(\{/);
  const src = readFileSync(new URL('../src/screens/proof/source-page.js', import.meta.url), 'utf8');
  assert.match(src, /renderPdfPagesWithText/);
  assert.match(src, /doc\.kind !== 'pdf'/, '非 PDF 直接返回空，不造假页面图');
});

console.log(`\n通过 ${passed} 项\n`);
