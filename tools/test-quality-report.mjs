// 第 0 批 · 录入质量报告（src/modules/importer/quality-report.js）
// 用法：node tools/test-quality-report.mjs
// 六指标：题数 / 缺号 / 公式渲染 / 图文绑定 / 重复题 / 空缺字段。
// 重点测「拿不到的数不能编」——没有 KaTeX、没有配图时必须落 na，而不是 0% 或 100%。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildQualityReport, imageBinding, missingNumbers, countSourceNos, emptyFields, reportWarnings, TARGETS,
} from '../src/modules/importer/quality-report.js';
import { sourceQuestionNos } from '../src/modules/importer/text-coverage.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const row = (report, key) => report.rows.find((r) => r.key === key);

console.log('\n录入质量报告（六指标）\n');

/* ---------- 单项统计 ---------- */

await test('题号：1..max 里缺的号按升序返回', () => {
  assert.deepEqual(missingNumbers([{ no: '1' }, { no: '3' }, { no: '5' }]), [2, 4]);
  assert.deepEqual(missingNumbers([{ no: '1' }, { no: '2' }]), []);
  assert.deepEqual(missingNumbers([]), []);
});

await test('题号：拆分题 12-2 算 12 号，不会误报缺 12', () => {
  assert.deepEqual(missingNumbers([{ no: '11' }, { no: '12' }, { no: '12-2' }, { no: '13' }]), []);
});

await test('原文题号数：只认行首编号，正文里的"0.25"不算', () => {
  const text = '1. 第一题\n2、第二题\n0.25 不是题号\n3．第三题';
  assert.equal(countSourceNos(text), 3);
});

await test('真实题号（题目区）：解析区的 25. 26. 不算，卷头前言不算', () => {
  const lines = [
    '这是卷头说明文字，目的做一个通用的题库工具',
    '1. 第一题',
    '2. 第二题',
    '【详解】',
    '25. 排比句式的作用',   // 解析区自带题号，不能算进题目区
    '26. ①交代了背景',
  ];
  const r = sourceQuestionNos(lines);
  assert.deepEqual(r.numbers, [1, 2]);
  assert.equal(r.checked, true);
  assert.equal(r.hardFrom, -1);  // 没有「参考答案」硬边界
});

await test('真实题号：参考答案之后全是答案区，一个题号都不算', () => {
  const lines = [
    '1. 第一题',
    '2. 第二题',
    '参考答案与评分要点',
    '1. A',
    '2. B',
    '3. C',   // 答案区里冒出来的 3. 不能算题目区有第 3 题
  ];
  assert.deepEqual(sourceQuestionNos(lines).numbers, [1, 2]);
});

await test('空字段：答案 / 解析 / 知识点 分开数', () => {
  const r = emptyFields([
    { stem: 'a', answer: 'A', solution: '略', tags: ['x'] },
    { stem: 'b', answer: '', solution: '', tags: [] },
  ]);
  assert.equal(r.total, 2);
  assert.deepEqual(r.miss, { answer: 1, solution: 1, tags: 1 });
  assert.equal(r.rate.answer, 50);
});

await test('图文绑定：公式图 / WMF 占位 / 空白小图都不算图；没挂到题的图不算绑定', () => {
  const big = (c) => `data:image/png;base64,${c.repeat(700)}`;
  const images = [
    { kind: 'image', dataUrl: big('A') },                       // 0 正常图，被第 1 题用了
    { kind: 'image', dataUrl: big('B') },                       // 1 正常图，没人用
    { kind: 'formula', dataUrl: big('C') },                     // 2 公式图，不计入
    { kind: 'image', dataUrl: 'data:image/svg+xml;base64,DDD' }, // 3 WMF 占位，不计入
    { kind: 'image', dataUrl: 'data:image/png;base64,AAAA' },   // 4 空白间隔小图，不计入
  ];
  const qs = [{ stem: '如图[[IMG:0]]', options: [] }];
  const r = imageBinding(qs, images);
  assert.deepEqual(r, { read: 2, bound: 1 });
});

