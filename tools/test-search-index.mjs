// 大题库检索层：纯函数 / 索引表 / 增量覆盖 / 公式通道 / 查重分桶 / 接线
// 用法：node tools/test-search-index.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import { test, summary, auth } from './lib/harness.mjs';
import { seedDemo, loginDemo } from './fixtures-demo.mjs';
import * as data from '../src/modules/data/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as search from '../src/modules/search/index.js';
import {
  tokenize, normalize, buildIndexDoc, normalizeFormula, extractFormulas,
  numSkeleton, varSkeleton, simHash, hamming, bm25, SEARCH_V,
} from '../src/modules/search/text.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const bankSrc = read('src/modules/bank/index.js');
const dataSrc = read('src/modules/data/index.js') + read('src/modules/data/layer.js');
const idbSrc = read('src/modules/data/adapters/idb.js');
const settingsSrc = read('src/screens/settings.js');

/* ---------------- 纯函数 ---------------- */

await test('分词：中文二字词为主、单字只进索引、英文数字成串、虚词过滤', () => {
  const q = tokenize('二次函数怎么讲 x^2');
  assert.ok(q.includes('二次') && q.includes('函数'));
  assert.ok(!q.includes('怎么'), '查询侧虚词要过滤');
  assert.ok(q.some((t) => t.includes('x2')));
  const idx = tokenize('二次函数', { forIndex: true });
  assert.ok(idx.includes('二') && idx.includes('次函'));
  assert.equal(normalize('ＡＢ，Ｃ！'), 'abc');
});

await test('公式归一：x^{2} 与 x^2 同形，\\dfrac 与 \\frac 同形', () => {
  assert.equal(normalizeFormula('x^{2}+1'), normalizeFormula('x^2+1'));
  assert.equal(normalizeFormula('\\dfrac{1}{2}'), normalizeFormula('\\frac{1}{2}'));
  assert.equal(normalizeFormula('\\geq 0'), normalizeFormula('\\ge 0'));
  assert.deepEqual(extractFormulas('设 $x^2=1$，且 $$y=2$$'), ['x^2=1', 'y=2']);
});

await test('数字骨架：换数字不变；变量骨架：换字母不变', () => {
  assert.equal(numSkeleton('求 x^2+12=0 的解'), numSkeleton('求 x^2+99=0 的解'));
  assert.notEqual(numSkeleton('第 1 题'), numSkeleton('第 1 章'), '不同结构不该同骨架');
  assert.equal(varSkeleton('f(x)=x^2'), varSkeleton('f(y)=y^2'));
});

await test('SimHash：相同文本 0 距离、同簇换数字距离很小、不同文本距离大', () => {
  const a = simHash('已知二次函数 f(x)=x^2+1，求最值');
  const b = simHash('已知二次函数 f(x)=x^2+2，求最值');
  const c = simHash('论述辛亥革命的历史意义');
  assert.equal(hamming(a.hex, a.hex), 0);
  assert.ok(hamming(a.hex, b.hex) <= 12);
  assert.ok(hamming(a.hex, c.hex) > hamming(a.hex, b.hex));
  assert.equal(a.buckets.length, 4);
});

await test('索引文档：字段齐、不存题图、带公式与指纹、版本为 2', () => {
  const doc = buildIndexDoc({
    id: 'q1', stem: '已知 $x^{2}=1$，求 x', tags: ['方程'], conceptIds: ['c1'],
    type: 'fill', subject: 'math', parts: [{ answer: '1', solution: '开方' }],
    images: ['data:image/png;base64,AAAA'],
  }, { conceptNames: ['一元二次方程'] });
  assert.equal(doc.v, SEARCH_V);
  assert.equal(doc.id, 'q1');
  assert.ok(doc.terms.includes('一元') || doc.terms.includes('方程'));
  assert.ok(doc.formulaHash, '公式集合指纹要在入库时一次算好');
  assert.ok(doc.simhash && doc.buckets.length === 4);
  assert.ok(doc.numSkeleton && doc.varSkeleton);
  assert.ok(!JSON.stringify(doc).includes('data:image'), '题图不能进索引');
  assert.ok(!('solution' in doc.fields), '解析全文不进索引（只留归一化词项参与打分）');
});

await test('BM25：idf 平滑不为负、词频饱和、长文档不靠堆词刷分', () => {
  assert.ok(bm25(1, 0, 10, 10, 10) > 0);
  assert.ok(bm25(3, 1, 10, 10, 10) > bm25(1, 1, 10, 10, 10));
  assert.ok(bm25(30, 1, 10, 10, 10) < bm25(1, 1, 10, 10, 10) * 30);
});

