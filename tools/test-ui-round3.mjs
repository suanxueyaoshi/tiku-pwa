// 第三轮 UI：题库默认展开筛选栏、录题高级折叠、校对快捷键。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const finder = readFileSync('src/screens/bank/finder.js', 'utf8');
const imp = readFileSync('src/screens/import.js', 'utf8');
const proof = readFileSync('src/screens/proof.js', 'utf8');
const toolbar = readFileSync('src/screens/proof/toolbar.js', 'utf8');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\nUI 第三轮测试\n');

test('题库桌面默认展开左筛选，窄屏默认收起，手动选择优先', () => {
  assert.match(finder, /matchMedia\?\.\('\(min-width: 1100px\)'\)/);
  assert.match(finder, /saved === '1'/);
  assert.match(finder, /saved === '0'/);
});

test('录题 PDF 读法自动判定，不再让老师填高级选项', () => {
  assert.doesNotMatch(imp, /class="import-advanced"/, '高级选项复选框不该再出现在界面上');
  assert.match(imp, /probePdfMode/, '选 PDF 后要本机自动判定文字层');
  assert.match(imp, /hiddenAsImage\.checked = Boolean\(pdfMode\?\.asImage\)/, '判定结果写进内部状态');
  assert.match(imp, /系统已自动判断/, '界面要说明系统替老师选了哪种读法');
});

test('校对有 J/K 与 Ctrl+Enter，输入框里不抢键', () => {
  assert.match(proof, /key === 'j'/);
  assert.match(proof, /key === 'k'/);
  assert.match(proof, /ctrlKey \|\| e\.metaKey/);
  assert.match(proof, /input, textarea, select, \[contenteditable="true"\]/);
  assert.match(proof, /if \(keyHandler\) window\.removeEventListener/, '重复进校对不能叠加快捷键');
  assert.match(toolbar, /Ctrl\+Enter/);
});

console.log(`\n通过 ${passed} 项\n`);
