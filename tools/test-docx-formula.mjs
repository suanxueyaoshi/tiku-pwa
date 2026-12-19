import assert from 'node:assert/strict';
import { buildDocx } from '../src/modules/compose/docx.js';
import { readZip } from '../src/modules/migrate/zip-read.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\nWord 原生公式（成品）测试\n');

const paper = { title: '公式测试', items: [{ questionId: 'q1', order: 1, score: 5, group: '一' }] };
const questions = { q1: { id: 'q1', type: 'fill', stem: '已知$\\alpha\\in R$，求$\\frac{1}{2}x^{2}$ 与 $\\sqrt{5}$', options: [], parts: [{ answer: 'A' }] } };
const zip = readZip(buildDocx(paper, questions));
const xml = await zip.text('word/document.xml');

await test('document.xml 里有 m:oMath', () => assert.ok(xml.includes('<m:oMath>')));
await test('声明了 math 命名空间', () => assert.ok(xml.includes('xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"')));
await test('不再有 $ 和 \\frac 残留', () => {
  assert.ok(!xml.includes('$'));
  assert.ok(!xml.includes('\\frac'));
});
await test('分数/根号/上下标结构都在', () => {
  assert.ok(xml.includes('<m:f>'));
  assert.ok(xml.includes('<m:rad>'));
  assert.ok(xml.includes('<m:sSup>'));
});
await test('公式标签开合平衡', () => {
  for (const tag of ['m:oMath', 'm:f', 'm:rad', 'm:sSup', 'm:r', 'm:e', 'w:p']) {
    const open = (xml.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length;
    const close = (xml.match(new RegExp(`</${tag}>`, 'g')) ?? []).length;
    assert.equal(open, close, `${tag} 不平衡`);
  }
});
console.log(`\n通过 ${passed} 项\n`);
