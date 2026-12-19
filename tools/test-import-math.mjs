// 数学切题规则优化回归（#1–#4，2026-11-09）
// 用真实期末卷（fixtures/数学期末2026.txt）锁死四处修复，避免回退。
import { readFileSync } from 'node:fs';
import { splitPaper, upgradeTypeByAnswer } from '../src/modules/importer/index.js';
import { autoWrapMath } from '../src/modules/importer/mathify.js';
import { splitAnswerKey } from '../src/modules/importer/answer-split.js';
import { strict as assert } from 'node:assert';

const RAW = readFileSync(new URL('./fixtures/数学期末2026.txt', import.meta.url), 'utf-8');
const sp = splitPaper(RAW, { subject: 'math' });
const byNo = Object.fromEntries(sp.questions.map((q) => [String(q.no), q]));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log('  ✓', name); }
  catch (e) { failed += 1; console.log('  ✗', name, '\n     ', e.message); }
}

console.log('数学切题规则回归（真实期末卷）');

await test('切出 30 题，无缺号', () => {
  assert.equal(sp.questions.length, 30);
  const nos = sp.questions.map((q) => Number(q.no));
  for (let i = 1; i <= 30; i++) assert.ok(nos.includes(i), `缺 ${i}`);
});

await test('#1 题型分布正确：20 选择 / 5 填空 / 5 简答', () => {
  const cnt = sp.questions.reduce((a, q) => ((a[q.type] = (a[q.type] || 0) + 1), a), {});
  assert.equal(cnt.choice, 20, JSON.stringify(cnt));
  assert.equal(cnt.fill, 5, JSON.stringify(cnt));
  assert.equal(cnt.solve, 5, JSON.stringify(cnt));
});

await test('#1 简答题头错位时，(1)(2) 小问仍判为 solve（#29）', () => {
  assert.equal(byNo['29'].type, 'solve', `实际 ${byNo['29'].type}`);
});

await test('#2 末选项不再吞下一题：#10/#14/#19 选项干净', () => {
  for (const no of ['10', '14', '19']) {
    const q = byNo[no];
    assert.equal(q.options.length, 4, `#${no} 选项数应为 4，实际 ${q.options.length}`);
    const joined = q.options.join('');
    assert.ok(!/在∆ABC|出售|满足 2 cos/.test(joined), `#${no} 选项仍含下一题内容：${joined}`);
  }
  // 下一题独立且题干完整
  assert.ok(/在∆ABC 中，若最大角的正切值是小于 0/.test(byNo['11'].stem), '#11 题干被破坏');
  assert.ok(/出售某种手工艺品/.test(byNo['15'].stem), '#15 题干被破坏');
  assert.ok(/若 x 满足 2 cos2 x/.test(byNo['20'].stem), '#20 题干被破坏');
});

await test('#3 autoWrapMath 不包空括号/纯运算符（cos α = ( )）', () => {
  const w = autoWrapMath('若sin α = ，且α是第二象限角，则cos α = ( )');
  assert.ok(!/\$\s*=\s*\(/.test(w), `不应把 = ( ) 包成公式：${w}`);
  assert.ok(!/\(\s*\)\s*\$/.test(w));
  // 真公式仍包
  const ok = autoWrapMath('x2 + 3x − 4 = 0');
  assert.ok(ok.includes('$'), `真公式应包裹：${ok}`);
});

await test('#4 题干 2+ 连续空格折叠；号全时不误报"顺序乱"', () => {
  assert.ok(!/[ \t]{2,}/.test(byNo['25'].stem), `#25 仍有大空隙：${byNo['25'].stem}`);
  assert.ok(!(sp.warnings ?? []).some((w) => w.includes('顺序')), `不应误报顺序乱：${JSON.stringify(sp.warnings)}`);
  assert.ok((sp.warnings ?? []).some((w) => w.includes('答案')), '应仍提示没答案');
});

console.log('多选识别回归（#5）');

await test('分组头"多项选择题"即判 multi（题干不写多选也能识别）', () => {
  const paper = [
    '一、单项选择题（每小题 5 分）',
    '1. 下列函数中为偶函数的是（ ）',
    'A. y=x B. y=x^2 C. y=sinx D. y=lnx',
    '',
    '二、多项选择题（每小题 5 分）',
    '5. 下列结论正确的有（ ）',
    'A. 1+1=2 B. 2+2=4 C. 3+3=6 D. 4+4=9',
  ].join('\n');
  const r = splitPaper(paper, { subject: 'math' });
  const m = r.questions.find((q) => String(q.no) === '5');
  assert.ok(m, '没切出第 5 题');
  assert.equal(m.type, 'multi', `应为 multi，实际 ${m.type}（分组头二、多项选择题）`);
  const c = r.questions.find((q) => String(q.no) === '1');
  assert.equal(c.type, 'choice', '单选题应仍是 choice');
});

await test('upgradeTypeByAnswer：答案为多字母即升级 multi', () => {
  assert.equal(upgradeTypeByAnswer('choice', 'AB'), 'multi');
  assert.equal(upgradeTypeByAnswer('choice', 'ACD'), 'multi');
  assert.equal(upgradeTypeByAnswer('choice', 'A'), 'choice');   // 单字母不变
  assert.equal(upgradeTypeByAnswer('solve', 'AB'), 'solve');     // 不降级
  assert.equal(upgradeTypeByAnswer('choice', ''), 'choice');
});

await test('splitAnswerKey 捕捉多字母答案（"1. AB" / "1-2 AB CD"）', () => {
  const key = '1. AB\n2. CD\n3. A';
  const { answers } = splitAnswerKey('x\n答案\n' + key);
  assert.equal(answers['1']?.answer, 'AB', JSON.stringify(answers['1']));
  assert.equal(answers['2']?.answer, 'CD', JSON.stringify(answers['2']));
  assert.equal(answers['3']?.answer, 'A', JSON.stringify(answers['3']));
});

await test('端到端：题干/分组都不写"多选"，但答案为 AB → 仍判 multi', () => {
  const { answers } = splitAnswerKey('x\n答案\n5. AB');
  const paper = [
    '二、选择题（每小题 5 分）',
    '5. 下列结论正确的有（ ）',
    'A. 1+1=2 B. 2+2=4 C. 3+3=6 D. 4+4=9',
  ].join('\n');
  const r = splitPaper(paper, { subject: 'math' });
  const q = r.questions.find((x) => String(x.no) === '5');
  assert.equal(q.type, 'choice', '分组/题干无"多选"时切题阶段只能是 choice');
  const upgraded = upgradeTypeByAnswer(q.type, answers['5']?.answer);
  assert.equal(upgraded, 'multi', '答案为 AB 应在答案回填后升级为 multi');
});

console.log(`\n通过 ${passed} 项，失败 ${failed} 项\n`);
process.exit(failed ? 1 : 0);
