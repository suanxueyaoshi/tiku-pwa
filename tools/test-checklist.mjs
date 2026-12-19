// 验收表：必须 36 项、9 组，且能打印
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n验收表测试\n');

const md = readFileSync('docs/25-验收勾选表-可打印.md', 'utf8');

test('清单有 36 个勾选框', () => {
  const n = (md.match(/☐/g) ?? []).length;
  assert.equal(n, 36, `实际 ${n} 个`);
});

test('分成 9 个验收组（准备/导题/校对/题库/组卷/上课/作业/学情/系统）', () => {
  // 只数带序号的组（① ~ ⑨），后面的"记录格式/附"不算验收组
  const groups = [...md.matchAll(/^## [①②③④⑤⑥⑦⑧⑨]/gm)].length;
  assert.equal(groups, 9, `实际 ${groups} 组`);
});

test('每项都写了"应该看到什么"', () => {
  const rows = md.split('\n').filter((l) => l.includes('☐'));
  assert.ok(rows.length >= 36);
  for (const r of rows) {
    const cells = r.split('|');
    assert.ok(cells.length >= 5, `这行缺列：${r.slice(0, 40)}`);
    assert.ok(cells[3].trim().length > 6, `这行没写应该看到什么：${r.slice(0, 40)}`);
  }
});

test('告诉人怎么记问题（带编号）', () => {
  assert.ok(md.includes('#7') || md.includes('有编号我就能直接定位'));
});

test('打印版 HTML 已生成，且是 36 个格子', () => {
  assert.ok(existsSync('_产出/验收勾选表.html'), '没生成打印版');
  const html = readFileSync('_产出/验收勾选表.html', 'utf8');
  assert.equal((html.match(/class="box"/g) ?? []).length, 36);
  assert.ok(html.includes('@page'), '没有打印样式');
});

test('版本号写的是当前版本，不是旧的 .09', () => {
  assert.ok(!md.includes('2026-10-22.09'), '还写着旧版本号');
  assert.ok(/2026-10-22\.\d+/.test(md));
});

console.log(`\n通过 ${passed} 项\n`);
