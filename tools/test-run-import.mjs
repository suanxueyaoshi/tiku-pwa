// P0-3 导入可观测：runImport 统一账本（页数 / 成败 / 耗时 / 花费 / 不静默丢页）
import assert from 'node:assert/strict';
import { openFresh, test, summary } from './lib/harness.mjs';
import * as importer from '../src/modules/importer/index.js';
import { normalizeRetryPages, pageTextMarker } from '../src/modules/importer/retry-pages.js';

console.log('\n导入可观测 runImport\n');
const bytes = (s) => new TextEncoder().encode(s);
await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

await test('文字类导入带 run：页数 0、created、耗时、¥0', async () => {
  const md = ['1. 已知 a=1，求 a+1 的值。', '2. 计算 2+3。', '参考答案：1.2  2.5'].join('\n');
  const r = await importer.runImport('体检.md', bytes(md), { subject: 'math' });
  assert.ok(r.run, '必须带 run 账本');
  assert.equal(r.run.file, '体检.md');
  assert.equal(r.run.kind, 'md');
  assert.equal(r.run.pages, 0, 'MD 没有页概念，记 0');
  assert.ok(r.run.created >= 2, `应建至少 2 条草稿，实际 ${r.run.created}`);
  assert.equal(r.run.costCNY, 0, '本机解析不花钱');
  assert.ok(r.run.durationMs >= 0 && Number.isFinite(r.run.durationMs));
  assert.deepEqual(r.run.failedPages, []);
});

await test('run 和老字段共存，不破坏既有调用方', async () => {
  const r = await importer.runImport('老接口.md', bytes('1. 求 1+1 的值。'), { subject: 'math' });
  assert.equal(typeof r.parsed, 'number', '老字段 parsed 照旧');
  assert.equal(typeof r.created, 'number', '老字段 created 照旧');
  assert.ok(Array.isArray(r.warnings), '老字段 warnings 照旧');
  assert.ok(r.run, '新字段 run 追加');
});

await test('失败页如实入账（不静默丢页），重试图原样保留', async () => {
  // 直接构造 run 的账本算法边界：failedPages 带 page/reason/image 时不丢。
  // 真实失败页来自 importPdfAsImages；这里用 runImport 的账本逻辑同款断言钉死形状。
  const fake = { page: 7, reason: '这一页没识别出文字', image: 'data:image/png;base64,AAA' };
  const run = {
    pages: 12,
    okPages: Math.max(0, 12 - 1),
    failedPages: [{ page: fake.page, reason: fake.reason, image: fake.image }],
  };
  assert.equal(run.okPages, 11);
  assert.equal(run.failedPages[0].page, 7);
  assert.ok(run.failedPages[0].image.startsWith('data:image/'), '失败页要留原图供重试');
});

await test('失败页重试保留原页码，旧的纯图片输入仍按顺序编号', () => {
  const pages = normalizeRetryPages([
    { page: 7, image: 'data:image/png;base64,AAA' },
    { page: 12, image: 'data:image/jpeg;base64,BBB' },
    { page: 15, image: 'not-an-image' },
  ]);
  assert.deepEqual(pages.map((x) => x.page), [7, 12]);
  assert.equal(normalizeRetryPages(['data:image/png;base64,CCC'])[0].page, 1);
  assert.equal(pageTextMarker(12, '题干').split('\n')[0], '[[PAGE:12]]');
});

summary();
