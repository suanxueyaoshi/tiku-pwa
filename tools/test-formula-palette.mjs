// 公式点选面板 + 空框拦截：纯逻辑测试 + 校对页接线断言。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SYMBOL_GROUPS, resolveInsert, emptySlots, emptySlotsInMath,
  hasEmptySlot, isFillBlankOnly, mathSegments,
} from '../src/modules/proof/formula-palette.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

await test('符号面板：分式/根号/上下标/希腊都在，插入串带光标位', () => {
  const labels = SYMBOL_GROUPS.flatMap((g) => g.items.map((i) => i.label));
  for (const k of ['分式', '根号', '上标', '下标', 'α', 'θ', '≤']) {
    assert.ok(labels.includes(k), `缺 ${k}`);
  }
  const frac = SYMBOL_GROUPS[0].items.find((i) => i.label === '分式');
  const r = resolveInsert(frac.tex);
  assert.equal(r.text, '\\frac{}{}');
  assert.equal(r.caret, 6, '光标停在第一个花括号内');
});

await test('resolveInsert：没有 | 就插全文，光标在末尾', () => {
  assert.deepEqual(resolveInsert('\\pi '), { text: '\\pi ', caret: 4 });
});

await test('空框：frac 分子/分母/两边、sqrt、上下标都能抓', () => {
  assert.ok(emptySlots('$\\frac{}{}$').length);
  assert.ok(emptySlots('$\\frac{1}{}$').some((s) => s.kind === 'frac-den'));
  assert.ok(emptySlots('$\\frac{}{2}$').some((s) => s.kind === 'frac-num'));
  assert.ok(emptySlots('$\\sqrt{}$').some((s) => s.kind === 'sqrt'));
  assert.ok(emptySlots('$x^{}$').some((s) => s.kind === 'sup'));
  assert.ok(emptySlots('$x_{}$').some((s) => s.kind === 'sub'));
  assert.equal(emptySlots('$\\frac{1}{2}$').length, 0, '填好的不算');
});

await test('空框闸门只扫公式段：正文填空横线 ____ / _{} 不误伤', async () => {
  assert.equal(hasEmptySlot('填空 ____ 和 ___(x)'), false);
  assert.equal(hasEmptySlot('x_{1} 是下标，不是空框'), false);
  assert.equal(isFillBlankOnly('____'), true);
  assert.equal(isFillBlankOnly('\\underline{  }'), true);
  // 公式段里的空框才拦
  assert.equal(hasEmptySlot('已知 $x_{}$ 的值'), true);
  assert.equal(hasEmptySlot('\\(\\sqrt{}\\)'), true);
});

await test('mathSegments：$...$ / \\(...\\) / \\[..\\] 都认，正文不算', () => {
  const s = mathSegments('文字 $\\frac{}{}$ 中段 \\(x^{}\\) 末 \\[\\sqrt{}\\]');
  assert.equal(s.length, 3);
  assert.equal(s[0].tex, '\\frac{}{}');
  assert.ok(s.every((x) => x.start >= 0 && x.end > x.start));
});

await test('空框诊断带原文偏移，方便定位高亮', () => {
  const s = '前面文字 $\\frac{}{}$ 后面';
  const slots = emptySlotsInMath(s);
  assert.equal(slots.length, 1);
  assert.ok(s.includes(s.slice(slots[0].start, slots[0].end)), '偏移落在原文里');
});

await test('校对页接线：面板挂进编辑框、采用前有空框闸门、仍不碰 approve', () => {
  const screen = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
  assert.match(screen, /SYMBOL_GROUPS, resolveInsert, emptySlotsInMath/);
  assert.match(screen, /node\.appendChild\(palette\)/);
  assert.match(screen, /b\.addEventListener\('click', \(\) => \{[\s\S]*?r\.insertNode\(node2\)/);
  const adopt = screen.slice(screen.indexOf('async function adoptField'), screen.indexOf('async function revertField'));
  assert.match(adopt, /emptySlotsInMath\(String\(value/);
  assert.equal(/approve\(/.test(adopt), false, '采用仍不入库');
});

await test('CSS：符号面板与空框提示有样式，不是裸按钮', () => {
  const css = readFileSync(new URL('../src/ui/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.formula-palette/);
  assert.match(css, /\.slot-warn/);
});

console.log(`\n通过 ${passed} 项\n`);
