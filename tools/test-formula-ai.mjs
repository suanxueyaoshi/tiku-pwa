// AI 认公式（src/modules/parser/formula-ai.js）的回归测试。
// 用法：node tools/test-formula-ai.mjs
//
// 背景：PDF 文字层拿不出的公式（根号是矢量笔画、分式被拆散、子集字体映射错乱）
// 只能让视觉模型照着原页重读。这里锁住三条不许松的约束：
//   ① 只换公式、不碰中文；
//   ② 数量必须一致（少给/多给一律拒绝，绝不按顺序硬套）；
//   ③ 结果只是对照，采用才写库。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  formulaSlots, formulaSpans, cleanLatex, parseFormulaReply,
  planFormulaFix, replaceFormulas, buildFormulaMessages, formulaPlanLine,
} from '../src/modules/parser/formula-ai.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

/* ---------- 公式槽位 ---------- */

await test('公式槽位：跳过填空横线（____ 不是公式）', () => {
  const text = '已知 $x^{2}+1$，填空 ____，再算 $\\frac{1}{2}$';
  assert.equal(formulaSlots(text).length, 2);
  assert.equal(formulaSpans(text).length, 2);
});

await test('公式槽位：行间公式 $$...$$ 也算，且带位置', () => {
  const text = '前文 $$a^{2}+b^{2}$$ 后文';
  const sp = formulaSpans(text);
  assert.equal(sp.length, 1);
  assert.equal(text.slice(sp[0].start, sp[0].end), '$$a^{2}+b^{2}$$');
  assert.equal(sp[0].open, '$$');
  assert.equal(sp[0].close, '$$');
});

await test('公式槽位：重复出现的同一公式，位置各自独立', () => {
  const text = '$x$ 与 $x$ 不同';
  const sp = formulaSpans(text);
  assert.equal(sp.length, 2);
  assert.notEqual(sp[0].start, sp[1].start);
});

/* ---------- 清洗与解析 ---------- */

await test('清洗：去 ```latex 围栏、去序号、去 $ 定界符', () => {
  assert.equal(cleanLatex('```latex\n1. $\\frac{1}{2}$\n```'), '\\frac{1}{2}');
  assert.equal(cleanLatex('- \\sqrt{3}'), '\\sqrt{3}');
  assert.equal(cleanLatex('  $$x^{2}$$  '), 'x^{2}');
});

await test('解析：标准 JSON', () => {
  assert.deepEqual(parseFormulaReply('{"formulas":["\\frac{1}{2}","\\sqrt{3}"]}'),
    ['\\frac{1}{2}', '\\sqrt{3}']);
});

await test('解析：围栏包着的 JSON', () => {
  assert.deepEqual(parseFormulaReply('好的，结果如下：\n```json\n{"formulas":["x^{2}"]}\n```'),
    ['x^{2}']);
});

await test('解析：模型直接给纯数组', () => {
  assert.deepEqual(parseFormulaReply('["a+b","\\sqrt{2}"]'), ['a+b', '\\sqrt{2}']);
});

await test('解析：没有 JSON 时按行读（只收带 LaTeX 痕迹的行）', () => {
  const raw = '1. \\frac{3}{5}\n2. \\sqrt{2}\n以上就是全部公式';
  assert.deepEqual(parseFormulaReply(raw), ['\\frac{3}{5}', '\\sqrt{2}']);
});

await test('解析：空回复 / 废话回复 → 空数组（不瞎猜）', () => {
  assert.deepEqual(parseFormulaReply(''), []);
  assert.deepEqual(parseFormulaReply('抱歉，我看不清这张图。'), []);
});

/* ---------- 对照 ---------- */

await test('对照：标出哪几处会变', () => {
  const plan = planFormulaFix('$\\frac{3}{5}$ 与 $x^{2}$', ['\\frac{3}{5}', 'x^2']);
  assert.equal(plan.ok, true);
  assert.equal(plan.rows.length, 2);
  assert.equal(plan.rows[0].changed, false);
  assert.equal(plan.rows[1].changed, true);
  assert.match(formulaPlanLine(plan), /2 处公式，1 处与现在不同/);
});

await test('对照：数量对不上 → 直接拒绝，并说清两个数', () => {
  const plan = planFormulaFix('$a$ 与 $b$ 与 $c$', ['a', 'b']);
  assert.equal(plan.ok, false);
  assert.match(plan.reason, /3 处/);
  assert.match(plan.reason, /2 条/);
});

