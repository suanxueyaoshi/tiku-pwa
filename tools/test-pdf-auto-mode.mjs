// PDF 读法自动判定：老师不该自己勾「当图片逐页识别」。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decidePdfMode } from '../src/modules/importer/pdf-mode.js';
import { UNIFIED_IMPORT_OPTIONS } from '../src/modules/importer/route.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\nPDF 读法自动判定测试\n');

test('扫描件（没有文字层）自动走整页识别', () => {
  const r = decidePdfMode({ hasText: false, pages: 4, quality: { level: 'poor' } });
  assert.equal(r.asImage, true);
  assert.equal(r.pages, 4);
  assert.match(r.reason, /没有文字层/);
});

test('文字版 PDF 直接抽文字，不白花整页识别的钱', () => {
  const r = decidePdfMode({ hasText: true, pages: 6, quality: { level: 'good' } });
  assert.equal(r.asImage, false);
  assert.match(r.reason, /直接抽文字/);
});

test('文字层整体太差也按扫描件走', () => {
  const r = decidePdfMode({ hasText: true, pages: 2, quality: { level: 'poor' } });
  assert.equal(r.asImage, true);
  assert.match(r.reason, /文字层太差/);
});

test('质量一般不强推整页识别：已有差页 OCR 兜底，更省', () => {
  const r = decidePdfMode({ hasText: true, pages: 8, quality: { level: 'medium' } });
  assert.equal(r.asImage, false);
});

test('页数异常时不给 0 页，界面至少要显示 1 页', () => {
  assert.equal(decidePdfMode({ hasText: false, pages: 0 }).pages, 1);
});

test('文字层只是水印壳（每页几行+有图）也走整页识别——2019 山东春考实测', () => {
  const r = decidePdfMode({
    hasText: true, pages: 2,
    quality: { level: 'medium', stats: { chars: 130, pages: 2, perPage: 65, lines: 2, images: 8, tables: 0, formulas: 0, hasTextLayer: true } },
    text: '咨询微信：fxck1805 | 春考QQ群：895545764\n咨询微信：fxck1805 | 春考QQ群：895545764',
  });
  assert.equal(r.asImage, true);
  assert.match(r.reason, /水印|正文在图里/);
});

test('正常文字卷每页行数多，不被水印判据误伤', () => {
  const r = decidePdfMode({
    hasText: true, pages: 2,
    quality: { level: 'good', stats: { chars: 4000, pages: 2, perPage: 2000, lines: 80, images: 2, tables: 0, formulas: 10, hasTextLayer: true } },
  });
  assert.equal(r.asImage, false);
  assert.match(r.reason, /直接抽文字/);
});

test('没有图片时，即使每页字少也不误判成扫描件', () => {
  const r = decidePdfMode({
    hasText: true, pages: 2,
    quality: { level: 'medium', stats: { chars: 100, pages: 2, perPage: 50, lines: 2, images: 0, tables: 0, formulas: 0, hasTextLayer: true } },
  });
  assert.equal(r.asImage, false);
});

test('默认不把普通试卷当表单读（pdfForms 必须为 false）', () => {
  // 2026-11-28：pdfForms 曾误设为 true，2023 中职对口模拟卷 11 份全部只切 1 题；
  // 改成 false 后同一份卷切出 26 题。表单模式仅供成绩单/答题卡显式开启。
  assert.equal(UNIFIED_IMPORT_OPTIONS.pdfForms, false, '普通试卷绝不能默认走表单模式');
});

test('文字层中等且含公式/图：改走整页识别，不为了省钱抽坏公式', () => {
  const r = decidePdfMode({
    hasText: true, pages: 4,
    quality: { level: 'medium', stats: { chars: 900, pages: 4, perPage: 225, lines: 20, images: 3, tables: 1, formulas: 8, hasTextLayer: true } },
  });
  assert.equal(r.asImage, true);
  assert.match(r.reason, /公式|图/);
});

console.log(`\n通过 ${passed} 项\n`);
