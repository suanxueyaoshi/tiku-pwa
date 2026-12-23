// 锁住「CI 第一步不再挂在 Windows 命令上」这个回归
// 用法：node tools/test-check-syntax.mjs
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const checkSrc = readFileSync(new URL('../tools/check.mjs', import.meta.url), 'utf8');
const syntaxSrc = readFileSync(new URL('../tools/check-syntax.mjs', import.meta.url), 'utf8');
const ciSrc = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8').replace(/\r\n?/g, '\n');

console.log('\n跨平台语法检查\n');

await test('check.mjs 不再调用 powershell / .ps1', () => {
  // 只查「真的调用」，注释里说明原因时提到这个词不算
  assert.ok(!/['"]powershell['"]/.test(checkSrc), '又调回 powershell 了');
  assert.ok(!/run\([^)]*syntax-check\.ps1/.test(checkSrc), '又调回 Windows 脚本了');
  assert.match(checkSrc, /tools\/check-syntax\.mjs/);
});

await test('新脚本是纯 Node，覆盖 src / tools / server/src', () => {
  assert.match(syntaxSrc, /node:child_process/);
  assert.match(syntaxSrc, /'src', 'tools', 'server\/src'/);
  assert.match(syntaxSrc, /--check/);
  assert.ok(!/spawn\([^)]*['"]powershell/.test(syntaxSrc), '脚本本体不该启动 powershell');
});

await test('Linux 主检查保持跨平台，Windows 专项脚本独立运行', () => {
  const checkStart = ciSrc.indexOf('  check:\n');
  const checkEnd = ciSrc.indexOf('\n  ui-flow-windows:', checkStart);
  assert.ok(checkStart >= 0 && checkEnd > checkStart, '无法定位 Linux check job');
  const linuxJob = ciSrc.slice(checkStart, checkEnd);
  assert.ok(!/powershell|\.ps1|\.cmd/.test(linuxJob), 'Linux check job 不应调用 Windows 专有命令');
  assert.match(linuxJob, /runs-on: ubuntu-latest/);
  assert.match(linuxJob, /node tools\/check\.mjs/);
  assert.match(ciSrc, /local-discovery-windows:[\s\S]*?runs-on: windows-latest[\s\S]*?test-windows-local-discovery\.ps1/);
});

await test('实跑语法检查：全库通过', () => {
  const r = spawnSync(process.execPath, ['tools/check-syntax.mjs'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `语法检查失败：\n${r.stderr || r.stdout}`);
  assert.match(r.stdout, /全部通过/);
  assert.match(r.stdout, /纯 Node/);
});

await test('底层机制确实能抓到语法错误（不是假通过）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiku-syntax-'));
  const bad = join(dir, 'broken.mjs');
  writeFileSync(bad, 'export const x = ;\n', 'utf8');
  try {
    const r = spawnSync(process.execPath, ['--check', bad], { encoding: 'utf8' });
    assert.notEqual(r.status, 0, '坏文件竟然通过了 node --check');
    assert.match(r.stderr, /SyntaxError/);
  } finally {
    try { unlinkSync(bad); rmdirSync(dir); } catch { /* 临时目录清不掉不影响断言 */ }
  }
});

console.log(`\n通过 ${passed} 项\n`);
}