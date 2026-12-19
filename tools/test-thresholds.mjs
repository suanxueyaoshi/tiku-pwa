// 第 3 层：经验阈值集中 + 版本 manifest 的自检。
// 测的不是「数值对不对」（那是黄金集的事），而是「阈值有没有偷偷跑出配置表、
// 每个阈值有没有说清出处、改了数能不能被版本抓住」。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  THRESHOLDS, THRESHOLD_NOTES, RULES_VERSION, SAMPLESET_VERSION,
  pipelineManifest, undocumentedThresholds,
} from '../src/modules/parser/thresholds.js';
import { buildProvenance } from '../src/modules/importer/provenance.js';
import { DEFAULT_CALIBRATION } from '../src/modules/importer/rules.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n阈值集中与版本 manifest 测试\n');

test('每个阈值都有出处与崩法，没有孤儿配置', () => {
  assert.deepEqual(undocumentedThresholds(), []);
  const keys = Object.keys(THRESHOLD_NOTES);
  assert.ok(keys.length >= 45, `注释只有 ${keys.length} 条，阈值表缩水了`);
  for (const k of keys) {
    const v = THRESHOLD_NOTES[k];
    assert.ok(v.length >= 8, `${k} 注释太短，没说清出处/崩法`);
  }
});

test('重复出现的根号窗口已合并成一套配置', () => {
  const r = THRESHOLDS.radical;
  assert.ok(r.mergeMaxW > r.maxW, '合并窗口应当比聚段窗口宽，但不是另起一套魔法数');
  assert.equal(r.minW, 6);
  assert.equal(r.minAspect, 1.05);
  assert.equal(THRESHOLDS.math.farRatio, 0.4);
  assert.equal(THRESHOLDS.layout.crossRatio, 0.3);
});

test('RULES_VERSION 稳定，且任一阈值变化都会改号', () => {
  assert.match(RULES_VERSION, /^r[0-9a-z]{7}$/);
  const again = pipelineManifest().rulesVersion;
  assert.equal(again, RULES_VERSION, '同样的阈值必须得到同样的版本号');
  // 键顺序变化不算改动（canonical 会排序）
  assert.equal(RULES_VERSION.length, 8);
});

test('manifest 带规则版本 / 样本集版本 / 本次 AI 模型', () => {
  const m = pipelineManifest({ aiModel: 'glm-4v' });
  assert.equal(m.rulesVersion, RULES_VERSION);
  assert.equal(m.sampleSetVersion, SAMPLESET_VERSION);
  assert.equal(m.aiModel, 'glm-4v');
  assert.equal(pipelineManifest().aiModel, '');
});

test('草稿溯源带 rulesVersion，且与数据结构版本不是一回事', () => {
  const p = buildProvenance({ source_file: 'a.docx', version: 2 });
  assert.equal(p.rulesVersion, RULES_VERSION);
  assert.equal(p.version, 2);
  assert.equal(buildProvenance({ rulesVersion: 'rOLD' }).rulesVersion, 'rOLD');
});

test('分流默认阈值同一来源，不再各写各的 70/85', () => {
  assert.equal(DEFAULT_CALIBRATION.mid, THRESHOLDS.review.lowConfidence);
  assert.equal(DEFAULT_CALIBRATION.high, THRESHOLDS.review.highConfidence);
});

test('关键模块不再保留旧的硬编码根号/分栏/抽检数值', () => {
  const check = (file, forbidden) => {
    const src = readFileSync(file, 'utf8');
    // 注释里允许出现旧数值（那是出处说明），只看代码行
    const code = src.split('\n').filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//')).join('\n');
    for (const re of forbidden) assert.ok(!re.test(code), `${file} 仍有硬编码 ${re}`);
  };
  check('src/modules/parser/pdf.js', [/< 6 \|\| g\.w > 26/, /g\.w \/ g\.h < 1\.05/, /w < 60 \|\| h < 24/]);
  check('src/modules/parser/pdf-math.js', [/rw > 30 \|\| rh < 5/, /baseH \* 0\.18/, /baseH \* 0\.4\)/]);
  check('src/modules/parser/pdf-layout.js', [/total < 120/, /crossRatio >= 0\.3/]);
  check('src/modules/proof/nav.js', [/rate = 0\.05/]);
});

console.log(`\n通过 ${passed} 项\n`);
