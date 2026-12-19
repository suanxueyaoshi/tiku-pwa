// 真实卷子踩过的三个坑（回归测试）
import assert from 'node:assert/strict';
import { splitPaper } from '../src/modules/importer/index.js';
import { fixFunctionNames } from '../src/modules/parser/mtef.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n真实卷子回归测试\n');

await test('表格里的 0.25 / 2 / 3 不能被当成题号', () => {
  const text = [
    '8．已知随机变量X的分布列',
    'X', '0', '1', '2', '3', 'P', '0.2', '0.3', 'a', '0.25',
    '则实数a的值是（    ）',
    'A．0.15B．0.25C．0.35D．0.45',
    '9．已知圆x²+y²+6x+m-1=0，半径为2，则m=（   ）',
  ].join('\n');
  const r = splitPaper(text);
  assert.equal(r.questions.length, 2, `应切成 2 题，实际 ${r.questions.length}`);
  assert.ok(r.questions[0].stem.includes('0.25'), '表格数据要留在第 8 题里');
  assert.ok(r.questions[1].stem.startsWith('已知圆'), '第 9 题不能被表格吃掉');
});

await test('sin / cos / log 要补反斜杠', () => {
  assert.equal(fixFunctionNames('sin\\alpha'), '\\sin\\alpha');
  assert.equal(fixFunctionNames('2cos\\alpha'), '2\\cos\\alpha');
  assert.equal(fixFunctionNames('log_{a}x'), '\\log_{a}x');
});

await test('手写的 sinx 要拆成 \\sin x（否则 KaTeX 报未定义命令）', () => {
  assert.equal(fixFunctionNames('4sinx'), '4\\sin x');
  assert.equal(fixFunctionNames('y=sin^{2}x'), 'y=\\sin^{2}x');
});

await test('\\text{中文} 里的字不动', () => {
  assert.equal(fixFunctionNames('\\text{正弦}sin\\alpha'), '\\text{正弦}\\sin\\alpha');
});

await test('已经是 \\sin 的不要重复加', () => {
  assert.equal(fixFunctionNames('\\sin x'), '\\sin x');
  assert.equal(fixFunctionNames('\\cos\\alpha'), '\\cos\\alpha');
});

console.log(`\n通过 ${passed} 项\n`);
