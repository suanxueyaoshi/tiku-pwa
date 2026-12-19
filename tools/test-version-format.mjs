// 版本号规范：YYYYMMDDHHmm-第几版，所有入口必须一致。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const build = readFileSync('src/build-info.js', 'utf8');
const id = build.match(/id:\s*'([^']+)'/)?.[1] ?? '';
const version = JSON.parse(readFileSync('version.json', 'utf8'));
const status = JSON.parse(readFileSync('status.json', 'utf8'));
const sw = readFileSync('sw.js', 'utf8');
const index = readFileSync('index.html', 'utf8');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n版本号规范测试\n');

test('格式是 YYYYMMDDHHmm-第几版', () => {
  assert.match(id, /^\d{12}-\d+$/, `id 不符合规范：${id}`);
  assert.equal(id, version.id);
  assert.equal(sw.match(/const VERSION = '([^']+)'/)?.[1], `tiku-${id}`);
  assert.equal(status.meta.build, id);
});

test('HTML/SW 查询串使用完整版本号', () => {
  assert.ok(index.includes(`?v=${id}`), 'index 没有使用完整版本号');
  assert.ok(sw.includes(`?v=${id}`), 'SW shell 没有使用完整版本号');
});

test('dist 产物版本与源码一致（有产物时）', () => {
  if (existsSync('dist/version.json')) {
    assert.equal(JSON.parse(readFileSync('dist/version.json', 'utf8')).id, id);
  }
  if (existsSync('dist/index.html')) {
    assert.ok(readFileSync('dist/index.html', 'utf8').includes(`?v=${id}`), 'dist/index.html 使用旧版本号');
  }
});

console.log(`\n通过 ${passed} 项\n`);
