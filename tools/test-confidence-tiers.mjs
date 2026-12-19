// 置信度三档 + 自家标定看板：分档、阈值同源、中档候选只给建议不自动写库。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confidenceTier, midTierCandidates, fieldConfidence } from '../src/modules/proof/confidence.js';
import { bandStats } from '../src/modules/proof/feedback.js';
import { THRESHOLDS as T } from '../src/modules/parser/thresholds.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const draft = (over = {}) => ({
  stem: '已知集合M＝{a，b，c}，求M与N的交集等于多少',
  options: ['A．1', 'B．2', 'C．3', 'D．4'], answer: 'A', type: 'choice', ...over,
});

await test('三档分档：阈值来自 thresholds.js，边界等于算高档', () => {
  const hi = confidenceTier(draft(), { mid: 70, high: 85 });
  assert.equal(hi.tier, 'high');
  assert.deepEqual(hi.thresholds, { low: 70, high: 85 });
  const low = confidenceTier(draft({ stem: '', answer: '' }));
  assert.equal(low.tier, 'low');
  assert.equal(low.thresholds.low, T.review.lowConfidence);
});

await test('自家标定改阈值会改变分档（不是写死的 70/85）', () => {
  const d = draft({ stem: '短', options: [], answer: '' }); // 中等偏低
  const strict = confidenceTier(d, { mid: 90, high: 95 });
  const loose = confidenceTier(d, { mid: 30, high: 45 });
  assert.equal(strict.tier, 'low');
  assert.equal(loose.tier, 'high', '阈值放宽后同一道题进高档');
});

await test('中档候选：只认 (1)(2)(3)(4)→A/B/C/D，内容不动', () => {
  const c = midTierCandidates(draft({ options: ['(1) 甲', '(2) 乙', '(3) 丙', '(4) 丁'] }));
  assert.equal(c.length, 1);
  assert.equal(c[0].rule, 'option-label');
  assert.deepEqual(c[0].to, ['A．甲', 'B．乙', 'C．丙', 'D．丁']);
  assert.equal(midTierCandidates(draft()).length, 0, '本来就是 A/B/C/D 不给候选');
});

await test('中档候选铁律：只给候选，不写库、不入库', () => {
  const src = readFileSync(new URL('../src/modules/proof/confidence.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('export function midTierCandidates'), src.length);
  assert.doesNotMatch(fn, /proof\.update|approve|data\.put/);
  assert.match(src, /只出候选，绝不自动/);
});

await test('看板三档统计：人审量 + 改错率，阈值同源', () => {
  const drafts = [
    draft(),
    draft({ no: 2, change_log: [{ field: 'answer', from: 'A', to: 'B' }] }),
    draft({ stem: '', answer: '', no: 3 }),
  ];
  const b = bandStats(drafts);
  assert.equal(b.high.total + b.mid.total + b.low.total, 3);
  const someBucket = ['high', 'mid', 'low'].find((k) => b[k].edited > 0);
  assert.ok(someBucket, '有改动的题要计进相应档的 edited');
  assert.equal(b.thresholds.low, T.review.lowConfidence);
  assert.equal(b[someBucket].rate, b[someBucket].edited / b[someBucket].total);
});

await test('看板没样本不假装 0%：rate=null', () => {
  const b = bandStats([]);
  for (const k of ['high', 'mid', 'low']) {
    assert.equal(b[k].total, 0);
    assert.equal(b[k].rate, null, `${k} 没人审不该显示 0%`);
  }
});

await test('硬编码清除：校对页/导航/标定不再各写 70/85', () => {
  const proof = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
  assert.doesNotMatch(proof, /overall < 70/);
  assert.doesNotMatch(proof, /overall < 70 \?/);
  assert.match(proof, /confidenceTier\(d, loadCalibration\(\)\)/, '三档走自家标定，不再用常量 70/85');
  const nav = readFileSync(new URL('../src/modules/proof/nav.js', import.meta.url), 'utf8');
  assert.doesNotMatch(nav, /c >= 70/);
  assert.doesNotMatch(nav, /lowConfidence/);
  const rules = readFileSync(new URL('../src/modules/importer/rules.js', import.meta.url), 'utf8');
  assert.match(rules, /score < T\.review\.lowConfidence \? 0 : score < T\.review\.highConfidence/);
});

await test('规则缺口看板已下线；中档候选仍只给候选不自动改', () => {
  const dlg = readFileSync(new URL('../src/screens/proof/dialogs.js', import.meta.url), 'utf8');
  assert.doesNotMatch(dlg, /置信度三档 · 人审量与改错率/);
  assert.doesNotMatch(dlg, /board\.bands/);
  assert.doesNotMatch(dlg, /openGapBoard/);
  const proof = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
  assert.match(proof, /data-mid-fix/);
  assert.match(proof, /规则只给候选，绝不自动改/);
});

console.log(`\n通过 ${passed} 项\n`);