/* ---------- 六行报告 ---------- */

const questions = [
  { no: '1', stem: '设 $x^2=1$，求 $x$。', options: [], answer: '$x=\\pm 1$', solution: '略', tags: ['方程'] },
  { no: '2', stem: '如图，求面积。', options: ['A. $1$', 'B. $2$'], answer: 'A', solution: '', tags: [] },
  { no: '4', stem: '已知 $\\bad$，求值。', options: [], answer: '', solution: '', tags: [] },
];
const math = { checked: true, total: 5, ok: 4, rate: 80, failed: [{ latex: '\\bad' }], perQuestion: [0, 0, 1] };

await test('题数差（真实口径）：题目区有 1~4、只切出 1/2/4 → 报真缺 3，不数解析区', () => {
  const lines = [
    '1. 第一题', '2. 第二题', '3. 第三题', '4. 第四题',
    '参考答案', '25. 甲', '26. 乙',
  ];
  const qs = [
    { no: '1', stem: 'a', answer: 'A' },
    { no: '2', stem: 'b', answer: 'B' },
    { no: '4', stem: 'd', answer: 'D' },
  ];
  const r = buildQualityReport({ questions: qs, sourceLines: lines, math });
  const rowCount = row(r, 'count');
  assert.equal(r.numbers.countBasis, 'source-lines');
  assert.deepEqual(r.numbers.neverCut, [3]);
  assert.match(rowCount.text, /原文题目区 4 道题号/);  // 不是 6 个（解析区不算）
  assert.match(rowCount.hint, /有 1 道题号/);
  assert.match(rowCount.hint, /（3）/);  // 缺的是第 3 题，括号里写清题号
  assert.equal(rowCount.level, 'warn');  // 精确对账：真缺 1 道也要提醒，不吞进容差
});

await test('题数差（真实口径）：只读一节题号 11~13 不误报缺 1~10', () => {
  const lines = ['11. 第十一题', '12. 第十二题', '13. 第十三题'];
  const qs = ['11', '12', '13'].map((n) => ({ no: n, stem: 'x', answer: 'A' }));
  const r = buildQualityReport({ questions: qs, sourceLines: lines, math });
  assert.deepEqual(r.numbers.neverCut, []);
  assert.equal(row(r, 'count').level, 'ok');
});

await test('题数差（真实口径）：没传 sourceLines 时退回旧口径，老测试不受影响', () => {
  const r = buildQualityReport({ questions, sourceText: '1. a\n2. b\n3. c\n4. d', math });
  assert.equal(r.numbers.countBasis, 'row-nos');
  assert.deepEqual(r.numbers.neverCut, []);
  assert.match(row(r, 'count').text, /原文约 4 个题号/);
});

await test('六指标顺序固定，纵深校验（对象覆盖/漏读文字）排在后面', () => {
  const r = buildQualityReport({ questions, sourceText: '1. a\n2. b\n3. c\n4. d', images: [], math });
  // 前六项是行业口径的六指标，位置不能动（报告卡按 key 取，别处也按顺序读）
  assert.deepEqual(r.rows.slice(0, 6).map((x) => x.key), ['count', 'missing', 'formula', 'image', 'duplicate', 'empty']);
  // 纵深校验排在后面：第 1 批的对象覆盖/漏读文字 + 归属一致（三因子抓解析串题）。
  // 没有传入数据时是 na，不会把报告拉成 bad。
  assert.deepEqual(r.rows.slice(6).map((x) => x.key), ['objects', 'attribution', 'coverage']);
  assert.equal(r.rows[6].level, 'na');
  assert.equal(r.rows[7].level, 'na');
  assert.equal(r.rows[8].level, 'na');
});

