// 真题三标签（年份/春考夏考/地区）落地的静态锁：确保录入/入库/筛选/展示五处接线齐全。
// 这些是"改一处漏一处"的高危点（尤其 OCR 入库白名单），用源码断言守住。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
console.log('\n真题三标签接线测试\n');

await test('共享常量模块：值域与中文映射齐全', async () => {
  const m = await import('../src/modules/bank/exam-meta.js');
  assert.deepEqual(m.EXAM_TYPES.map(([v]) => v), ['', 'spring', 'summer']);
  assert.equal(m.examTypeLabel('summer'), '夏季高考');
  assert.equal(m.examTypeLabel('spring'), '春季高考');
  assert.equal(m.examTypeLabel(''), '');
  assert.equal(m.yearOptions('2030').includes('2030'), true, '选中年份不在默认区间时要补进去');
  assert.equal(m.REGIONS.includes('山东'), true);
});

await test('数据层 save 落库三字段 + list 过滤 + 真题归档判定导出', async () => {
  const s = read('../src/modules/bank/index.js');
  assert.match(s, /year: q\.year \?\? ''/);
  assert.match(s, /examType: q\.examType \?\? ''/);
  assert.match(s, /region: q\.region \?\? ''/);
  assert.match(s, /if \(year\) out = out\.filter/);
  assert.match(s, /if \(examType\) out = out\.filter/);
  assert.match(s, /if \(region\) out = out\.filter/);
  assert.match(s, /export function isRealExamQuestion/);
  assert.match(s, /scope === 'real'.*isRealExamQuestion/s);
});

await test('编辑器：表单三控件 + newQuestion 默认值 + collect 收集', async () => {
  const ed = read('../src/screens/bank/question-editor.js');
  assert.match(ed, /data-e="year"/);
  assert.match(ed, /data-e="examType"/);
  assert.match(ed, /data-e="region"/);
  assert.match(ed, /year: '', examType: '', region: ''/);
  const cm = read('../src/screens/bank/editor-model.js');
  assert.match(cm, /year: String\(e\.year/);
  assert.match(cm, /examType: e\.examType/);
  assert.match(cm, /region: String\(e\.region/);
});

await test('OCR 入库链：校对页控件 + collectDraft + approve 白名单（最易漏）', async () => {
  const proof = read('../src/screens/proof.js');
  assert.match(proof, /data-meta="year"/);
  assert.match(proof, /data-meta="examType"/);
  assert.match(proof, /data-meta="region"/);
  const frag = read('../src/screens/proof/fragments.js');
  assert.match(frag, /year: main\.querySelector\('\[data-meta="year"\]'\)/);
  assert.match(frag, /examType: main\.querySelector\('\[data-meta="examType"\]'\)/);
  assert.match(frag, /region: main\.querySelector\('\[data-meta="region"\]'\)/);
  const approve = read('../src/modules/proof/index.js');
  assert.match(approve, /year: merged\.year \?\? ''/);
  assert.match(approve, /examType: merged\.examType \?\? ''/);
  assert.match(approve, /region: merged\.region \?\? ''/);
});

await test('筛选 UI：三个 data-f 下拉 + 试卷归档入口按钮', async () => {
  const bankJs = read('../src/screens/bank.js');
  assert.match(bankJs, /data-f="year"/);
  assert.match(bankJs, /data-f="examType"/);
  assert.match(bankJs, /data-f="region"/);
  const tb = read('../src/screens/bank/toolbar.js');
  assert.match(tb, /data-open-archive/);
  assert.match(tb, /试卷归档/);
  assert.doesNotMatch(tb, /真题归档/, '旧文案「真题归档」已改名');
  assert.match(bankJs, /goScreen\('paper-archive'\)/, '入口切到独立归档页面（非弹窗）');
});

await test('展示层：列表角标与预览弹窗都显示考试类型/地区', async () => {
  const cards = read('../src/screens/bank/cards.js');
  assert.match(cards, /examMetaBadges/);
  assert.match(cards, /examTypeLabel\(r\.examType\)/);
  const views = read('../src/screens/bank/views.js');
  assert.match(views, /examTypeLabel\(q\.examType\)/);
  assert.match(views, /q\.region \?/);
});

await test('状态条 chip：三字段有中文名', async () => {
  const q = read('../src/modules/bank/query.js');
  assert.match(q, /year: '年份', examType: '考试类型', region: '地区'/);
});

console.log(`\n通过 ${passed} 项\n`);
