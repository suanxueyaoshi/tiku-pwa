// 解析器：Word 表格要变成结构化数据，而不是散行
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocx } from '../src/modules/parser/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n表格解析测试（真实卷）\n');

const bytes = new Uint8Array(readFileSync('tools/fixtures/2025春考数学.docx'));
const p = await parseDocx(bytes);

await test('识别出表格', () => {
  assert.ok((p.tables ?? []).length >= 1, `表格数 ${p.tables?.length}`);
});

await test('分布列表格：2 行 5 列，数据对', () => {
  const t = p.tables.find((x) => x.rows[0]?.[0] === 'X');
  assert.ok(t, '没找到 X 开头的表');
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0].join(','), 'X,0,1,2,3');
  assert.equal(t.rows[1].join(','), 'P,0.2,0.3,a,0.25');
});

await test('表格位置有标记，不会被拆成散行', () => {
  assert.ok(p.text.includes('[[TBL:0]]'));
  const lines = p.text.split('\n');
  const i = lines.findIndex((l) => l.includes('[[TBL:0]]'));
  assert.ok(lines[i - 1].includes('分布列'), '标记应紧跟在"分布列"后面');
});
console.log(`\n通过 ${passed} 项\n`);