await test('题数：切出 3、原文约 10 → 差得多，判 bad 并写清差几题', () => {
  const ten = Array.from({ length: 10 }, (_, i) => `${i + 1}. x`).join('\n');
  const r = buildQualityReport({ questions, sourceText: ten, math });
  const countRow = row(r, 'count');
  assert.match(countRow.text, /切出 3 题/);
  assert.match(countRow.text, /10 个题号/);
  assert.equal(countRow.level, 'bad');
  assert.match(countRow.hint, /少 7 题/);
});

await test('题数：只差 1 题（在容差内）不判问题，level=ok', () => {
  const ten = Array.from({ length: 10 }, (_, i) => `${i + 1}. x`).join('\n');
  const seven = Array.from({ length: 9 }, (_, i) => ({ no: String(i + 1), stem: 'a', answer: 'A' }));
  const r = buildQualityReport({ questions: seven, sourceText: ten, math });
  assert.equal(row(r, 'count').level, 'ok');   // 差 1 题在容差内（容差至少 1 题）
});

await test('缺号：3 号没切出来 → 行里直接写出来', () => {
  const r = buildQualityReport({ questions, sourceText: '1. a\n2. b\n3. c\n4. d', math });
  assert.equal(row(r, 'missing').value, '1');
  assert.match(row(r, 'missing').text, /缺 3/);
});

await test('公式：80% 低于 98% 目标 → bad，且文案给到 ok/total', () => {
  const r = buildQualityReport({ questions, math });
  const f = row(r, 'formula');
  assert.equal(f.level, 'bad');
  assert.equal(f.value, '80%');
  assert.match(f.text, /4\/5/);
  assert.match(f.hint, new RegExp(`≥${TARGETS.formulaRender}`));
});

await test('公式：没有 KaTeX（math.checked=false）→ 显示"未校验"，不是 0% 也不是 100%', () => {
  const r = buildQualityReport({ questions, math: { checked: false, total: 5, ok: 0, rate: null } });
  const f = row(r, 'formula');
  assert.equal(f.value, '未校验');
  assert.equal(f.level, 'na');
  assert.match(f.text, /没有 KaTeX/);
});

await test('公式：整卷没公式 → 显示"这套题里没有公式"，不报 0%', () => {
  const r = buildQualityReport({ questions: [{ no: '1', stem: '纯文字', answer: '对' }], math: { checked: true, total: 0, ok: 0, rate: null } });
  assert.equal(row(r, 'formula').value, '—');
  assert.equal(row(r, 'formula').level, 'na');
});

await test('图文：没有配图 → na，不假装 100%', () => {
  const r = buildQualityReport({ questions, images: [], math });
  assert.equal(row(r, 'image').level, 'na');
  assert.equal(row(r, 'image').value, '—');
});

await test('图文：读到 2 张、挂上 1 张 → 50%，bad', () => {
  const images = [
    { kind: 'image', dataUrl: `data:image/png;base64,${'A'.repeat(700)}` },
    { kind: 'image', dataUrl: `data:image/png;base64,${'B'.repeat(700)}` },
  ];
  const raw = [{ no: '2', stem: '如图[[IMG:0]]' }];
  const r = buildQualityReport({ questions, rawQuestions: raw, images, math });
  assert.equal(row(r, 'image').value, '50%');
  assert.equal(row(r, 'image').level, 'bad');
});

await test('重复：3 题里删掉 1 道 → 25%，bad', () => {
  const r = buildQualityReport({ questions, duplicatesRemoved: 1, math });
  const d = row(r, 'duplicate');
  assert.match(d.text, /去掉 1 道重复题/);
  assert.equal(d.level, 'bad');
  assert.equal(d.value, '25%');
});

await test('重复：20 题删掉 1 道 → 5% 以内只提醒', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ no: String(i + 1), stem: 'a', answer: 'A', solution: 's', tags: ['x'] }));
  const r = buildQualityReport({ questions: many, duplicatesRemoved: 1, math });
  assert.equal(row(r, 'duplicate').level, 'warn');
});

