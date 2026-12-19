// 可直接入库率 + 三因子归属校验
// 用法：node tools/test-first-pass-attribution.mjs
// 重点：口径要真（改没改过看 change_log 而不是猜）、拿不到就 na 不编数字、串题能抓到且不误报。
import assert from 'node:assert/strict';
import { firstPassStats, firstPassLine, isFirstPass } from '../src/modules/proof/first-pass.js';
import { checkAttribution, checkAttributionBatch } from '../src/modules/proof/attribution.js';
import { buildQualityReport, reportWarnings } from '../src/modules/importer/quality-report.js';
import { auditDraft } from '../src/modules/proof/audit.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n可直接入库率 + 三因子归属校验\n');

/* ---------- 可直接入库率 ---------- */

await test('没确认过题 → rate=null，报告写「—」，绝不报 0%', () => {
  const s = firstPassStats([]);
  assert.equal(s.approved, 0);
  assert.equal(s.rate, null);
  assert.match(firstPassLine(s), /还没确认过题/);
});

await test('pending 不进分母', () => {
  const s = firstPassStats([{ status: 'pending', change_log: [] }, { status: 'rejected' }]);
  assert.equal(s.approved, 0);
  assert.equal(s.rate, null);
});

await test('老师改过（teacher 日志）算改过；原因码标记不算改', () => {
  const s = firstPassStats([
    { status: 'approved', change_log: [] },
    { status: 'approved', change_log: [{ source: 'teacher', field: 'stem' }] },
    { status: 'approved', change_log: [{ source: 'reason', code: 'no' }] },
  ]);
  assert.equal(s.approved, 3);
  assert.equal(s.firstPass, 2);
  assert.equal(s.edited, 1);
  assert.equal(s.rate, 66.7);
});

await test('互校采用 B / AI 认公式采用都走 update → 有 teacher 日志，算改过', () => {
  const adopted = { status: 'approved', change_log: [{ source: 'teacher', field: 'stem', by: '' }] };
  assert.equal(isFirstPass(adopted), false);
});

/* ---------- 三因子归属校验 ---------- */

await test('正常题：切片题号与草稿一致 → 不报', () => {
  assert.equal(checkAttribution({
    no: '10', sourceText: '10．已知函数 f(x) 对应值如下表', stem: '已知函数f(x)的对应值如下表',
    solution: '因为f(2)=5，所以f(5)=7',
  }), null);
});

await test('没原文切片 → 不报（na，不瞎猜）', () => {
  assert.equal(checkAttribution({ no: '10', sourceText: '', stem: '已知函数f(x)' }), null);
});

await test('拆分题号 12-2 算 12，与切片 12 一致 → 不报', () => {
  assert.equal(checkAttribution({ no: '12-2', sourceText: '12．求证函数单调', stem: '求证函数单调' }), null);
});

await test('真串题：切片第9题却记成第10题 → 报，且带指纹证据', () => {
  const hit = checkAttribution({
    no: '10', sourceText: '9．已知函数 f(x) 对应值如下表', stem: '已知函数f(x)',
    solution: '11. 因为f(2)=5，所以f(5)=7', page: 3, pageEnd: 4,
  });
  assert.ok(hit);
  assert.equal(hit.level, 'warn');
  assert.equal(hit.cat, 'attribution');
  assert.equal(hit.factors.srcNo, 9);
  assert.equal(hit.factors.no, 10);
  assert.equal(hit.factors.solutionNo, 11);
  assert.match(hit.msg, /第 9 题/);
  assert.match(hit.msg, /第 11 题/);
  assert.match(hit.msg, /第 3–4 页/);   // 页码只作证据，有才提
});

await test('切片题号对、但解析自带别题号 → 不单独报（避免误伤）', () => {
  assert.equal(checkAttribution({ no: '10', sourceText: '10．已知函数f(x)', stem: '已知函数f(x)', solution: '11. 因为f(2)=5' }), null);
});

await test('批量：只把有切片的题进分母，issues 里带 id/no', () => {
  const r = checkAttributionBatch([
    { id: 'a', no: '10', sourceText: '10．对', stem: '对' },
    { id: 'b', no: '10', sourceText: '', stem: '无切片' },
    { id: 'c', no: '10', sourceText: '9．已知函数f(x)', stem: '已知函数f(x)' },
  ]);
  assert.equal(r.checked, 2);
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].id, 'c');
  assert.equal(r.issues[0].no, 10);
});

/* ---------- 接线（不是只测纯函数） ---------- */

await test('auditDraft 接了三因子：串题草稿多一条 attribution 提示', () => {
  const d = { no: '10', sourceText: '9．已知函数f(x)', stem: '已知函数f(x)的对应值如下表所示', type: 'choice', options: ['A．1', 'B．2'], answer: 'B', solution: '因为f(2)=5，所以f(5)=7' };
  const cats = auditDraft(d).map((i) => i.cat);
  assert.ok(cats.includes('attribution'), `实际 cats=${JSON.stringify(cats)}`);
});

await test('质量报告新增「归属一致」行；无切片报 na 不编数字', () => {
  const r = buildQualityReport({ questions: [{ no: '1', stem: '已知函数f(x)' }], sourceText: '1．已知函数f(x)' });
  const row = r.rows.find((x) => x.key === 'attribution');
  assert.ok(row, '质量报告里应有 attribution 行');
  assert.equal(row.level, 'na');
  assert.equal(row.value, '—');
});

await test('质量报告：串题报 warn，并进 warnings 提示', () => {
  const r = buildQualityReport({
    questions: [
      { no: '10', stem: '已知函数f(x)的对应值如下表', sourceText: '9．已知函数f(x)的对应值如下表', answer: 'C', solution: '所以f(5)=7' },
    ],
    sourceText: '9．已知函数f(x)的对应值如下表\n10．已知函数f(x)的对应值如下表',
  });
  const row = r.rows.find((x) => x.key === 'attribution');
  assert.equal(row.level, 'warn');
  assert.equal(row.value, '1');
  assert.ok(reportWarnings(r).some((w) => /解析可能串到了别题/.test(w)));
});

console.log(`\n通过 ${passed} 项\n`);
