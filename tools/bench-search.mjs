// 检索性能基准：造 N 道假题 → 建倒排 → 量 P95 查询延迟
// 用法：node tools/bench-search.mjs [题数，默认 10000]
// 不写磁盘、用内存适配器；真实浏览器走 IndexedDB 索引会更省内存（题图不进索引）。
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as search from '../src/modules/search/index.js';
import * as auth from '../src/modules/auth/index.js';
import { seedDemo, loginDemo } from './fixtures-demo.mjs';

const N = Math.max(100, Number(process.argv[2]) || 10000);
const KEYWORDS = ['二次函数', '三角函数', '数列求和', '立体几何', '概率分布', '导数单调', '集合运算', '解析几何'];

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await loginDemo(auth, 'zhang');

const t0 = Date.now();
for (let i = 0; i < N; i += 1) {
  const kw = KEYWORDS[i % KEYWORDS.length];
  await data.put('question', {
    id: 'bench_' + i,
    stem: `已知 ${kw} 的第 ${i} 种情形，求 $x^{2}+${i}=0$ 的解。`,
    tags: [kw, '批量导入'],
    type: i % 3 === 0 ? 'solve' : 'fill',
    stage: 'active',
    subject: 'math',
    conceptIds: [],
    parts: [{ answer: String(i), solution: '略' }],
    createdAt: t0 + i,
  });
}
console.log(`造题 ${N} 道：${Date.now() - t0}ms`);

const t1 = Date.now();
const built = await search.rebuildIndex({ chunk: 500 });
console.log(`建索引 ${built.total} 条：${Date.now() - t1}ms`);

const times = [];
for (let i = 0; i < 40; i += 1) {
  const kw = KEYWORDS[i % KEYWORDS.length] + (i % 5 === 0 ? '怎么讲' : '');
  const s = Date.now();
  const r = await search.search({ keyword: kw, limit: 20 });
  times.push(Date.now() - s);
  if (i === 0) console.log(`首查「${kw}」：命中 ${r.total} 条，退化=${r.degraded}`);
}
times.sort((a, b) => a - b);
const p95 = times[Math.floor(times.length * 0.95)] ?? 0;
const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
console.log(`查询：平均 ${avg}ms ｜ P95 ${p95}ms ｜ 最慢 ${times[times.length - 1]}ms`);
console.log(`索引条数：${(await data.countRows('searchDoc'))}，题目条数：${(await data.countRows('question'))}`);
