// 黄金集回归门禁自身的可信度测试：不是测解析结果，是测「门禁会不会放水」。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
  HARD_METRICS, loadManifest, loadExpect, compareMetrics, publicMetrics, formatReport, runCorpus,
} from './corpus.mjs';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n黄金集回归门禁测试\n');

await test('清单：11 份样本、dev/holdout 分组、id 不重复', async () => {
  const m = loadManifest();
  assert.equal(m.samples.length, 11);
  assert.equal(new Set(m.samples.map((s) => s.id)).size, 11);
  assert.ok(m.samples.some((s) => s.split === 'dev'));
  assert.ok(m.samples.some((s) => s.split === 'holdout'));
});

await test('每份样本都有 expect.json，且硬指标齐全', async () => {
  const m = loadManifest();
  for (const s of m.samples) {
    const e = loadExpect(s.id);
    for (const k of HARD_METRICS) assert.ok(Number.isFinite(Number(e.metrics[k])), `${s.id} 缺 ${k}`);
  }
});

await test('自包含样本文件真实存在（不依赖本机网盘）', async () => {
  const m = loadManifest();
  for (const s of m.samples.filter((x) => !x.external)) assert.ok(existsSync(s.file), `${s.id}: ${s.file} 不存在`);
});

await test('门禁已接进 check.mjs', () => {
  const src = readFileSync('tools/check.mjs', 'utf8');
  assert.match(src, /tools\/corpus\.mjs/);
});

await test('判定：指标全对 + 文本断言满足 → pass', () => {
  const r = compareMetrics(
    { ...Object.fromEntries(HARD_METRICS.map((k) => [k, 1])), chars: 100, _text: '∀x∈R，$x^2$' },
    { metrics: { ...Object.fromEntries(HARD_METRICS.map((k) => [k, 1])), chars: 999 }, includes: ['∀x∈R'], excludes: ['〔公式〕'] },
  );
  assert.equal(r.ok, true);
  assert.equal(r.drops.length, 0);
  assert.deepEqual(r.drift.chars, { want: 999, got: 100 }, 'chars 只记 diff 不判失败');
});

await test('判定：任一硬指标掉点 → fail，并指出字段', () => {
  const base = Object.fromEntries(HARD_METRICS.map((k) => [k, 10]));
  const r = compareMetrics({ ...base, questions: 9, answers: 10, _text: '' }, { metrics: base });
  assert.equal(r.ok, false);
  assert.deepEqual(r.drops.map((d) => d.key), ['questions']);
  assert.equal(r.drops[0].want, 10);
  assert.equal(r.drops[0].got, 9);
});

await test('判定：公式回退成占位符 → fail', () => {
  const base = Object.fromEntries(HARD_METRICS.map((k) => [k, 3]));
  const r = compareMetrics({ ...base, _text: '1．f(x)＝〔公式〕' }, { metrics: base, excludes: ['〔公式〕'] });
  assert.equal(r.ok, false);
  assert.equal(r.textMiss[0].kind, 'excludes');
});

await test('判定：应有公式却没出现 → fail', () => {
  const base = Object.fromEntries(HARD_METRICS.map((k) => [k, 3]));
  const r = compareMetrics({ ...base, _text: '1．f(x)＝x' }, { metrics: base, includes: ['\\frac{x}{2}'] });
  assert.equal(r.ok, false);
  assert.equal(r.textMiss[0].kind, 'includes');
});

await test('报告：形态覆盖率、跳过、无样本假绿都会说明', () => {
  const out = formatReport({
    split: 'all', passed: 1, failed: 1, skipped: 1, ok: false,
    results: [
      { id: 'a', shape: 'Word-EQ域', split: 'dev', status: 'pass', metrics: publicMetrics({ questions: 30 }) },
      { id: 'b', shape: 'PDF-文字层', split: 'holdout', status: 'fail', error: 'x', drops: [{ key: 'questions', want: 30, got: 5 }], boundary: 'CMap' },
      { id: 'c', shape: 'PDF-文字层', split: 'holdout', status: 'skip', error: '文件不存在：x.pdf' },
    ],
  });
  assert.match(out, /通过 1 · 失败 1 · 跳过 1/);
  assert.match(out, /Word-EQ域 1✓/);
  assert.match(out, /questions：期望 30，实测 5/);
  assert.match(out, /跳过：文件不存在/);
  const empty = formatReport({ split: 'all', passed: 0, failed: 0, skipped: 2, ok: false, results: [{ id: 'z', shape: 'x', split: 'dev', status: 'skip', error: 'missing' }] });
  assert.match(empty, /拒绝给出「全绿」假象/);
});

await test('实跑：dev 集全过（真卷，含 2023 EQ 域）', async () => {
  const r = await runCorpus({ split: 'dev' });
  assert.equal(r.failed, 0, r.results.filter((x) => x.status === 'fail').map((x) => x.id).join(','));
  assert.ok(r.passed >= 5);
  assert.equal(r.ok, true);
});

console.log(`\n通过 ${passed} 项\n`);
