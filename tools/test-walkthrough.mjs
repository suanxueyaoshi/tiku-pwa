// walkthrough 清单自检：页面存在、条目数量、文案里有"怎么点"和"不对的话"
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n验收清单测试\n');

const src = readFileSync('src/screens/walkthrough.js', 'utf8');

await test('页面已注册到 main.js', () => {
  const main = readFileSync('src/main.js', 'utf8');
  assert.ok(main.includes("screens/walkthrough.js"));
  assert.ok(main.includes('walkthrough'));
});

await test('至少 8 组、25 项检查', () => {
  const groups = (src.match(/name: '[①②③④⑤⑥⑦⑧⑨]/g) ?? []).length;
  const items = (src.match(/\{ id: '[a-z]\d+'/g) ?? []).length;
  assert.ok(groups >= 8, `组数 ${groups}`);
  assert.ok(items >= 25, `项数 ${items}`);
});

await test('每项都有"怎么点"和"不对的话"', () => {
  const str = String.raw`(?:'[^']*'|"[^"]*"|` + '`[^`]*`' + ')';
  const items = src.match(new RegExp(String.raw`\{ id: '[a-z]\d+', t: ${str}, how: ${str}, bad: ${str} \}`, 'g')) ?? [];
  const total = (src.match(/\{ id: '[a-z]\d+'/g) ?? []).length;
  assert.equal(items.length, total, `有 ${total - items.length} 项缺 how 或 bad`);
});

await test('清单文档存在', () => {
  assert.ok(existsSync('docs/22-全流程验收清单.md'));
});

await test('备注和勾选会存本地（关掉再回来还在）', () => {
  assert.ok(src.includes('localStorage.setItem'));
  assert.ok(src.includes('data-note'));
});

await test('能生成报告', () => {
  assert.ok(src.includes('data-report'));
  assert.ok(src.includes('验收报告'));
});
console.log(`\n通过 ${passed} 项\n`);
