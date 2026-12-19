// 同题号合并：切散的副本拼回一道题，选项/图不丢；真不同卷的相同题号仍保留。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const mod = (p) => pathToFileURL(join(ROOT, p)).href;
const { mergeDuplicateDrafts, dedupeDrafts, splitPaper, splitAnswerKey } = await import(mod('src/modules/importer/index.js'));
const { cleanMd } = await import(mod('src/modules/ai/index.js'));

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
};
console.log('\n同题号合并回归\n');

await test('题干截断副本 + 选项副本合并成一道完整题', () => {
  const items = [
    { no: '18', stem: '下列约束条件中，可以表示如图所示区域（阴影部分）的是（ ）', options: [], images: ['[[IMG:20]]'] },
    { no: '18', stem: '下列约束条件中，', options: ['A. x+y≤2', 'B. x+y≥2', 'C. x−y≤2', 'D. x−y≥2'], images: [] },
  ];
  const merged = mergeDuplicateDrafts(items);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].options.length, 4);
  assert.ok(String(merged[0].stem).includes('阴影部分'));
  assert.equal(merged[0].images.length, 1);
});

await test('题干不同的相同题号不合并（多套卷/题号重启）', () => {
  const items = [
    { no: '1', stem: '甲卷第一题：已知集合 A={1,2}，求 A∩B' },
    { no: '1', stem: '乙卷第一题：已知函数 f(x)=x²，求单调递增区间' },
  ];
  assert.equal(mergeDuplicateDrafts(items).length, 2);
});

await test('无题号残片原样保留', () => {
  const items = [{ stem: '材料段落' }, { no: '2', stem: '第二题' }];
  assert.equal(mergeDuplicateDrafts(items).length, 2);
});

await test('真实 2022 OCR：31→30 且第18题选项恢复', () => {
  const dir = join(ROOT, 'tools/eval/regression/2022/ocr');
  const raws = [];
  for (let i = 1; i <= 10; i += 1) {
    raws.push(cleanMd(String(JSON.parse(readFileSync(join(dir, `2022-p${String(i).padStart(3, '0')}.json`), 'utf8')).text ?? '')));
  }
  const qs = splitPaper(splitAnswerKey(raws.join('\n\n')).body).questions ?? [];
  // 答案标题年份修复先摘掉答案区重复（37→31），合并再消化第18题（31→30）
  assert.equal(qs.length, 31, '基准切题数变了，先确认样本');
  const before = qs.filter((q) => String(q.no) === '18');
  assert.equal(before.length, 2);
  assert.equal(Math.max(...before.map((q) => (q.options ?? []).length)), 4);

  const merged = mergeDuplicateDrafts(qs);
  assert.equal(merged.length, 30, '合并后应回到 30 题');
  const q18 = merged.find((q) => String(q.no) === '18');
  assert.equal((q18.options ?? []).length, 4, '第18题选项没合并回来');
  assert.ok(String(q18.stem).includes('阴影部分'), '第18题题干没取最长');
  // 原 dedupeDrafts 行为不变（考题号+题干，不合并）
  assert.equal(dedupeDrafts(qs).length, 31);
});

console.log(`\n${passed}/4 通过\n`);
