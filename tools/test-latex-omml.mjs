// LaTeX → Word 原生公式（OMML）
import assert from 'node:assert/strict';
import { latexToOmml, mixedRuns } from '../src/modules/compose/latex-omml.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\nLaTeX → Word 公式测试\n');

const wrap = (s) => s.startsWith('<m:oMath>') && s.endsWith('</m:oMath>');

await test('分数 → m:f（分子分母都在）', () => {
  const x = latexToOmml('\\frac{1}{2}');
  assert.ok(wrap(x));
  assert.ok(x.includes('<m:f>') && x.includes('<m:num>') && x.includes('<m:den>'));
});
await test('根号 → m:rad', () => {
  const x = latexToOmml('\\sqrt{5}');
  assert.ok(x.includes('<m:rad>'));
  assert.ok(x.includes('degHide m:val="1"'), '没有次数时要把 deg 藏起来');
});
await test('上标 → m:sSup，下标 → m:sSub', () => {
  assert.ok(latexToOmml('x^{2}').includes('<m:sSup>'));
  assert.ok(latexToOmml('a_{n}').includes('<m:sSub>'));
});
await test('括号 → m:d，花括号字符正确', () => {
  const x = latexToOmml('\\left\\{-1,1\\right\\}');
  assert.ok(x.includes('<m:d>'));
  assert.ok(x.includes('begChr m:val="{"'));
  assert.ok(x.includes('endChr m:val="}"'));
});
await test('希腊字母、关系符变 Unicode 字符', () => {
  const x = latexToOmml('\\alpha\\in R');
  assert.ok(x.includes('α'));
  assert.ok(x.includes('∈'));
});
await test('函数名排正体（m:sty p）', () => {
  const x = latexToOmml('\\sin\\alpha');
  assert.ok(x.includes('m:sty m:val="p"'));
  assert.ok(x.includes('sin'));
});
await test('向量 → m:acc', () => {
  assert.ok(latexToOmml('\\vec{a}').includes('<m:acc>'));
});
await test('不认识的命令也不吐坏 XML', () => {
  const x = latexToOmml('\\unknowncmd{x}');
  assert.ok(wrap(x));
  assert.ok(!x.includes('\\unknowncmd'));
});
await test('混合段落：文字和公式交替', () => {
  const r = mixedRuns('已知$A=\\left\\{-1\\right\\}$，则$B$');
  assert.equal(r.hasMath, true);
  assert.ok(r.xml.includes('<w:t xml:space="preserve">已知</w:t>'));
  assert.ok(r.xml.includes('<m:oMath>'));
  assert.ok(!r.xml.includes('$'));
});
await test('没有公式的段落不受影响', () => {
  const r = mixedRuns('普通文字');
  assert.equal(r.hasMath, false);
  assert.ok(r.xml.includes('普通文字'));
});
await test('输出标签开合平衡（防止坏 XML）', () => {
  const cases = ['\\frac{a+b}{c-d}', 'x^{2}+y^{2}=r^{2}', '\\sqrt[3]{8}', '\\sum_{i=1}^{n}i', '\\left|x\\right|'];
  for (const c of cases) {
    const x = latexToOmml(c);
    for (const tag of ['m:oMath', 'm:f', 'm:rad', 'm:sSup', 'm:d', 'm:nary', 'm:r', 'm:e']) {
      const open = (x.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length;
      const close = (x.match(new RegExp(`</${tag}>`, 'g')) ?? []).length;
      assert.equal(open, close, `${c} 里 ${tag} 开合不匹配`);
    }
  }
});
console.log(`\n通过 ${passed} 项\n`);
