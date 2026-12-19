// 中文说明误包进 $...$ 的兜底：严格判定 + 真公式不误伤
// 跟着 test-set-braces / test-bare-latex 的风格，纯函数、不联网。
import assert from 'node:assert/strict';
import { unwrapChineseProseMath } from '../src/modules/render/index.js';
import { mathStr } from '../src/modules/render/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}: ${e.message}`); process.exitCode = 1; }
}
const same = (s) => assert.equal(unwrapChineseProseMath(s), s, `${s} 应保持原样`);

console.log('中文说明误包公式兜底：');

await test('纯中文说明去掉定界符', () => {
  assert.equal(unwrapChineseProseMath('题干：$为等比数列，$'), '题干：为等比数列，');
  assert.equal(unwrapChineseProseMath('$的共轭复数$'), '的共轭复数');
});

await test('$$ 行间纯中文也还原', () => {
  assert.equal(unwrapChineseProseMath('$$糖妙不变式$$'), '糖妙不变式');
});

await test('少于三个中文字不动（可能是变量名注记）', () => {
  same('$甲乙$');
  same('$集合A$');
});

await test('带 LaTeX 命令的真公式不动', () => {
  same('$x^2\\text{（平方）}$');
  same('$\\frac{1}{2}$');
  same('$M=\\{1,2\\}$');
});

await test('带数学符号/上下标/关系的真公式不动', () => {
  same('$a_n$');
  same('$a+b=3$');
  same('$x^{2}>0$');
  same('$M\\subseteq N$');
  same('$0<x<1$');
  same('$甲=乙$');
});

await test('填空横线与跨行内容不动（交给既有兜底）', () => {
  same('$____$');
  same('$必要\n平方~ 算术~$');
});

await test('混合文本只处理纯中文那段', () => {
  assert.equal(
    unwrapChineseProseMath('已知 $为等比数列$ 且 $a_n>0$'),
    '已知 为等比数列 且 $a_n>0$',
  );
});

await test('数学语境的中文注记不被吞', () => {
  same('$x\\in\\{1,2\\}$ 为已知条件');
  assert.equal(
    unwrapChineseProseMath('$A\\subseteq B$，其中 $A$ 为集合'),
    '$A\\subseteq B$，其中 $A$ 为集合',
  );
});

await test('mathStr 入口接上兜底：中文段走正文而非 KaTeX 源码', () => {
  const html = mathStr('题干：$为等比数列，$');
  assert.ok(html.includes('为等比数列'), '中文应保留');
  assert.ok(!html.includes('data-math-error'), '不该再走公式失败兜底');
});

await test('既有裸公式与集合花括号不退化', () => {
  // Node 环境没有 window.katex，走 math-plain 兜底；真浏览器里是 katex（另有实测）。
  const bare = mathStr('D.4\\beta \\beta');
  assert.ok(!bare.includes('\\beta'), `裸命令不该露出：${bare}`);
  assert.ok(bare.includes('β'), `应渲染出 β：${bare}`);
  const brace = mathStr('$M={1,2}$');
  assert.ok(!brace.includes('$\\{'), '定界符不能被露出来');
  assert.ok(brace.includes('M='), '集合内容要还在');
});

console.log(`\n${passed}/${passed} 中文误包兜底测试通过`);
