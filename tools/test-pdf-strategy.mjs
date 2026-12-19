// PDF 三策略 + 先试前 N 页回归：纯函数真测 + 导入页接线断言。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolvePdfStrategy, PDF_STRATEGIES } from '../src/modules/importer/pdf-strategy.js';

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

await test('三种策略枚举齐全，默认智能', () => {
  assert.deepEqual(PDF_STRATEGIES.map((x) => x.id), ['smart', 'text', 'image']);
  assert.equal(resolvePdfStrategy({ isPdf: true }).asImage, false);
});

await test('智能策略沿用自动判断：文字版抽文字，扫描件走图片', () => {
  assert.deepEqual(resolvePdfStrategy({ isPdf: true, strategy: 'smart', autoAsImage: false }), { asImage: false, maxPages: 0 });
  assert.deepEqual(resolvePdfStrategy({ isPdf: true, strategy: 'smart', autoAsImage: true }), { asImage: true, maxPages: 0 });
});

await test('文字优先强制不识图，即使自动判断是扫描件', () => {
  assert.deepEqual(resolvePdfStrategy({ isPdf: true, strategy: 'text', autoAsImage: true }), { asImage: false, maxPages: 0 });
});

await test('全页识图强制走图片，整卷不设上限', () => {
  assert.deepEqual(resolvePdfStrategy({ isPdf: true, strategy: 'image' }), { asImage: true, maxPages: 0 });
});

await test('先试前 N 页：只走图片链路，页数传给 maxPages；文字优先不生效', () => {
  assert.deepEqual(resolvePdfStrategy({ isPdf: true, strategy: 'smart', pages: 2 }), { asImage: true, maxPages: 2 });
  assert.deepEqual(resolvePdfStrategy({ isPdf: true, strategy: 'image', pages: 3 }), { asImage: true, maxPages: 3 });
  assert.deepEqual(resolvePdfStrategy({ isPdf: true, strategy: 'text', pages: 3 }), { asImage: false, maxPages: 0 });
});

await test('页数被钳在 0~3，非 PDF 永不走图片策略', () => {
  assert.equal(resolvePdfStrategy({ isPdf: true, strategy: 'image', pages: 99 }).maxPages, 3);
  assert.equal(resolvePdfStrategy({ isPdf: true, strategy: 'image', pages: -1 }).maxPages, 0);
  assert.deepEqual(resolvePdfStrategy({ isPdf: false, strategy: 'image', pages: 2, autoAsImage: true }), { asImage: false, maxPages: 0 });
});

const importSrc = await readFile(new URL('../src/screens/import.js', import.meta.url), 'utf8');
await test('导入页接上策略下拉、费用提示与 maxPages', () => {
  assert.match(importSrc, /data-pre-strategy/);
  assert.match(importSrc, /<option value="text">文字优先<\/option>/);
  assert.match(importSrc, /<option value="image">全页识图<\/option>/);
  assert.match(importSrc, /data-pre-pages/);
  assert.match(importSrc, /resolvePdfStrategy\(\{/);
  // P0-3：导入改走 runImport 包装，页数参数名从 maxPages 改成 pdfPages（内部仍转成 maxPages）。
  assert.match(importSrc, /(pdfPages|maxPages): tryPages > 0 \? tryPages : 0/);
  assert.match(importSrc, /importer\.runImport\(file\.name, bytes/);
  assert.match(importSrc, /先试前 \$\{tryPages\} 页/);
});

console.log(`\n${passed} 项 PDF 分策略测试通过`);