await test('空字段：有题没答案 → bad；答案全有只是解析缺 → 不当成问题', () => {
  const bad = buildQualityReport({ questions, math });
  assert.equal(row(bad, 'empty').level, 'bad');
  const ok = buildQualityReport({
    questions: [
      { no: '1', stem: 'a', answer: 'A', solution: '', tags: ['x'] },
      { no: '2', stem: 'b', answer: 'B', solution: '略', tags: ['y'] },
    ],
    math,
  });
  assert.equal(row(ok, 'empty').level, 'warn');   // 解析缺 50%，只提醒不判死
});

await test('整体等级取最差的一项（有一项 bad 就是 bad）', () => {
  const r = buildQualityReport({ questions, math });
  assert.equal(r.level, 'bad');
});

/* ---------- 给 warnings 用的摘要 ---------- */

await test('reportWarnings：公式渲染不达标 / 有图没挂上，各出一条', () => {
  const images = [
    { kind: 'image', dataUrl: `data:image/png;base64,${'A'.repeat(700)}` },
    { kind: 'image', dataUrl: `data:image/png;base64,${'B'.repeat(700)}` },
  ];
  const r = buildQualityReport({ questions, rawQuestions: [{ no: '2', stem: '[[IMG:0]]' }], images, math });
  const w = reportWarnings(r);
  assert.equal(w.length, 2);
  assert.match(w[0], /公式渲染不出来/);
  assert.match(w[1], /没挂到题上/);
});

await test('reportWarnings：没 KaTeX 时不许报"公式渲染失败"', () => {
  const r = buildQualityReport({ questions, math: { checked: false, total: 5, ok: 0, rate: null } });
  assert.deepEqual(reportWarnings(r), []);
});

/* ---------- 接线：报告要真出现在结果页，看原页要真按凭证决定 ---------- */

const read = (f) => readFileSync(f, 'utf8');

await test('接线：导入结果页渲染六指标卡（不是只算不显示）', () => {
  const src = read('src/screens/import.js');
  assert.match(src, /qualityReportHtml/);
  assert.match(src, /qualityReportHtml\(r\.qualityReport\)/);
  assert.match(src, /\$\{qualityReportHtml/);
});

await test('接线：卡片样式在 app.css 里（.qr-card / .qr-item.bad）', () => {
  const css = read('src/ui/app.css');
  assert.match(css, /\.qr-card/);
  assert.match(css, /\.qr-item\.bad/);
});

await test('接线：校对页有「看原页」挂点，且按凭证决定显不显示', () => {
  const proof = read('src/screens/proof.js');
  assert.match(proof, /data-page-slot/);
  assert.match(proof, /canShowSourcePage/);
  // 2026-11-21：看原页和「AI 认公式」共用同一个挂点，一起挂在 mountPageTools 里
  assert.match(proof, /mountPageTools\(main, d\)/);
  const mod = read('src/screens/proof/source-page.js');
  assert.match(mod, /Word 没有页面图/);
  assert.match(mod, /renderPdfPage/);
});

await test('接线：回读失败写进草稿，校对页自动检查会报', () => {
  assert.match(read('src/modules/importer/build-draft.js'), /mathFailed/);
  assert.match(read('src/modules/proof/index.js'), /mathFailed/);
  assert.match(read('src/modules/proof/audit.js'), /公式渲染不出来/);
});

await test('接线：原文凭证按类型存（PDF 有上限，Word 不存页面图）', () => {
  const src = read('src/modules/importer/index.js');
  assert.match(src, /saveSourceDoc\(fileName \|\| source, bytes, \{ kind: 'docx' \}\)/);
  assert.match(src, /kind: 'pdf', maxBytes/);
  assert.match(src, /saveSourceImage/);
});

console.log(`\n共 ${passed} 项通过${process.exitCode ? '，有失败' : ''}`);
