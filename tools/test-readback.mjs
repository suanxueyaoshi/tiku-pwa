// 第 0 批 · 公式渲染回读（src/modules/render/readback.js）
// 用法：node tools/test-readback.mjs
// 重点不是测 KaTeX，而是测三件事：
//   ① 公式片段抽得全（四种定界符），填空横线不算公式；
//   ② 没有 KaTeX 时必须返回 checked:false（不许假装全对）；
//   ③ 回读顺序与 render 一致：先 normalizeLatex 再原文，坏公式才算失败。
import assert from 'node:assert/strict';
import {
  mathSegments, isBlankFill, checkLatex, verifyMath, verifyQuestions, readbackLine,
} from '../src/modules/render/readback.js';
import { tryLoadKatex } from './check-latex.mjs';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n公式渲染回读\n');

/* ---------- 抽片段 ---------- */

await test('四种定界符都抽得到：$ / $$ / \\[ \\] / \\( \\)', () => {
  const segs = mathSegments('设 $x^2$ 与 $$y+1$$ 以及 \\[z\\] 还有 \\(w\\)');
  assert.equal(segs.length, 4);
  assert.deepEqual(segs.map((s) => s.latex), ['x^2', 'y+1', 'z', 'w']);
  assert.deepEqual(segs.map((s) => s.display), [false, true, true, false]);
});

await test('单 $ 不跨行（和 mathStr 一致），跨行只认 $$', () => {
  assert.equal(mathSegments('$a\nb$').length, 0);
  assert.equal(mathSegments('$$a\nb$$').length, 1);
});

await test('\\displaystyle 前缀被去掉（页面渲染前也会去掉）', () => {
  assert.deepEqual(mathSegments('$$\\displaystyle\\frac{1}{2}$$').map((s) => s.latex), ['\\frac{1}{2}']);
});

await test('填空横线不算公式：___ / __(they) / _{\\ } / \\underline{}', () => {
  for (const s of ['___', '____', '__(they)', '_{\\ }', '\\underline{\\hspace{2cm}}']) {
    assert.equal(isBlankFill(s), true, `${s} 应判为填空`);
  }
  assert.equal(isBlankFill('\\frac{1}{2}'), false);
});

/* ---------- 没有 KaTeX 时如实说"没校验" ---------- */

await test('没有渲染器：checked=false，不返回 100%', () => {
  const r = verifyMath('设 $x^2$ 与 $\\frac{1}{2}$', { render: null });
  assert.equal(r.checked, false);
  assert.equal(r.total, 2);
  assert.equal(r.ok, 0);
  assert.equal(r.failed.length, 0);
});

await test('没有渲染器时 readbackLine 明说"未做渲染回读"，不含 100%', () => {
  const line = readbackLine(verifyMath('设 $x^2$', { render: null }));
  assert.match(line, /未做渲染回读/);
  assert.doesNotMatch(line, /100%/);
});

/* ---------- 注入假渲染器：判通过/失败 ---------- */

const fakeRender = (bad = ['\\bad']) => (tex) => {
  if (bad.some((b) => tex.includes(b))) throw new Error('KaTeX parse error: Undefined control sequence');
  return '<span></span>';
};

await test('能渲染的算通过，渲不出来的单独列出来（带错误原因）', () => {
  const r = verifyMath('设 $x^2$ 与 $\\bad$ 与 $\\frac{1}{2}$', { render: fakeRender() });
  assert.equal(r.checked, true);
  assert.equal(r.total, 3);
  assert.equal(r.ok, 2);
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].latex, /bad/);
  assert.match(r.failed[0].error, /Undefined control sequence/);
});

await test('填空横线不进分母（不然成功率永远上不去）', () => {
  const r = verifyMath('填 ___ 和 $x^2$，再填 _{\\ }', { render: fakeRender() });
  assert.equal(r.total, 1);
  assert.equal(r.ok, 1);
});

await test('回读顺序与 render 一致：normalizeLatex 修好的算通过', () => {
  // normalizeLatex 会把 \\supset eq 修成 \\supseteq；假渲染器只认修好的那个
  const onlySupseteq = (tex) => {
    if (/\\supset\s+eq/.test(tex)) throw new Error('KaTeX parse error');
    return '<span></span>';
  };
  const r = checkLatex('{0}\\supset eq\\varnothing', onlySupseteq);
  assert.equal(r.ok, true);
});

await test('normalize 与原文都渲不出来才算失败', () => {
  const r = checkLatex('\\bad{x}', fakeRender());
  assert.equal(r.ok, false);
  assert.match(r.error, /parse error/);
});

/* ---------- 按题回读 ---------- */

const drafts = [
  { no: '1', stem: '设 $x^2=1$，求 $x$。', options: [], answer: '$x=\\pm 1$', solution: '$x^2-1=0$' },
  { no: '2', stem: '已知 $\\bad$，求值。', options: ['A. $1$', 'B. $2$'], answer: 'A', solution: '' },
];

await test('整批回读：总数正确，perQuestion 能定位到具体题', () => {
  const r = verifyQuestions(drafts, { render: fakeRender() });
  assert.equal(r.checked, true);
  assert.equal(r.total, 7);        // 题1: 2+0+1+1；题2: 1+2+0+0
  assert.equal(r.ok, 6);
  assert.deepEqual(r.perQuestion, [0, 1]);
  assert.equal(r.failed[0].index, 1);
  assert.equal(r.failed[0].no, '2');
  assert.equal(r.failed[0].field, 'stem');
});

await test('整批回读：没有 KaTeX 时 checked=false，但 total 仍会数出来', () => {
  const r = verifyQuestions(drafts, { render: null });
  assert.equal(r.checked, false);
  assert.equal(r.total, 7);
  assert.deepEqual(r.perQuestion, [0, 0]);
});

await test('readbackLine：全通过说全通过，有失败说几处', () => {
  assert.match(readbackLine(verifyQuestions([drafts[0]], { render: fakeRender() })), /全部渲染通过/);
  const bad = readbackLine(verifyQuestions(drafts, { render: fakeRender() }));
  assert.match(bad, /渲染通过 6/);
  assert.match(bad, /1 处渲不出来/);
});

/* ---------- 真 KaTeX（本机有就跑，没有就跳过） ---------- */

const katexRender = tryLoadKatex();
if (katexRender) {
  await test('真 KaTeX：正常公式通过、残缺公式失败', () => {
    assert.equal(checkLatex('\\frac{1}{2}', katexRender).ok, true);
    assert.equal(checkLatex('\\sqrt{3}', katexRender).ok, true);
    assert.equal(checkLatex('\\frac{1}{', katexRender).ok, false);
  });

  await test('真 KaTeX：\\supset eq 这类历史脏写法靠 normalize 救回来', () => {
    assert.equal(checkLatex('\\{0\\}\\supset eq\\varnothing', katexRender).ok, true);
  });
} else {
  console.log('  · 本机没有可用 KaTeX，真渲染两项跳过（静态逻辑已测）');
}

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
