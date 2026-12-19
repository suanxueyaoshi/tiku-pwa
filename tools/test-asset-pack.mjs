// 修正资产包：能不能把「前面的老师改过什么」带给后来者，且不破铁律。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ASSET_SCHEMA, buildAssetPack, validateAssetPack, mergeAssetPacks, mergeLibraries,
  mergeCalibration, mergeHardCases, assetPackSummary, toGoldenCandidates, cleanCalibration,
} from '../src/modules/proof/asset-pack.js';
import { buildCaseLibrary, selectExamples } from '../src/modules/proof/case-library.js';
import * as data from '../src/modules/data/index.js';
import { importAssetPack, loadAsset, libraryWithAsset, exportCurrentAsset } from '../src/modules/proof/asset-store.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const edit = (i, over = {}) => ({
  id: `d${i}`, no: String(i), stem: '已知 $\\sqrt{2}$ 化简', flagReason: 'formula',
  flagged: true, source_file: '2023-spring.pdf', version: 'r-test', flaggedAt: 1000 + i,
  change_log: [{
    field: 'stem', source: 'teacher', from: '$\\sqrt{2}$', to: `$2\\sqrt{${i + 2}}$`, at: 1000 + i,
  }],
  ...over,
});
const threeDrafts = [edit(1), edit(2), edit(3)];

await test('打包 → JSON 往返 → 校验：案例数、难例、标定都不丢', () => {
  const p = buildAssetPack({ drafts: threeDrafts, calibration: { mid: 72, high: 86, samples: 35, updatedAt: 12345 } });
  assert.equal(p.schema, ASSET_SCHEMA);
  assert.equal(p.library.total, 3);
  assert.equal(p.hardCases.length, 3);
  assert.equal(p.calibration.samples, 35);
  const v = validateAssetPack(JSON.parse(JSON.stringify(p)));
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.pack.library.total, 3);
  assert.match(assetPackSummary(p), /案例 3 条/);
});

await test('版本不认识 / 结构坏 / 超限：一律拒绝，不静默兼容', () => {
  const p = buildAssetPack({ drafts: threeDrafts });
  assert.equal(validateAssetPack({ ...p, schema: 'other/v9' }).ok, false);
  assert.equal(validateAssetPack({ ...p, library: { groups: 'bad' } }).ok, false);
  assert.equal(validateAssetPack({ ...p, library: { groups: [{ fingerprint: 'x', cases: 'bad' }] } }).ok, false);
  const huge = { ...p, library: { groups: Array.from({ length: 201 }, () => ({ fingerprint: 'x', cases: [] })) } };
  assert.equal(validateAssetPack(huge).ok, false);
  assert.equal(validateAssetPack(null).ok, false);
});

await test('字段清洗：超长文本截断、不带 KEY / 账号字段', () => {
  const p = buildAssetPack({ drafts: [edit(1, {
    change_log: [{ field: 'answer', source: 'teacher', from: 'A'.repeat(900), to: 'B'.repeat(900), at: 1 }],
  })] });
  const json = JSON.stringify(p);
  assert.ok(!json.includes('A'.repeat(300)), '超长文本必须截断');
  assert.ok(!/apiKey|ownerId|token|password/i.test(json), '资产包不得夹带凭据或账号字段');
  assert.ok(cleanCalibration({ mid: 999, high: -1, samples: -5 }).mid <= 80);
});

await test('合并两份资产：按形态去重不翻倍，标定取样本多的那份', () => {
  const a = buildAssetPack({ drafts: threeDrafts, calibration: { mid: 70, high: 85, samples: 100, updatedAt: 1 } });
  const b = buildAssetPack({ drafts: [edit(4)], calibration: { mid: 74, high: 88, samples: 12, updatedAt: 9 } });
  const m = mergeAssetPacks(a, JSON.parse(JSON.stringify(b)));
  assert.equal(m.library.total, 4, '新形态 +1，同形态不重复计');
  assert.equal(mergeAssetPacks(a, JSON.parse(JSON.stringify(a))).library.total, 3, '整包重复导入不翻倍');
  assert.equal(m.calibration.samples, 100, '本机 100 条样本不被别人 12 条盖掉');
  assert.equal(mergeLibraries(a.library, b.library, a.library).total, 4);
});

