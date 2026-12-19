import assert from 'node:assert/strict';
import { diagnoseInput, diagnosisLine } from '../src/modules/importer/diagnose.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n导入诊断\n');

test('扫描 PDF：走整页识别，带风险', () => {
  const d = diagnoseInput({ fileName: '卷.pdf', size: 5 * 1024 * 1024, pdfMode: { asImage: true, pages: 12, level: 'poor', reason: '没有文字层' } });
  assert.equal(d.type, 'scan');
  assert.equal(d.route, '整页识别');
  assert.equal(d.pages, 12);
  assert.ok(d.risks.some((x) => x.includes('公式')));
});

test('文字版 PDF：走本地抽文字', () => {
  const d = diagnoseInput({ fileName: '卷.pdf', pdfMode: { asImage: false, pages: 3, level: 'good', reason: '有文字层' } });
  assert.equal(d.type, 'pdf-text');
  assert.equal(d.route, '本地抽文字');
  assert.equal(d.risks.length, 0);
});

test('Word / 图片分别走本地解析 / 单页识别', () => {
  assert.equal(diagnoseInput({ fileName: '卷.docx' }).route, '本地解析');
  assert.equal(diagnoseInput({ fileName: '题.png' }).route, '单页识别');
});

test('页数多给出先试前 3 页提示', () => {
  const d = diagnoseInput({ fileName: '卷.pdf', pdfMode: { asImage: true, pages: 30 } });
  assert.ok(d.risks.some((x) => x.includes('前 3 页')));
  assert.match(diagnosisLine(d), /扫描件/);
});

console.log(`\n通过 ${passed} 项\n`);
