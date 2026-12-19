// 第 4 层回归：修正 → 形态指纹案例 → 检索式 few-shot → AI 认公式。
// 重点测「不够就不喂」和「数量对不上不配对」——这两条一松就会静默改错题。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import { seedDemo } from './fixtures-demo.mjs';
import {
  CASE_MIN_COUNT, formulasOf, shapeFingerprint, fileFingerprint,
  casesFromDraft, buildCaseLibrary, selectExamples, formatCaseExamples, caseLibraryLine,
} from '../src/modules/proof/case-library.js';
import { buildFormulaMessages, FORMULA_PROMPT } from '../src/modules/parser/formula-ai.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n案例库即时闭环测试\n');

const edit = (from, to, at = 100) => ({ field: 'stem', from, to, at, by: 't1', source: 'teacher' });
const draft = (over = {}) => ({
  id: 'd1',
  source_file: '2023.docx',
  sourceText: '函数 f(x)＝$2√3$ 的定义域',
  stem: '求 $2√3$ 的值',
  flagReason: 'formula-empty',
  rulesVersion: 'rTEST1',
  change_log: [edit('$2√3$', '$2\\sqrt{3}$')],
  ...over,
});

await test('公式抽取：只收真公式，填空横线不算', () => {
  assert.deepEqual(formulasOf('求 $2√3$ 与 $$\\frac{1}{2}$$ 的和'), ['2√3', '\\frac{1}{2}']);
  assert.deepEqual(formulasOf('填空 ____ 与 $_$'), []);
});

await test('形态指纹：同卷同特征聚一起，来源/原因不同就分开', () => {
  const a = shapeFingerprint(draft());
  const b = shapeFingerprint(draft({ id: 'd2', no: 17 }));
  assert.equal(a, b, '题号不同不该拆开形态');
  assert.notEqual(a, shapeFingerprint(draft({ source_file: '2023.pdf' })));
  assert.notEqual(a, shapeFingerprint(draft({ flagReason: '' })));
  assert.match(a, /docx\|radical\|formula-empty/);
  assert.match(fileFingerprint(draft()), /^f[0-9a-z]+$/);
  assert.equal(fileFingerprint({}), 'unknown');
});

await test('案例抽取：只收老师真改的、公式前后数量对不上就不配对', () => {
  const [c] = casesFromDraft(draft());
  assert.equal(c.field, 'stem');
  assert.equal(c.pairs.length, 1);
  assert.equal(c.pairs[0].after, '2\\sqrt{3}');
  assert.equal(c.rulesVersion, 'rTEST1');
  assert.deepEqual(casesFromDraft(draft({ change_log: [edit('$a$', '$b$', 1), {
    field: 'stem', from: 'x', to: 'y', source: 'ai', at: 2,
  }] })).length, 1, 'AI 改的不算老师案例');
  const bad = casesFromDraft(draft({ change_log: [edit('$a$ + $b$', '$c$')] }));
  assert.equal(bad.length, 0, '前后公式数对不上，整条丢弃，不按顺序硬套');
});

await test('攒库：去重、按次数排序，记录规则版本', () => {
  const drafts = [
    draft({ id: 'a', change_log: [edit('$2√3$', '$2\\sqrt{3}$', 10)] }),
    draft({ id: 'b', change_log: [edit('$2√3$', '$2\\sqrt{3}$', 20)] }), // 同样修正去重
    draft({ id: 'c', change_log: [edit('$√2$', '$\\sqrt{2}$', 30)] }),
  ];
  const lib = buildCaseLibrary(drafts);
  assert.equal(lib.total, 2);
  assert.equal(lib.groups.length, 1);
  assert.equal(lib.groups[0].count, 2);
  assert.ok(lib.rulesVersion);
});

await test(`不足 ${CASE_MIN_COUNT} 条不喂，明确说未就绪`, () => {
  const lib = buildCaseLibrary([draft()]);
  const sel = selectExamples(lib, { fingerprint: shapeFingerprint(draft()) });
  assert.equal(sel.source, 'none');
  assert.deepEqual(sel.examples, []);
  assert.match(sel.reason, /未就绪/);
  assert.equal(formatCaseExamples(sel.examples), '');
  assert.match(caseLibraryLine(sel), /未就绪/);
});

await test('同形态够数走 exact，同来源同特征可降级 shape，仍不够就空', () => {
  const fp = shapeFingerprint(draft());
  const three = [10, 20, 30].map((at, i) => draft({ id: `d${i}`, change_log: [edit(`$√${i}$`, `$\\sqrt{${i}}$`, at)] }));
  const lib = buildCaseLibrary(three);
  assert.equal(lib.total, 3);
  const exact = selectExamples(lib, { fingerprint: fp });
  assert.equal(exact.source, 'exact');
  assert.equal(exact.examples.length, 3);
  const near = selectExamples(lib, { fingerprint: fp.replace('formula-empty', 'none') });
  assert.equal(near.source, 'shape');
  const far = selectExamples(lib, { fingerprint: 'pdf|frac|none' });
  assert.equal(far.source, 'none');
});

await test('案例段有显式免责声明，没案例时 prompt 一字不变', () => {
  const sel = selectExamples(buildCaseLibrary([
    [10, 20, 30].map((at, i) => draft({ id: `d${i}`, change_log: [edit(`$√${i}$`, `$\\sqrt{${i}}$`, at)] })),
  ].flat()), { fingerprint: shapeFingerprint(draft()) });
  const section = formatCaseExamples(sel.examples);
  assert.match(section, /既往修正案例/);
  assert.match(section, /不要照抄/);
  assert.match(section, /以你看到的图片为准/);
  const before = buildFormulaMessages({ text: '求 $x$' });
  const after = buildFormulaMessages({ text: '求 $x$', caseSection: section });
  assert.equal(before[0].content, `${FORMULA_PROMPT}\n\n--- 老师现在录入的文字 ---\n求 $x$`);
  assert.ok(after[0].content.includes(section));
});

await test('真实链路：老师改一次公式，下次就能从草稿里攒成案例', async () => {
  await data.open({ adapter: createMemoryAdapter() });
  await seedDemo(auth);
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await proof.addDrafts([{
    no: 3, stem: '求 $2√3$ 的值', type: 'fill', subject: 'math',
    source_file: '2023.docx', sourceText: '求 $2√3$ 的值',
  }]);
  const [d] = await proof.list();
  await proof.update(d.id, { stem: '求 $2\\sqrt{3}$ 的值' });
  const { rows } = await data.list('draft', { limit: 500 });
  const lib = buildCaseLibrary(rows);
  assert.equal(lib.total, 1);
  assert.equal(lib.groups[0].cases[0].pairs[0].after, '2\\sqrt{3}');
});

console.log(`\n通过 ${passed} 项\n`);
