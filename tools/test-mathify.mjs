// 纯文字公式：2027 模拟卷这种事（x2 / log28 / √(x+1)）必须变成能读的数学
import assert from 'node:assert/strict';
import { autoWrapMath, normalizeMath } from '../src/modules/importer/mathify.js';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n纯文字公式测试\n');

test('√(x+1) → \\sqrt{x+1}', () => {
  assert.ok(normalizeMath('√(x+1)').includes('\\sqrt{x+1}'));
});
test('log_{2}8 的 log 加反斜杠', () => {
  assert.ok(normalizeMath('log_{2}8').startsWith('\\log'));
});
test('lg / ln / sin 也加反斜杠', () => {
  assert.ok(normalizeMath('lg(2-x)').includes('\\lg'));
  assert.ok(normalizeMath('ln x').includes('\\ln'));
  assert.ok(normalizeMath('sin x').includes('\\sin'));
});

test('带比较/等号的片段会被包成 $...$', () => {
  const out = autoWrapMath('“x>2”是“x^{2}>4”的');
  assert.ok(out.includes('$x>2$'), out);
  assert.ok(out.includes('$x^{2}>4$'), out);
});

test('纯文字不包（避免把"第 1 题"包成公式）', () => {
  assert.equal(autoWrapMath('第 1 题'), '第 1 题');
  assert.equal(autoWrapMath('充分不必要条件'), '充分不必要条件');
});

test('已经有 $...$ 的文字不动', () => {
  const s = '已知 $x^{2}=1$';
  assert.equal(autoWrapMath(s), s);
});

// 2026 山东春季高考英语真题实测：isMathChar 会把整句英文吃进 buf，'_' 命中 STRONG
// 后整句被包成 $Excuse me. ______$，渲染时 KaTeX 失败 → 降级成 _(_()) 乱码。
test('英语句子里含填空横线 ______ 时，整句不包成公式', () => {
  const samples = [
    '— Excuse me. ______?',
    '3. Inside the space station, there is fresh air, clean water and special equipment for scientific ______.',
    '— ______ you are so excited.',
    '13. In primary schools, pupils have ______ homework and ______ outdoor activities than before.',
    'Glad to hear that you are to travel to China. ________',
    '46.__(they) is a pronoun.',
  ];
  for (const s of samples) {
    assert.equal(autoWrapMath(s), s, `不该包成公式：${s}`);
  }
});

test('真下标 x_{2} / log_{2}8 的数学包裹能力不受影响', () => {
  assert.ok(autoWrapMath('“x>2”是“x^{2}>4”的').includes('$x>2$'));
  assert.equal(autoWrapMath('$x_{2}+y_{3}=5$'), '$x_{2}+y_{3}=5$');
});

test('括号不配平的片段不包（不会切出半个公式）', () => {
  const out = autoWrapMath('{x|x<-1或x>2}');
  const dollars = (out.match(/\$/g) ?? []).length;
  assert.equal(dollars % 2, 0, out);
});

test('真实题干：集合题四个选项都成对', () => {
  const opts = ['A．{x|x>-1}', 'B．{x|1<x<3}', 'C．{x|1≤x<3}', 'D．{x|1<x≤3}'];
  for (const o of opts.map((x) => autoWrapMath(x))) {
    assert.equal((o.match(/\$/g) ?? []).length % 2, 0, o);
  }
});

console.log(`\n通过 ${passed} 项\n`);
