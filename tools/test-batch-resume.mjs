// 批量导入断点续跑回归：体积护栏 + 接线断言。
// 不做浏览器真跑（IndexedDB 在 Node 里没有），但把「读一次字节 / 每行状态写回 / 恢复不自动跑 / 全完成清理」钉住。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { batchBytesFit, MAX_PERSIST_BYTES } from '../src/modules/importer/batch-store.js';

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

const batchSrc = await readFile(new URL('../src/screens/import/batch.js', import.meta.url), 'utf8');
const storeSrc = await readFile(new URL('../src/modules/importer/batch-store.js', import.meta.url), 'utf8');

await test('体积护栏：0 / 正好上限可存，超一点、负数、NaN 不存', () => {
  assert.equal(batchBytesFit(0), true);
  assert.equal(batchBytesFit(MAX_PERSIST_BYTES), true);
  assert.equal(batchBytesFit(MAX_PERSIST_BYTES + 1), false);
  assert.equal(batchBytesFit(-1), false);
  assert.equal(batchBytesFit(NaN), false);
  assert.equal(batchBytesFit(Infinity), false);
});

await test('小库是独立库，不往 data 主表塞临时文件', () => {
  assert.match(storeSrc, /const DB_NAME = 'tiku-import-batch'/);
  assert.match(storeSrc, /createObjectStore\(STORE/);
  assert.doesNotMatch(storeSrc, /from ['"]\.\.\/data|adapter\.put\(/);
});

await test('半截记录不恢复：files 与 rows 数量不一致直接丢', () => {
  assert.match(storeSrc, /job\.files\.length !== \(job\.rows\?\.length \?\? 0\)/);
  assert.match(storeSrc, /return null/);
});

await test('选文件时只读一次字节，并写进断点库', () => {
  assert.match(batchSrc, /new Uint8Array\(await file\.arrayBuffer\(\)\)/);
  assert.match(batchSrc, /bytesCache\.set\(r\.key, loaded\[i\]\)/);
  assert.match(batchSrc, /await persist\(\)/);
});

await test('每个文件跑完写回状态，失败项留在断点里可重试', () => {
  assert.match(batchSrc, /render\(\);\s*await persist\(\);/);
  assert.match(batchSrc, /r\.status === 'pending' \|\| r\.status === 'running' \|\| r\.status === 'fail'/);
  assert.match(batchSrc, /if \(!unfinished\) await clearBatchJob\(\)/);
});

await test('刷新后找回队列，但不自动开跑', () => {
  assert.match(batchSrc, /const job = await loadBatchJob\(\)/);
  assert.match(batchSrc, /new File\(\[f\.bytes\]/);
  assert.match(batchSrc, /点「开始队列」继续/);
  assert.doesNotMatch(batchSrc, /restore\(\)[\s\S]{0,80}run\(false\)/);
});

await test('清空记录同时清断点；隐私模式降级不影响导入本身', () => {
  assert.match(batchSrc, /await clearBatchJob\(\)/);
  assert.match(storeSrc, /typeof indexedDB === 'undefined'/);
  assert.match(storeSrc, /catch \{\s*return \{ ok: false, reason: 'unavailable' \}/);
});

console.log(`\n${passed} 项批量断点续跑测试通过`);
