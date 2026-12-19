import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\nSW 版本测试\n');
await test('sw.js 的 VERSION 必须等于 build-info 的 id（否则装了桌面永远不更新）', () => {
  const build = readFileSync('src/build-info.js', 'utf8').match(/id:\s*'([^']+)'/)[1];
  const sw = readFileSync('sw.js', 'utf8').match(/const VERSION = '([^']+)'/)[1];
  assert.equal(sw, `tiku-${build}`);
});
await test('dist 里的 sw.js 也要一致', async () => {
  const { existsSync } = await import('node:fs');
  if (!existsSync('dist/sw.js')) { console.log('    （dist 还没构建，跳过）'); return; }
  const build = readFileSync('src/build-info.js', 'utf8').match(/id:\s*'([^']+)'/)[1];
  const sw = readFileSync('dist/sw.js', 'utf8').match(/const VERSION = '([^']+)'/)[1];
  assert.equal(sw, `tiku-${build}`);
});
console.log(`\n通过 ${passed} 项\n`);