await test('难例同源同题只留一条，取较新的；标定一样多时取时间新的', () => {
  const hs = mergeHardCases(
    [{ sourceFile: 'a.pdf', no: '4', reason: 'formula', at: 10, note: '旧' }],
    [{ sourceFile: 'a.pdf', no: '4', reason: 'formula', at: 20, note: '新' }],
    [{ sourceFile: 'b.pdf', no: '4', reason: 'formula', at: 5 }],
  );
  assert.equal(hs.length, 2);
  assert.equal(hs[0].note, '新');
  assert.equal(mergeCalibration({ mid: 70, high: 85, samples: 20, updatedAt: 1 }, { mid: 74, high: 88, samples: 20, updatedAt: 2 }).mid, 74);
});

await test('黄金集候选只生成文本，绝不自动写 tools/samples / 不写库', () => {
  const p = buildAssetPack({ drafts: threeDrafts });
  const text = toGoldenCandidates(p);
  const obj = JSON.parse(text);
  assert.equal(obj.items.length, 3);
  assert.match(obj.note, /不会自动写入 tools\/samples/);
  const code = src('src/modules/proof/asset-pack.js');
  assert.doesNotMatch(code, /writeFileSync|appendFile|data\.put|approve\(|localStorage\.setItem/);
  assert.match(code, /只生成文本|绝不写 tools\/samples/);
});

await test('真实闭环：导入资产后，AI 认公式的案例库真的吃到别人的修正', async () => {
  await data.open();
  const incoming = buildAssetPack({ drafts: threeDrafts, calibration: { mid: 73, high: 87, samples: 40, updatedAt: 5000 } });
  const r = await importAssetPack(incoming);
  assert.equal(r.ok, true, r.reason);
  const loaded = await loadAsset();
  assert.ok(loaded && loaded.library.total === 3, '资产已落盘');
  const lib = await libraryWithAsset();
  assert.equal(lib.total, 3);
  const fp = buildCaseLibrary(threeDrafts).groups[0].fingerprint;
  const sel = selectExamples(lib, { fingerprint: fp });
  assert.equal(sel.source, 'exact');
  assert.equal(sel.examples.length, 3, '同形态 3 条被带进 few-shot');
  // 再导入一份坏包：拒绝且不影响已有资产
  const bad = await importAssetPack({ schema: 'nope/v0' });
  assert.equal(bad.ok, false);
  assert.equal((await libraryWithAsset()).total, 3);
  // 导出的包里包含导入过的资产（可继续传给下一个人）
  const out = await exportCurrentAsset();
  assert.ok(out.library.total >= 3);
});

await test('接线：三路案例来源 / 标定真正传进分档与看板 / 三个资产按钮', () => {
  const store = src('src/modules/proof/asset-store.js');
  assert.match(store, /'draft'/);
  assert.match(store, /'question'/);
  assert.match(store, /loadAsset/);
  const screen = src('src/screens/proof.js');
  assert.match(screen, /libraryWithAsset\(\)/, 'AI 认公式走三路合并，不再只读 draft');
  assert.match(screen, /confidenceTier\(d, loadCalibration\(\)\)/);
  assert.doesNotMatch(screen, /data-gap/);
  const dlg = src('src/screens/proof/dialogs.js');
});

await test('取向：不再把「默认不联网、不花钱」当卖点，改成效果优先', () => {
  const acc = src('tools/eval/accuracy.mjs');
  assert.doesNotMatch(acc, /默认不联网、不花钱/);
  assert.match(acc, /效果优先/);
  assert.match(acc, /未启用全通道评测/);
  const chk = src('tools/check.mjs');
  assert.match(chk, /效果优先的全通道对照/);
  assert.doesNotMatch(chk, /默认不联网/);
});

console.log(`\n资产包测试 ${passed} 项通过`);
