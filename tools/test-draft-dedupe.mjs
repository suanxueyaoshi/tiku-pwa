// 待校对队列：跨批次查重（2026-11-24）
// 背景：同一份卷导两遍，队列会从 30 变 60，老师以为切题切坏了（真实投诉：
// 「30 道题，切出来 55」= 旧批次残留 + 本次导入叠加）。addDrafts 只认
// 「题号+题干完全一样」的重复，改过一个字的题照常进来；重复题不堆新草稿，
// 但会把这次解析出的图刷到旧草稿上（否则修完图重导一遍，用户看到的还是旧图）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openFresh, test, summary } from './lib/harness.mjs';
import * as proof from '../src/modules/proof/index.js';
import * as importer from '../src/modules/importer/index.js';

console.log('\n待校对队列查重\n');

await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

const q = (no, stem, extra = {}) => ({ no, stem, options: [], answer: '', ...extra });

await test('同一份卷导两遍：第二遍不堆草稿，但用新解析结果刷新旧草稿的图', async () => {
  const first = await proof.addDrafts([
    q(1, '已知集合A＝{1，2}，则A的子集个数是', { stemImages: ['OLD-1'] }),
    q(2, '函数f(x)=x+1的定义域是', { stemImages: ['OLD-2'] }),
  ]);
  assert.equal(first.created, 2);
  assert.equal(first.skipped, 0);
  const second = await proof.addDrafts([
    q(1, '已知集合 A＝{1,2}，则 A 的子集个数是', { stemImages: ['NEW-1'] }),
    q(2, '函数 f(x)=x+1 的定义域是', { stemImages: ['NEW-2'] }),
  ]);
  assert.equal(second.created, 0, '空格/标点不同也要认成同一题');
  assert.equal(second.skipped, 0, '刷新过的题不算「跳过」，界面要把刷新数说清楚');
  assert.equal(second.refreshed, 2);
  assert.equal((await proof.list()).length, 2);
  const rows = await proof.list();
  assert.deepEqual(rows.map((d) => d.stemImages).flat().sort(), ['NEW-1', 'NEW-2'], '旧图必须被替换');
});

await test('老师标记过的旧题不自动换图（人的劳动成果不能被静默覆盖）', async () => {
  const rows = await proof.list();
  const target = rows.find((d) => String(d.no) === '1');
  assert.ok(target, '应该能找到第 1 题');
  await proof.update(target.id, { flagNote: '老师自己调过图' });
  const r = await proof.addDrafts([
    q(1, '已知集合A＝{1，2}，则A的子集个数是', { stemImages: ['SHOULD-NOT-REPLACE'] }),
  ]);
  assert.equal(r.created, 0);
  assert.equal(r.refreshed, 0);
  assert.equal(r.skipped, 1);
  const after = await proof.get(target.id);
  assert.deepEqual(after.stemImages, ['NEW-1'], '标记过的题图不能被刷新');
});

await test('题干改过就不算重复（老师改的题不能被吞）', async () => {
  const r = await proof.addDrafts([q(2, '函数f(x)=x+1的定义域是（要求写过程）')]);
  assert.equal(r.created, 1);
  assert.equal(r.skipped, 0);
  assert.equal((await proof.list()).length, 3);
});

await test('没题号的草稿不参与查重（图片待录/材料不误杀）', async () => {
  const a = await proof.addDrafts([q('', '（图片题，待手动录入）', { images: ['data:image/png;base64,AA'] })]);
  const b = await proof.addDrafts([q('', '（图片题，待手动录入）')]);
  assert.equal(a.created, 1);
  assert.equal(b.created, 1, '两张不同的图题要都能进来');
});

await test('已入库/已跳过的题不挡新草稿', async () => {
  const rows = await proof.list();
  const target = rows.find((d) => String(d.no) === '1');
  assert.ok(target, '应该能找到第 1 题');
  await proof.reject(target.id, '测试：先跳过');
  const again = await proof.addDrafts([q(1, '已知集合A＝{1，2}，则A的子集个数是')]);
  assert.equal(again.created, 1);
  assert.equal(again.skipped, 0);
});

await test('dedupePending 与 addDrafts 用同一把尺子（同号同题干才算重复）', async () => {
  await proof.addDrafts([q(3, '若3，x，12成等比数列'), q(3, '若3，x，12成等比数列')]);
  const r = await proof.dedupePending();
  assert.ok(r.removed >= 0);
  const left = (await proof.list()).filter((d) => String(d.no) === '3');
  assert.equal(left.length, 1, '同题号同题干只该留一条');
});

await test('导入面板能说清「这批/队列」——真实链路导两次，第二次 created=0 且有提示', async () => {
  const bytes = new Uint8Array(readFileSync('tools/samples/data/2024-raw.docx'));
  const first = await importer.importDocx(bytes, { source: 'test', fileName: '2024-raw.docx' });
  assert.ok(first.parsed > 0, '样例卷应能切出题');
  assert.equal(first.created, first.parsed);
  assert.ok(first.pending >= first.created, '队列可能还有前面用例留下的草稿');
  const second = await importer.importDocx(bytes, { source: 'test', fileName: '2024-raw.docx' });
  assert.equal(second.created, 0, '同一份卷第二遍不该再增加草稿');
  assert.equal(second.refreshed, first.parsed, '第二遍应逐题刷新旧草稿的图');
  assert.equal(second.pending, first.pending, '队列总数不该被重复导入撑大');
  assert.ok(second.warnings.some((w) => /导了两遍|跳过|刷新/.test(w)), '必须明说为什么没新增、有没有刷新图');
});

summary();
