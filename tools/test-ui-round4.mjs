// 第四轮 UI：筛选条件保存/删除、录题失败页单独列出。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSaved, addSaved } from '../src/modules/bank/query.js';

const finder = readFileSync('src/screens/bank/finder.js', 'utf8');
const importer = readFileSync('src/modules/importer/index.js', 'utf8');
const screen = readFileSync('src/screens/import.js', 'utf8');
const shell = readFileSync('src/modules/shell/index.js', 'utf8');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\nUI 第四轮测试\n');

test('保存筛选不丢 extras（题型/难度/学科）', () => {
  const raw = JSON.stringify([{ name: '函数·中档', q: { keyword: '函数' }, extras: { types: ['choice'], difficulties: ['medium'], subject: 'math' }, pinned: true }]);
  const list = parseSaved(raw);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].extras.types, ['choice']);
  assert.equal(list[0].extras.subject, 'math');
  assert.equal(list[0].pinned, true);
  const next = addSaved([], '函数·中档', { keyword: '函数' }, { types: ['choice'] });
  assert.equal(next[0].extras.types[0], 'choice');
});

test('保存时问名字，支持删除', () => {
  assert.match(finder, /askPrompt/);
  assert.match(finder, /data-finder-saved-del/);
  assert.match(finder, /data-finder-saved-pin/);
  assert.match(finder, /已删除「/);
});

test('录题失败页单独返回并显示', () => {
  assert.match(importer, /failedPages/);
  assert.match(importer, /e\.failedPages = failedPages/);
  assert.match(importer, /export async function importPageImages/);
  assert.match(screen, /failedPagesHtml/);
  assert.match(screen, /失败页 \$\{failed\.length\} 页/);
  assert.match(screen, /没有生成草稿/);
  assert.match(screen, /data-retry-failed/);
  assert.match(shell, /data-build/);
});

console.log(`\n通过 ${passed} 项\n`);
