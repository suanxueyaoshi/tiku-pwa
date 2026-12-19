// 双通道内容互校：三态判定 + 指纹 + B 题干提取 + 采用补丁（纯逻辑）
import assert from 'node:assert/strict';
import {
  normalizeForCheck, fingerprint, stemFromSource, judgeCrossCheck, adoptionPatch, verdictNote,
} from '../src/modules/proof/cross-check.js';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n双通道内容互校（纯逻辑）\n');

test('归一化：剥公式/占位/标点，两边只比内容', () => {
  assert.equal(normalizeForCheck('求 $x^2$ 的值。'), normalizeForCheck('求$x^2$的值'));
  assert.equal(normalizeForCheck('[[IMG:0]]如图，求面积'), normalizeForCheck('如图求面积'));
});

test('指纹：取归一化后前 n 字，太短会暴露给调用方判不了', () => {
  assert.equal(fingerprint('已知二次函数 y=ax²+bx+c，求顶点坐标', 10).length, 10);
  assert.ok(fingerprint('求x').length <= 2);
});

test('B 题干提取：剥题号行/选项/答案段，只留正文', () => {
  const raw = '7. 已知函数 f(x)=x²+1，求 f(2) 的值。\nA．1\nB．2\nC．5\nD．6\n参考答案\n7. 由 f(2)=5 得';
  const stem = stemFromSource(raw);
  assert.ok(stem.includes('已知函数'));
  assert.ok(!stem.includes('参考答案'));
  assert.ok(!stem.includes('由 f(2)=5'));
  assert.ok(!stem.includes('A．1'));
});

test('一致：A 题干指纹能在 B 原文里找到', () => {
  const d = { no: 7, stem: '已知函数 f(x)=x²+1，求 f(2) 的值。', sourceText: '7. 已知函数 f(x)=x²+1，求 f(2) 的值。\nA．1\nB．5' };
  const j = judgeCrossCheck(d);
  assert.equal(j.verdict, 'consistent');
  assert.equal(adoptionPatch(d, j, 'b'), null, '一致场景不给覆盖补丁');
});

test('分歧：A 有正文，B 原文对不上题干', () => {
  const d = { no: 8, stem: '已知二次函数求顶点坐标与对称轴', sourceText: '8. 某班同学参加课外活动统计如下\n（1）求人数' };
  const j = judgeCrossCheck(d);
  assert.equal(j.verdict, 'split');
  assert.ok(j.evidence.fingerprintA && j.evidence.fingerprintB);
});

test('两边都缺：B 没正文、A 也空 → 可能漏题', () => {
  const d = { no: 9, stem: '[[IMG:0]]', sourceText: '9.\n（3 分）' };
  const j = judgeCrossCheck(d);
  assert.equal(j.verdict, 'bothMissing');
});

test('指纹过短保守判分歧，不假装一致（不制造假安全感）', () => {
  const d = { no: 10, stem: '已知函数求顶点坐标', sourceText: '已知函数求顶点坐标' };
  const j = judgeCrossCheck(d, { minFingerprint: 12 }); // 正文 9 字 < 阈值 12
  assert.equal(j.verdict, 'split');
  assert.ok(String(j.evidence.diff).includes('过短'));
});

test('采用 B：只给题干补丁，不碰 no/答案/解析，也不落库', () => {
  const d = { no: 8, stem: '错的切题结果', answer: '5', solution: '略', sourceText: '8. 正确的题干文字写在这里且足够长\nA．x' };
  const j = judgeCrossCheck(d);
  const pick = adoptionPatch(d, j, 'b');
  assert.ok(pick);
  assert.deepEqual(Object.keys(pick.patch).sort(), ['ownedText', 'stem']);
  assert.ok(pick.patch.stem.includes('正确的题干'));
  assert.ok(!JSON.stringify(pick.patch).includes('answer'));
  assert.ok(['split-wrong', 'no-messed'].includes(pick.reasonCode));
  const mod = readFileSync('src/modules/proof/cross-check.js', 'utf8');
  assert.ok(!mod.includes('data.put'), '纯逻辑模块不写库');
  assert.ok(!mod.includes('indexedDB') && !mod.includes('localStorage'));
});

test('采用 A：空补丁（维持原样），不是覆盖 B', () => {
  const d = { no: 8, stem: 'A 的题干', sourceText: '8. B 的题干' };
  const j = judgeCrossCheck(d);
  const pick = adoptionPatch(d, j, 'a');
  assert.deepEqual(pick, { patch: {}, reasonCode: '' });
});

test('B 没正文时禁止采用，避免覆盖出空题干', () => {
  const d = { no: 9, stem: '有题干', sourceText: '9.\n（3 分）' };
  assert.equal(adoptionPatch(d, judgeCrossCheck(d), 'b'), null);
});

test('UI：采用走 proof.update（自带 change_log）、不直接写库；铁律文案在', () => {
  const ui = readFileSync('src/screens/proof/cross-check-dialog.js', 'utf8');
  const proofJs = readFileSync('src/screens/proof.js', 'utf8');
  assert.ok(ui.includes('不自动用 B 覆盖 A'), '弹窗写明铁律');
  assert.ok(ui.includes('data-adopt="a"') && ui.includes('data-adopt="b"'), '二选一按钮');
  assert.ok(ui.includes('确认通过'), '一致场景的通过按钮');
  assert.ok(proofJs.includes('judgeCrossCheck(d)'), '校对页接线了判定');
  assert.ok(proofJs.includes('await proof.update(d.id, pick.patch)'), '采用走 proof.update 自带 change_log');
  assert.ok(proofJs.includes('mountCrossTools(main, d)'), '按钮挂到题卡');
});

console.log(`\n通过 ${passed} 项\n`);
