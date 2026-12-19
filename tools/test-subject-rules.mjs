// P0/P1 分科目规则行为级回归：不依赖真实服务，内存 adapter + mock fetch 即可跑。
// 锁住 5 类问题：静默改数学、混合卷错标、全部科目看不到、去重跨学科、云同步丢字段。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as subject from '../src/modules/subject/index.js';
import { detectSubjectHits, CUT_PROFILES } from '../src/modules/importer/profiles.js';
import { fromCard, toCard } from '../src/modules/importer/card.js';
import { summarizeInventory } from '../src/modules/bank/inventory.js';
import { seedDemo } from './fixtures-demo.mjs';

const KEY = 'tiku.cloud.config';
const store = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true, writable: true,
  value: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  },
});
Object.defineProperty(globalThis, 'CustomEvent', {
  configurable: true, writable: true,
  value: class extends Event { constructor(type, o = {}) { super(type, o); this.detail = o.detail ?? null; } },
});
Object.defineProperty(globalThis, 'dispatchEvent', { configurable: true, writable: true, value: () => {} });
let pushed = null;
Object.defineProperty(globalThis, 'fetch', {
  configurable: true, writable: true,
  value: async (url, opts) => {
    if (String(url).includes('/api/sync/push')) pushed = JSON.parse(opts.body);
    return new Response(JSON.stringify({ accepted: [], changes: [], cursor: 1 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  },
});

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
};
console.log('\nP0/P1 分科目规则行为级回归\n');

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

const mk = (stem, extra = {}) => bank.save({
  type: 'fill', stem, difficulty: 'medium', parts: [{ answer: '1' }], subject: 'math', ...extra,
});

/* ---------------- P0-1 枚举收口 ---------------- */
await test('P0-1 未注册科目不再回退 math，而是 unclassified', () => {
  assert.equal(subject.normalizeSubject('physics'), 'unclassified');
  assert.equal(subject.normalizeSubject(''), 'unclassified');
  assert.equal(subject.normalizeSubject('math'), 'math');
  assert.equal(subject.normalizeSubject('chinese'), 'chinese');
  assert.equal(subject.displaySubject(''), 'math', '显示层仍可兜底，但不写库');
});

await test('P0-1 tagSubject 保真原判定值', () => {
  assert.deepEqual(subject.tagSubject('physics'), { subject: 'unclassified', subjectRaw: 'physics' });
  assert.deepEqual(subject.tagSubject('english'), { subject: 'english', subjectRaw: '' });
});

await test('P0-1 切题档位与可入库枚举共用一套注册科目', () => {
  for (const id of subject.SUBJECT_IDS.filter((x) => x !== subject.UNCLASSIFIED_SUBJECT)) {
    assert.ok(CUT_PROFILES.includes(id), `切题档位漏了 ${id}`);
  }
});

await test('P0-1 splitPaper 物理卷每题标未分类且保留 physics', () => {
  const text = ['1. 一个物体受力 F=10N，求加速度', '2. 电路中电阻 R=5Ω，求电流', '3. 光的折射角是多少'].join('\n');
  const sp = importer.splitPaper(text, { subject: 'physics' });
  assert.ok(sp.questions.length >= 2);
  assert.ok(sp.questions.every((q) => q.subject === 'unclassified' && q.subjectRaw === 'physics'));
});

await test('P0-1 混合卷能报出多科关键词（导入页据此提示）', () => {
  const hits = detectSubjectHits('数学 函数 语文 作文');
  assert.ok(hits.includes('math') && hits.includes('chinese'));
});

/* ---------------- P0-2 禁止静默改写 ---------------- */
await test('P0-2 bank.save 物理题落库不是 math，且原值可查', async () => {
  const r = await mk('物理专用题干：求合力', { subject: 'physics' });
  const q = await bank.get(r.id);
  assert.equal(q.subject, 'unclassified');
  assert.equal(q.subjectRaw, 'physics');
});

await test('P0-2 校对页改成正式科目后，原判定值被清掉', async () => {
  const r = await mk('化学题干：配平方程', { subject: 'chemistry', subjectRaw: 'chemistry' });
  const q0 = await bank.get(r.id);
  assert.equal(q0.subjectRaw, 'chemistry');
  const r2 = await bank.save({ ...q0, subject: 'chinese', subjectRaw: 'chemistry' });
  const q = await bank.get(r2.id);
  assert.equal(q.subject, 'chinese');
  assert.equal(q.subjectRaw, '');
});

await test('P0-4 missingFields 把「未分类」列为必填提示', () => {
  assert.ok(bank.missingFields({ subject: 'unclassified', grade: '高一', type: 'fill', difficulty: 'easy', source: '真题' }).some((x) => x.includes('学科')));
});

/* ---------------- P1-5 全部科目筛选 ---------------- */
await test('P1-5 subject=all 或数组都能查，老数据按显示层兜底', async () => {
  await mk('数学盘点题 A', { subject: 'math' });
  await mk('语文盘点题 B', { subject: 'chinese' });
  await mk('盘点题：没有科目字段的老数据', { subject: '' });
  const all = await bank.list({ subject: 'all', limit: 5000 });
  assert.ok(all.rows.some((q) => q.stem === '数学盘点题 A'));
  assert.ok(all.rows.some((q) => q.stem === '语文盘点题 B'));
  assert.ok(all.total >= 3);
  const arr = await bank.list({ subject: ['math', 'chinese'], limit: 5000 });
  assert.ok(arr.rows.some((q) => q.subject === 'math'));
  assert.ok(arr.rows.some((q) => q.subject === 'chinese'));
  assert.ok(!arr.rows.some((q) => q.subject === 'unclassified'));
});

await test('P1-5 未分类题可以单独筛出来', async () => {
  const r = await bank.list({ subject: 'unclassified', limit: 5000 });
  assert.ok(r.rows.some((q) => q.subject === 'unclassified'));
  assert.ok(r.rows.every((q) => q.subject === 'unclassified' || !q.subject));
});

/* ---------------- P1-7 去重键与学科 ---------------- */
await test('P1-7 dedupeKey 含学科，跨学科不比对', () => {
  assert.notEqual(bank.dedupeKey({ subject: 'math', stem: '1+1=' }), bank.dedupeKey({ subject: 'chinese', stem: '1+1=' }));
  assert.equal(bank.sameSubject({ subject: 'math' }, { subject: 'chinese' }), false);
  assert.equal(bank.sameSubject({ subject: 'math' }, { subject: 'math' }), true);
  assert.equal(bank.sameSubject({ subject: 'unclassified' }, { subject: 'math' }), true, '未分类算未知，仍参与比对');
  assert.equal(bank.sameSubject({ subject: '' }, { subject: 'math' }), true, '老数据仍参与比对');
});

await test('P1-7 similarityCheck 不把同题干跨科题判成重复', async () => {
  const shared = '跨学科同题干：求下列式子的值';
  await mk(shared, { subject: 'math' });
  const r = await bank.similarityCheck({ id: 'new', stem: shared, options: [], subject: 'chinese' });
  assert.ok(!r.matches.some((m) => m.stem === shared));
});

await test('P1-6 pickByConcepts 可以按科目限定抽题', async () => {
  const r = await bank.pickByConcepts({ subject: 'chinese', count: 50 });
  assert.ok(r.questions.length >= 1);
  assert.ok(r.questions.every((q) => q.subject === 'chinese'));
});

/* ---------------- P0-4 / P1-6 题卡、编辑器、盘点 ---------------- */
await test('P0-4 fromCard 不丢题卡级科目', () => {
  const card = toCard({ subject: 'english', questions: [{ stem: 'Choose the right answer', type: 'choice', options: ['A. a', 'B. b'] }] });
  const qs = fromCard(card);
  assert.equal(qs[0].subject, 'english');
});

await test('P0-4 fromCard 没有科目时诚实标未分类', () => {
  const card = toCard({ questions: [{ stem: '没有科目的题', type: 'fill' }] });
  assert.equal(fromCard(card)[0].subject, 'unclassified');
});

await test('P0-4 编辑抽屉科目下拉带 selected，不会误显示数学', () => {
  const html = subject.subjectOptionsHtml('chinese');
  assert.match(html, /value="chinese" selected/);
  assert.doesNotMatch(html, /value="math" selected/);
});

await test('P1-6 盘点纯函数给出科目/题型/知识点分布与双口径', () => {
  const r = summarizeInventory([
    { id: '1', subject: 'math', type: 'fill', conceptIds: ['c1'], visibility: 'private' },
    { id: '2', subject: 'math', type: 'choice', conceptIds: ['c1'], visibility: 'school' },
    { id: '3', subject: 'unclassified', subjectRaw: 'physics', type: 'fill', visibility: 'private' },
    { id: '4', subject: '', type: 'fill', visibility: 'private' },
    { id: '5', subject: 'math', type: 'fill', stage: 'retired' },
  ], { conceptNames: { c1: '函数' } });
  assert.equal(r.total, 4, '停用题不计入');
  assert.equal(r.privateCount, 3);
  assert.equal(r.sharedCount, 1);
  assert.equal(r.bySubject.find((x) => x.id === 'math').count, 3, '空 subject 按数学显示');
  assert.equal(r.unclassified.count, 1);
  assert.equal(r.unclassified.raw[0].raw, 'physics');
  assert.equal(r.byConcept[0].name, '函数');
  assert.equal(r.missingSubject, 1);
});

/* ---------------- UI 落地（源码级，防回潮） ---------------- */
await test('P0-3 校对页有逐题/整批改学科，导入页有多科提示', () => {
  const proof = readFileSync('src/screens/proof.js', 'utf8') + readFileSync('src/screens/proof/toolbar.js', 'utf8') + readFileSync('src/screens/proof/batch-result.js', 'utf8') + readFileSync('src/screens/proof/dialogs.js', 'utf8') + readFileSync('src/screens/proof/fragments.js', 'utf8');
  assert.match(proof, /data-meta="subject"/);
  assert.match(proof, /data-apply-subject-all/);
  const imp = readFileSync('src/screens/import.js', 'utf8') + readFileSync('src/screens/import/batch.js', 'utf8') + readFileSync('src/screens/import/answer-fix.js', 'utf8') + readFileSync('src/screens/import/answers-ui.js', 'utf8');
  assert.match(imp, /data-subject-hint/);
  assert.match(imp, /data-import-subject-btn="auto"/);
  const batch = readFileSync('src/screens/import/batch.js', 'utf8');
  assert.match(batch, /data-row-subject/);
  assert.match(batch, /subject: el\.querySelector/);
});

await test('P1-5 题库工具栏有全部科目，组卷/刷题可传学科', () => {
  const toolbar = readFileSync('src/screens/bank/toolbar.js', 'utf8');
  assert.match(toolbar, /includeAll: true/);
  const drill = readFileSync('src/modules/drill/index.js', 'utf8');
  assert.match(drill, /pickByConcepts\([^)]*subject/);
  const compose = readFileSync('src/modules/compose/index.js', 'utf8');
  assert.match(compose, /pickByConcepts\([^)]*subject/);
});

/* ---------------- P1-7 科目变更后的云同步 ---------------- */
await test('P1-7 改了科目再 push，payload 原样带上新科目与原值', async () => {
  const r = await mk('云同步科目变更题', { subject: 'math' });
  const q0 = await bank.get(r.id);
  await data.put('question', { id: q0.id, subject: 'chinese', subjectRaw: '' });
  await data.put('question', { id: q0.id, subject: 'unclassified', subjectRaw: 'history' });
  store.set(KEY, JSON.stringify({ token: 'tok', user: { id: 'u1' }, class: { id: 'c1' }, cursor: 0, authExpired: false }));
  const cloud = await import('../src/modules/cloud-client/index.js');
  pushed = null;
  await cloud.pushMine();
  assert.ok(pushed?.changes?.length, '没有发出 push');
  const hit = pushed.changes.find((c) => c.entityId === q0.id);
  assert.ok(hit, 'push 里找不到这道题');
  assert.equal(hit.payload.subject, 'unclassified');
  assert.equal(hit.payload.subjectRaw, 'history');
});

await test('P1-7 pull 回来的未分类题不会被改写成数学', async () => {
  const r = await bank.save({
    type: 'fill', stem: '云端拉回的未分类题', difficulty: 'medium',
    parts: [{ answer: '1' }], subject: 'unclassified', subjectRaw: 'geography',
  });
  const q = await bank.get(r.id);
  assert.equal(q.subject, 'unclassified');
  assert.equal(q.subjectRaw, 'geography');
});

console.log(`\n通过 ${passed} 项\n`);
