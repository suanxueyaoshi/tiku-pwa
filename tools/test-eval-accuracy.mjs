// 四口径尺子的自测：口径正确 + 诚实（没识别就报「未跑」，绝不当 0）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  charSimilarity, formulasIn, formulasInQuestion, formulaExact, byNo,
  scoreQuestion, scorePaper, cell, METRICS,
} from '../src/../tools/eval/measure.mjs';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

await test('字符级：逐字相同=1，空白/标点差异容忍', () => {
  assert.equal(charSimilarity('函数f(x)＝2', '函数f(x)＝2'), 1);
  assert.equal(charSimilarity('ab c', 'abc'), 1, '空白不该算错');
  assert.ok(charSimilarity('已知集合', '已知集何') < 1);
  assert.equal(charSimilarity('', ''), 1);
  assert.equal(charSimilarity('有', ''), 0);
});

await test('公式提取：$...$、题干+选项，归一等价写法', () => {
  assert.deepEqual(formulasIn('x=$\\frac{1}{2}$ 和 $\\sqrt{2}$'), ['\\frac{1}{2}', '\\sqrt{2}']);
  const q = { stem: '求 $x^{2}$', options: ['A. $\\dfrac{1}{2}$', 'B. $\\left(x\\right)$'] };
  assert.ok(formulasInQuestion(q).includes('x^2'));
  assert.ok(formulasInQuestion(q).includes('\\frac{1}{2}'), 'dfrac 归一成 frac');
  assert.ok(formulasInQuestion(q).includes('(x)'), 'left/right 去掉');
});

await test('公式一字不差：归一后精确相等，顺序无关；真值没公式不进分母', () => {
  const r = formulaExact(['x^2', '\\frac{1}{2}'], ['\\dfrac{1}{2}', 'x^{2}']);
  assert.equal(r.rate, 1, '等价写法算一字不差');
  const miss = formulaExact(['x^2', 'y^2'], ['x^2']);
  assert.equal(miss.rate, 0.5);
  assert.deepEqual(miss.miss, ['y^2']);
  assert.equal(formulaExact([], ['x']).rate, null, '真值没公式 → 不参与，不是 0');
});

await test('题号索引：容错前导零与数字型', () => {
  const m = byNo([{ no: 1 }, { no: '02' }, { no: '1' }]);
  assert.ok(m.has('1'));
  assert.ok(m.has('2'), '02 归一成 2');
  assert.equal(m.get('1').no, 1, '重复题号取第一条');
});

await test('单题：没切出来 → 全 null + issues，绝不给 0 分', () => {
  const s = scoreQuestion({ no: '1', stem: '题干', answer: 'A' }, null);
  assert.equal(s.found, false);
  assert.equal(s.char, null);
  assert.equal(s.formula, null);
  assert.equal(s.answer, null);
  assert.equal(s.usable, false);
  assert.ok(s.issues.length > 0);
  assert.equal(cell(null), '未跑');
  assert.equal(cell(0), '0.0%', '真的 0 才显示 0%');
});

await test('单题：图内文字混入 → 题干字符级掉分，整题判不可用', () => {
  const s = scoreQuestion(
    { no: '4', stem: '已知向量a＝(－1，2)，若a//b，则m的值是（ ）．', answer: 'D' },
    { no: '4', stem: '已知向量a＝(－1，2)，若a//b，则m的值是（ ）．\n（第5题图）甲乙x/sx_{3}y/m', answer: 'D' },
  );
  assert.ok(s.char < 0.98, `字符级应掉分，实际 ${s.char}`);
  assert.equal(s.usable, false);
  assert.ok(s.issues.some((x) => x.includes('题干字符级')));
});

await test('整卷：题数按题号覆盖，多切也算出来；答案真值为空不进分母', () => {
  const truth = {
    id: 't', questions: [
      { no: '1', stem: '甲', answer: 'A' },
      { no: '2', stem: '乙', answer: null },
    ],
  };
  const r = scorePaper(truth, truth.questions, [
    { no: '1', stem: '甲', answer: 'A' },
    { no: '2', stem: '乙', answer: '' },
    { no: '3', stem: '丙', answer: 'B' },
  ]);
  assert.equal(r.count.truth, 2);
  assert.equal(r.count.got, 3);
  assert.equal(r.count.matched, 2);
  assert.equal(r.count.extra, 1, '多切的第3题要报出来');
  assert.equal(r.metrics.answer, 1, '只有第1题有答案真值，全对=1；第2题不拉低');
  assert.equal(r.metrics.usable, 1);
});

await test('整卷：识别结果没跑 → ran=false、所有口径 null', () => {
  const truth = { id: 't', questions: [{ no: '1', stem: '甲', answer: 'A' }] };
  const r = scorePaper(truth, truth.questions, null);
  assert.equal(r.ran, false);
  for (const k of METRICS) assert.equal(r.metrics[k], null, `${k} 必须是 null 不是 0`);
});

await test('真值文件齐全：每份有 id/source/questions，题干/题号非空', () => {
  for (const f of ['2023-eq-field', '2024-raw']) {
    const t = JSON.parse(readFileSync(new URL(`../tools/eval/truth/${f}.json`, import.meta.url), 'utf8'));
    assert.equal(t.id, f);
    assert.ok(t.source && t.method);
    assert.ok(t.questions.length >= 3);
    for (const q of t.questions) {
      assert.ok(String(q.no).trim());
      assert.ok(String(q.stem).trim().length > 5);
    }
  }
});

await test('运行器：AI 默认不跑，reason 说清；不联网也有完整本地基线', async () => {
  const { runAccuracy } = await import('../tools/eval/accuracy.mjs');
  const rep = await runAccuracy({ ai: false });
  assert.equal(rep.ok, true);
  assert.ok(rep.rows.length >= 2);
  for (const r of rep.rows) {
    assert.equal(r.local.ran, true);
    assert.ok(r.local.metrics.char > 0.9, `${r.id} 本地字符级应 >90%`);
    assert.equal(r.ai.ran, false, '默认绝不偷跑 AI');
    assert.ok(r.ai.reason.length > 5, '未跑必须带原因');
  }
});

await test('诚实铁律：源码里 AI 未运行时不写 0，formatAccuracy 显示「未跑」', () => {
  const src = readFileSync(new URL('../tools/eval/accuracy.mjs', import.meta.url), 'utf8');
  assert.match(src, /未启用全通道评测/);
  assert.match(src, /效果优先/, '取向是效果优先，不拿省钱当默认');
  assert.doesNotMatch(src, /默认不联网、不花钱/);
  assert.doesNotMatch(src, /未跑.*0%/);
  const fmt = readFileSync(new URL('../tools/eval/measure.mjs', import.meta.url), 'utf8');
  assert.match(fmt, /return '未跑'/);
});

console.log(`\n通过 ${passed} 项\n`);