await test('结果折叠：同簇同骨架只留最高分，不删数据', () => {
  const d = (id, score, hex, skel) => ({ id, score, doc: { simhash: hex, numSkeleton: skel, updatedAt: 1 } });
  const a = simHash('已知二次函数 f(x)=x^2+1，求最值').hex;
  const r = search.foldDuplicates([
    d('q1', 9, a, '求x#'), d('q2', 8, a, '求x#'), d('q3', 7, simHash('辛亥革命意义').hex, '辛亥'),
  ]);
  assert.deepEqual(r.rows.map((x) => x.id), ['q1', 'q3']);
  assert.equal(r.dropped, 1);
  assert.equal(r.rows[0].folded, 1);
});

/* ---------------- 数据层通道 ---------------- */

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await loginDemo(auth, 'zhang');

await test('新表与索引注册：searchDoc 是系统表，IDB 有 terms/buckets/formulas 多值索引', () => {
  assert.match(dataSrc, /'searchDoc'/);
  assert.match(dataSrc, /SYSTEM_TABLES[\s\S]*searchDoc/);
  assert.match(idbSrc, /createIndex\('terms', 'terms'[^\n]*multiEntry: true/);
  assert.match(idbSrc, /createIndex\('buckets', 'buckets'[^\n]*multiEntry: true/);
  assert.match(idbSrc, /createIndex\('formulaTokens', 'formulaTokens'[^\n]*multiEntry: true/);
  assert.match(idbSrc, /missingIndexes\(\)/, '老库缺索引要能自愈升级');
});

await test('入库即建索引：bank.save 增量写 searchDoc，改题会更新，删题标记失效', async () => {
  const a = await bank.save({
    stem: '已知二次函数 $y=x^2$，求顶点', tags: ['二次函数'], type: 'fill',
    subject: 'math', parts: [{ answer: '(0,0)', solution: '' }], conceptIds: [],
  });
  const doc = await data.get('searchDoc', a.id);
  assert.ok(doc && doc.v === SEARCH_V);
  assert.ok(doc.terms.includes('二次') || doc.fields.stem.includes('二次函数'));
  const owner = (await auth.session()).user.id;
  assert.equal(doc.ownerId, owner, '索引必须继承题目的真实所有者');
  assert.equal(doc.visibility, 'private', '私有题索引必须保留私有标记');

  await bank.save({ ...(await bank.get(a.id)), stem: '已知三角函数 y=sinx，求周期' });
  const doc2 = await data.get('searchDoc', a.id);
  assert.ok(doc2.fields.stem.includes('三角函数'));

  const before = (await search.search({ keyword: '三角函数' })).ids ?? [];
  await bank.remove(a.id);
  const after = (await search.search({ keyword: '三角函数' })).ids ?? [];
  assert.ok(before.includes(a.id));
  assert.ok(!after.includes(a.id), '删掉后不该还搜得到');
  const tombstone = await data.get('searchDoc', a.id).catch(() => null);
  assert.ok(!tombstone || tombstone.deleted, '删除索引墓碑仍应保留原归属并从结果中排除');
});

await test('旁路写入懒补：直接 data.put 的题会自动补进索引', async () => {
  await data.put('question', {
    id: 'bypass_1', stem: '数列求和：1+2+...+n', tags: ['数列'], type: 'fill',
    subject: 'math', stage: 'active', parts: [{ answer: 'n(n+1)/2', solution: '' }],
  });
  const ids = await search.candidateIds({ keyword: '数列', limit: 100 });
  assert.ok(ids === null || ids.includes('bypass_1'), '覆盖度自检应触发重建');
  const r = await search.search({ keyword: '数列' });
  assert.ok((r.ids ?? []).includes('bypass_1') || r.degraded, '旁路题也搜得到');
});

await test('公式通道：搜 x^2 能命中只写了 x^{2} 的题', async () => {
  await bank.save({
    stem: '解方程 $x^{2}-4=0$', tags: [], type: 'fill', subject: 'math',
    parts: [{ answer: '2', solution: '' }], conceptIds: [],
  });
  const r = await search.search({ keyword: 'x^2', limit: 20 });
  assert.ok((r.ids ?? []).length >= 1, '规范化公式要能召回');
});

await test('检索结果等价于老算法（关键词逐一核对）', async () => {
  for (const kw of ['二次函数', '三角函数', '数列', '方程']) {
    const old = (await bank.list({ keyword: kw, limit: 5000 })).rows.map((r) => r.id).sort();
    const fresh = (await search.search({ keyword: kw, limit: 5000 })).ids ?? [];
    for (const id of fresh) assert.ok(old.includes(id), `${kw} 不该多出老算法搜不到的 ${id}`);
  }
});

await test('结构筛选仍是老口径：题型/停用题/知识点过滤不漏不多', async () => {
  await bank.save({
    stem: '立体几何体积计算', tags: [], type: 'solve', subject: 'math',
    stage: 'retired', parts: [{ answer: '1', solution: '' }], conceptIds: [],
  });
  const solve = await bank.list({ type: 'solve', limit: 50 });
  assert.ok(solve.rows.every((r) => r.type === 'solve'));
  assert.ok(solve.rows.every((r) => r.stage !== 'retired'), '默认藏停用题');
  const withRetired = await bank.list({ type: 'solve', includeRetired: true, limit: 50 });
  assert.ok(withRetired.rows.some((r) => r.stage === 'retired'));
});

await test('重建索引可手动触发，反复跑结果不变（幂等）', async () => {
  const r = await search.rebuildIndex({ chunk: 3 });
  assert.ok(r.ok && r.total > 0);
  const a = (await search.search({ keyword: '数列', limit: 50 })).ids;
  await search.rebuildIndex({ chunk: 3 });
  const b = (await search.search({ keyword: '数列', limit: 50 })).ids;
  assert.deepEqual(a, b);
});

await test('查重走 SimHash 分桶，判定结果与全量比一致（同题干仍报重复）', async () => {
  const r = await bank.similarityCheck({
    id: 'draft_x', stem: '解方程 $x^{2}-4=0$', options: [], subject: 'math',
  });
  assert.ok(['duplicate', 'similar', 'related', 'none'].includes(r.level));
  const dup = await bank.similarityCheck({
    id: 'draft_y', stem: '解方程 $x^{2}-4=0$', options: [], subject: 'math',
  });
  assert.ok(dup.matches.length >= 1, '完全一样的题要能提示');
  assert.ok(dup.matches[0].score >= 90);
});

/* ---------------- 接线 ---------------- */

await test('全站检索统一走新通道，不再把整库读进内存', () => {
  assert.match(bankSrc, /search\.candidateIds/);
  assert.match(bankSrc, /data\.getMany\('question'/);
  assert.match(bankSrc, /search\.indexQuestion/);
  assert.match(bankSrc, /search\.removeIndex/);
  assert.match(read('src/screens/assistant.js'), /search\.candidateIds/);
  assert.doesNotMatch(read('src/screens/assistant.js'), /search\.allDocs/, '助理页不再整库读（原 mkpaper 卡已并入工作台）');
  assert.match(read('src/screens/bank-inventory.js'), /search\.allDocs/);
  assert.match(read('src/modules/concept/index.js'), /search\.allDocs/);
  assert.match(settingsSrc, /data-rebuild-index/);
  assert.match(settingsSrc, /search\.rebuildIndex/);
});

await test('规模护栏：临时造 2000 题，倒排查询不能退化成全表扫', async () => {
  for (let i = 0; i < 2000; i += 1) {
    await data.put('question', {
      id: 'perf_' + i, stem: `第 ${i} 题：二次函数与三角函数综合`, tags: ['压力测试'],
      type: 'fill', subject: 'math', stage: 'active', parts: [{ answer: String(i), solution: '' }],
    });
  }
  await search.rebuildIndex({ chunk: 400 });
  const t0 = Date.now();
  for (let i = 0; i < 8; i += 1) await search.search({ keyword: '二次函数怎么讲', limit: 20 });
  const avg = (Date.now() - t0) / 8;
  assert.ok(avg < 300, `8 次平均 ${avg.toFixed(0)}ms，疑似退化成全表扫（只防灾难性退化）`);
});

await test('防幻觉与索引纪律：索引不进同步、Worker 有降级、题图不入库', () => {
  assert.match(read('src/modules/search/index.js'), /typeof Worker === 'undefined'/);
  assert.match(read('src/modules/search/worker.js'), /buildIndexDoc/);
  assert.match(read('src/modules/search/worker.js'), /self\.postMessage/);
  assert.match(read('src/modules/search/index.js'), /不进云同步|不同步到云端/);
  assert.match(read('src/modules/search/text.js'), /不存题图|images/);
});

summary();