await test('对照：题干里没有公式 → 明确说没有，不是「失败」', () => {
  const plan = planFormulaFix('这道题全是中文，没有公式', []);
  assert.equal(plan.ok, false);
  assert.match(plan.reason, /没有可识别的公式段/);
});

/* ---------- 替换 ---------- */

await test('替换：保留原定界符（$ 还是 $，$$ 还是 $$）', () => {
  const r = replaceFormulas('前 $\\frac{3}{5}$ 后 $$x$$ 尾', ['\\dfrac{3}{5}', 'y']);
  assert.equal(r.ok, true);
  assert.equal(r.text, '前 $\\dfrac{3}{5}$ 后 $$y$$ 尾');
});

await test('替换：中文一个字都不动', () => {
  const src = '已知函数 $f(x)=x^{2}$ 在区间上单调递增';
  const r = replaceFormulas(src, ['f(x)=x^{2}']);
  assert.equal(r.text, src);
});

await test('替换：同一个公式出现两次，各替换各的（从后往前不错位）', () => {
  const r = replaceFormulas('$x$ 与 $x$', ['a', 'b']);
  assert.equal(r.ok, true);
  assert.equal(r.text, '$a$ 与 $b$');
});

await test('替换：填空横线原地不动', () => {
  const r = replaceFormulas('填 ____ 和 $x$', ['y']);
  assert.equal(r.text, '填 ____ 和 $y$');
});

await test('替换：数量不符 → 原样返回 + ok:false（绝不部分替换）', () => {
  const src = '$a$ 与 $b$';
  const r = replaceFormulas(src, ['a']);
  assert.equal(r.ok, false);
  assert.equal(r.text, src, '拒绝时必须原样退回，不能改一半');
  assert.match(r.reason, /数量对不上/);
});

/* ---------- 提示词 ---------- */

await test('消息：有图时是「文字 + 图片」两段（服务端多模态格式）', () => {
  const msgs = buildFormulaMessages({ pageImage: 'data:image/png;base64,AAA', text: '题干 $x$' });
  assert.equal(msgs.length, 1);
  const parts = msgs[0].content;
  assert.equal(parts.length, 2);
  assert.equal(parts[0].type, 'text');
  assert.equal(parts[1].type, 'image_url');
  assert.match(parts[0].text, /只做一件事/);
  assert.match(parts[0].text, /数量必须与文字里的公式个数完全一致/);
});

await test('消息：没有图就是纯文字（不塞空 image_url 让服务端报错）', () => {
  const msgs = buildFormulaMessages({ text: '题干 $x$' });
  assert.equal(typeof msgs[0].content, 'string');
});

await test('消息：题干太长会截断（超长会让模型忽略图片）', () => {
  const msgs = buildFormulaMessages({ text: 'x'.repeat(9000) });
  assert.ok(msgs[0].content.length < 6000);
});

/* ---------- 接线 ---------- */

const screenSrc = readFileSync('src/screens/proof.js', 'utf8');
const pageSrc = readFileSync('src/screens/proof/source-page.js', 'utf8');

await test('接线：校对页给了 AI 认公式入口，且只在配了模型时出现', () => {
  assert.match(screenSrc, /dataset\.formulaAi = '1'/);
  assert.match(screenSrc, /if \(aiReady\(\)\)/);
});

await test('接线：题干/答案/解析都认，采用后一起写回且不碰其它字段', () => {
  // 2026-11-23：从「只改 stem」扩到三字段，但每个字段各自校验公式数，
  // 汇总写回只含 ok 的字段 + 模型/案例数；铁律（只换公式、采用才写）不变。
  assert.match(screenSrc, /collectFormulaTargets\(d\)/);
  assert.match(screenSrc, /collectFormulaUpdate\(replacements/);
  assert.match(screenSrc, /await proof\.update\(d\.id, update\)/);
  assert.match(screenSrc, /formulaFieldLabel\(bad\.key\)/);
});

await test('接线：拿不到原页图就明说，不拿假图去问', () => {
  assert.match(screenSrc, /拿不到这一页的图/);
  assert.match(pageSrc, /export async function pageImageOf/);
});

await test('接线：走 feature=formula 记账（费用能对上）', () => {
  assert.match(screenSrc, /feature: 'formula'/);
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
