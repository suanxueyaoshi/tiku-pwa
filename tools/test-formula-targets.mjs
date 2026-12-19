// AI 认公式扩到 题干/答案/解析 + 根号系数规则（formula-targets.js / formula-ai.js）
// 用法：node tools/test-formula-targets.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectFormulaTargets, formulaTargetsLine, collectFormulaUpdate, formulaFieldLabel } from '../src/modules/parser/formula-targets.js';
import { FORMULA_PROMPT, replaceFormulas } from '../src/modules/parser/formula-ai.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\nAI 认公式覆盖答案/解析\n');

await test('收集字段：题干/答案/解析里有公式的都认，没公式的不凑数', () => {
  const targets = collectFormulaTargets({
    stem: '求 $x^2$ 的值',
    answer: '$x=\\pm1$',
    solution: '因为没有公式所以跳过',
  });
  assert.deepEqual(targets.map((t) => t.key), ['stem', 'answer']);
  assert.equal(targets[0].slots, 1);
  assert.equal(targets[1].slots, 1);
});

await test('收集字段：答案/解析里的公式不再被漏掉', () => {
  const targets = collectFormulaTargets({
    stem: '纯文字题干',
    answer: '$2\\sqrt{3}$',
    solution: '由 $\\frac{1}{2}$ 得',
  });
  assert.deepEqual(targets.map((t) => t.key), ['answer', 'solution']);
  assert.equal(targets[1].slots, 1);
});

await test('收集字段：整题没公式返回空，界面会提示用不上 AI', () => {
  assert.deepEqual(collectFormulaTargets({ stem: '无公式', answer: 'A', solution: '略' }), []);
  assert.deepEqual(collectFormulaTargets(null), []);
});

await test('收集字段：填空横线不算公式（____ 不触发 AI）', () => {
  assert.deepEqual(collectFormulaTargets({ stem: '填空 ____ 的值', answer: '3' }), []);
});

await test('确认文案：写清每个字段各几处', () => {
  const targets = collectFormulaTargets({ stem: '$a$ 与 $b$', answer: '$c$', solution: '略' });
  const line = formulaTargetsLine(targets);
  assert.match(line, /共 3 处公式/);
  assert.match(line, /题干 2 处/);
  assert.match(line, /答案 1 处/);
  assert.equal(formulaFieldLabel('solution'), '解析');
});

await test('汇总写回：只写 ok 的字段，模型/案例数也带上', () => {
  const { update, replaced, fields } = collectFormulaUpdate([
    { key: 'stem', result: { ok: true, text: '改后的题干 $x$', replaced: 1 } },
    { key: 'answer', result: { ok: true, text: '改后的答案 $y$', replaced: 1 } },
    { key: 'solution', result: { ok: false, text: '原样', replaced: 0 } },
  ], { aiModel: 'glm-ocr', aiCasesUsed: 2 });
  assert.deepEqual(fields, ['stem', 'answer']);
  assert.equal(replaced, 2);
  assert.equal(update.stem, '改后的题干 $x$');
  assert.equal(update.answer, '改后的答案 $y$');
  assert.equal(update.solution, undefined);  // 失败的字段不写
  assert.equal(update.aiModel, 'glm-ocr');
  assert.equal(update.aiCasesUsed, 2);
});

await test('根号系数：prompt 明写 2√3 → 2\\sqrt{3}，系数留根号外', () => {
  assert.match(FORMULA_PROMPT, /根号后面的系数写在根号/);
  assert.ok(FORMULA_PROMPT.includes('2\\sqrt{3}'), 'prompt 里有 2\\sqrt{3} 的正确写法');
  assert.ok(FORMULA_PROMPT.includes('\\sqrt{2}3'), 'prompt 里点名了 \sqrt{2}3 这个错误写法');
});

await test('根号系数：AI 给的 2\\sqrt{3} 真能替换进答案/解析公式段', () => {
  const rep = replaceFormulas('答案 $2\\sqrt{3}$', ['2\\sqrt{3}']);
  assert.equal(rep.ok, true);
  assert.equal(rep.text, '答案 $2\\sqrt{3}$');
  const rep2 = replaceFormulas('由 $\\sqrt{2}3$ 得', ['2\\sqrt{3}']);
  assert.equal(rep2.text, '由 $2\\sqrt{3}$ 得');
});

await test('接线：校对页用 collectFormulaTargets 收集，写回用 collectFormulaUpdate', () => {
  const src = readFileSync('src/screens/proof.js', 'utf8');
  assert.match(src, /collectFormulaTargets\(d\)/);
  assert.match(src, /collectFormulaUpdate\(replacements/);
  assert.match(src, /formulaTargetsLine\(targets\)/);
  // 采用前必须逐字段校验，任何一个数量对不上就整体不写
  assert.match(src, /if \(!plan\.ok\)/);
  assert.match(src, /if \(bad\)/);
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
