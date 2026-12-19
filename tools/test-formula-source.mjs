import assert from 'node:assert/strict';
import { extractFormulas, applyFormulaSources, validateFormula } from '../src/modules/proof/formula-source.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n公式源码\n');

test('抽出 $...$ 与 $$...$$，中文不动', () => {
  const t = '已知 $x^2+1$，且 $$\\frac{1}{2}$$。';
  const f = extractFormulas(t);
  assert.equal(f.length, 2);
  assert.equal(f[0].source, 'x^2+1');
  assert.equal(f[1].display, true);
});

test('只替换公式内部，不碰中文', () => {
  const t = '已知 $x^2$，求 $y$。';
  const f = extractFormulas(t);
  const out = applyFormulaSources(t, f.map((x, i) => ({ ...x, source: i ? 'y+1' : 'x^{2}+1' })));
  assert.equal(out, '已知 $x^{2}+1$，求 $y+1$。');
});

test('括号不配对会报错', () => {
  assert.equal(validateFormula('\\frac{1}{2}').ok, true);
  assert.equal(validateFormula('\\frac{1}{2').ok, false);
  assert.equal(validateFormula('\\left( x').ok, false);
});

console.log(`\n通过 ${passed} 项\n`);
