// 字面 HTML 表格（网页粘贴的题目）→ 结构化表格 + [[TBL:n]] 占位符
// 回归：2021 山东春考数学第 10 题的 x/y 对应值表曾整串尖括号泄进题干。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractLiteralTables } from '../src/modules/parser/literal-table.js';
import { parseDocx } from '../src/modules/parser/index.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
};
console.log('\n字面 HTML 表格解析测试\n');

await test('x/y 对应值表：源码不留在题干，转成 [[TBL:0]]', () => {
  const text = [
    '10．已知函数 f(x) 的对应值如下表所示．',
    '<table border="1"><tr><td>x</td><td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr><tr><td>y</td><td>3</td><td>6</td><td>5</td><td>4</td><td>2</td><td>7</td></tr></table>',
    '则 f[f(2)] = （　　）',
  ].join('\n');
  const r = extractLiteralTables(text, []);
  assert.equal(r.count, 1);
  assert.ok(!r.text.includes('<table'), '题干不该残留 <table');
  assert.ok(!r.text.includes('<td>'), '题干不该残留 <td>');
  assert.ok(r.text.includes('[[TBL:0]]'));
  assert.deepEqual(r.tables[0].rows, [
    ['x', '0', '1', '2', '3', '4', '5'],
    ['y', '3', '6', '5', '4', '2', '7'],
  ]);
});

await test('下标接在已有原生表格之后，不串号', () => {
  const text = 'A<table><tr><td>p</td><td>q</td></tr></table>B';
  const r = extractLiteralTables(text, [{ rows: [['native']] }, { rows: [['native2']] }]);
  assert.equal(r.count, 1);
  assert.ok(r.text.includes('[[TBL:2]]'), '应从已有 2 张表之后编号');
  assert.ok(!r.text.includes('[[TBL:0]]'));
});

await test('多张字面表格各自成表、下标连续', () => {
  const text = '<table><tr><td>a</td></tr></table>中<table><tr><td>b</td></tr></table>';
  const r = extractLiteralTables(text, []);
  assert.equal(r.count, 2);
  assert.ok(r.text.includes('[[TBL:0]]') && r.text.includes('[[TBL:1]]'));
  assert.deepEqual(r.tables.map((t) => t.rows[0][0]), ['a', 'b']);
});

await test('th 表头、colspan/rowspan、大小写标签', () => {
  const text = '<TABLE><TR><TH colspan="2">组</TH></TR><TR><TD rowspan="2">A</TD><TD>1</TD></TR><TR><TD>2</TD></TR></TABLE>';
  const r = extractLiteralTables(text, []);
  assert.equal(r.count, 1);
  assert.equal(r.tables[0].headerRows, 1);
  assert.equal(r.tables[0].rows[0][0], '组');
  assert.equal(r.tables[0].spans[0][0].colspan, 2);
  assert.equal(r.tables[0].spans[1][0].rowspan, 2);
});

await test('HTML 实体解码、单元格内嵌标签剥掉', () => {
  const text = '<table><tr><td>a&nbsp;b</td><td>x&lt;1</td><td><b>c</b>&amp;d</td></tr></table>';
  const r = extractLiteralTables(text, []);
  assert.deepEqual(r.tables[0].rows[0], ['a b', 'x<1', 'c&d']);
});

await test('幂等：没有字面表格时文本与表格都不变', () => {
  const text = '11．已知 a=(-2,3)，b=(m,1)，若 a⊥b，则 m=';
  const r = extractLiteralTables(text, [{ rows: [['keep']] }]);
  assert.equal(r.count, 0);
  assert.equal(r.text, text);
  assert.equal(r.tables.length, 0);
});

await test('空表/坏表原样保留，不吞内容', () => {
  const text = '看 <table><tr>没单元格</tr></table> 这段';
  const r = extractLiteralTables(text, []);
  assert.equal(r.count, 0);
  assert.ok(r.text.includes('<table>'), '解析不出行为不该吞源码');
});

await test('不碰 [[IMG:n]] 下标', () => {
  const text = '题 [[IMG:3]] <table><tr><td>x</td></tr></table> [[IMG:7]]';
  const r = extractLiteralTables(text, []);
  assert.ok(r.text.includes('[[IMG:3]]') && r.text.includes('[[IMG:7]]'));
});

await test('真实 docx（2021 春考第 10 题）：parseDocx 输出干净题干 + 结构化表', async () => {
  const bytes = new Uint8Array(readFileSync('tools/fixtures/字面HTML表格.docx'));
  const p = await parseDocx(bytes);
  assert.ok(!p.text.includes('<table'), '题干不该残留 <table');
  assert.ok(!p.text.includes('<td>'), '题干不该残留 <td>');
  assert.ok(p.text.includes('[[TBL:0]]'));
  assert.equal(p.tables.length, 1);
  assert.deepEqual(p.tables[0].rows, [
    ['x', '0', '1', '2', '3', '4', '5'],
    ['y', '3', '6', '5', '4', '2', '7'],
  ]);
  // 前后题号顺序没被打乱
  assert.ok(p.text.indexOf('9．') < p.text.indexOf('10．'));
  assert.ok(p.text.indexOf('10．') < p.text.indexOf('11．'));
});

console.log(`\n通过 ${passed} 项\n`);
