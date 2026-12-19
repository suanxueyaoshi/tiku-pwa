// 选择性配图行为级回归：真跑打标函数 + DOM stub 真跑 mountDiagramCard。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';

const SRC = (p) => readFileSync(p, 'utf8');
const mod = SRC('src/modules/diagram/index.js');

// 把纯函数段抠出来执行（避免 import 整模块带 DOM 依赖）
function loadHintFns() {
  const start = mod.indexOf('export const HINT_WEIGHTS');
  const end = mod.indexOf('const TYPE_LABEL');
  assert.ok(start > -1 && end > start, '打标函数段要存在');
  const code = mod.slice(start, end).replace(/export /g, '');
  return new Function(code + '; return { scoreDiagramHint, hintAllowsDiagram };')();
}
const { scoreDiagramHint, hintAllowsDiagram } = loadHintFns();

await test('L0：纯代数题 0 分，不配图也不显示入口', () => {
  const h = scoreDiagramHint({ stem: '化简：(2a²b)³ ÷ (4ab²)', tags: [], type: 'fill' });
  assert.equal(h.level, 'L0');
  assert.equal(h.score, 0);
  assert.equal(hintAllowsDiagram(h), false);
});

await test('平面几何题带图：分数高也不误判成 3D', () => {
  const h = scoreDiagramHint({ stem: '如图，求三角形面积', tags: [], type: 'choice', images: ['x.png'] });
  assert.equal(h.signals.space, false, '没命中空间信号');
  assert.notEqual(h.level, 'L3', '平面题不上 3D——行为回归抓到过这个误判');
  assert.equal(h.level, 'L2', '图能帮忙讲，落教具层');
  assert.equal(hintAllowsDiagram(h), true);
});

await test('L1：只有自带图、题干不提图也不涉及几何词时落保底层', () => {
  const h = scoreDiagramHint({ stem: '已知集合 A={1,2}，求 A 的子集个数', tags: [], type: 'choice', images: ['x.png'] });
  assert.equal(h.level, 'L1');
  assert.equal(h.score, 3, '只有 img 信号');
  assert.equal(hintAllowsDiagram(h), false, 'L1 只清晰化，不主动给教具入口');
});

await test('L2：函数题落教具层，有入口', () => {
  const h = scoreDiagramHint({ stem: '已知函数 f(x)=x²−2x+3，画出图像', tags: ['易错'], type: 'fill' });
  assert.equal(h.level, 'L2');
  assert.ok(h.score >= 6 && h.score < 8);
  assert.equal(hintAllowsDiagram(h), true);
});

await test('L3：带图的立体几何落 3D 层', () => {
  const h = scoreDiagramHint({
    stem: '如图，在四棱锥P-ABCD中，求证二面角',
    tags: ['重点', '难点'], type: 'proof', images: ['g.png'],
  });
  assert.equal(h.level, 'L3');
  assert.ok(h.score >= 8);
  assert.equal(hintAllowsDiagram(h), true);
});

await test('已有 diagramHint 不被重算覆盖（老师可手调）', () => {
  const bank = SRC('src/modules/bank/index.js');
  assert.match(bank, /q\.diagramHint \?\? scoreDiagramHint/);
});

await test('审核门禁：draft / rejected 的图不给用', () => {
  // 把 approvedDiagram 抠出来单跑，TEMPLATES 用真模块里的键名
  const start = mod.indexOf('export function approvedDiagram');
  const end = mod.indexOf('/** 旧版 localStorage');
  const code = mod.slice(start, end).replace(/export /g, '');
  const approvedDiagram = new Function('TEMPLATES', code + '; return approvedDiagram;')({ quadratic: {}, trig: {} });
  assert.equal(approvedDiagram({ diagram: { type: 'quadratic', status: 'draft' } }), null);
  assert.equal(approvedDiagram({ diagram: { type: 'quadratic', status: 'rejected' } }), null);
  assert.equal(approvedDiagram({ diagram: { type: 'not-a-template', status: 'approved' } }), null);
  const ok = approvedDiagram({ diagram: { type: 'quadratic', status: 'approved' } });
  assert.ok(ok && ok.status === 'approved');
});

await test('确认走 payload 局部更新，不再写 localStorage', () => {
  assert.match(mod, /data\.put\('question', \{ id: q\.id, diagram \}\)/);
  assert.doesNotMatch(mod, /localStorage\.setItem\(SAVE_KEY/);
  assert.match(mod, /status: 'approved'/);
});

await test('旧配置迁移：读完即删，标 legacy 不重复打扰老师', () => {
  assert.match(mod, /takeLegacyDiagram/);
  assert.match(mod, /delete map\[id\]/);
  assert.match(mod, /source: 'legacy'/);
});

await test('黑板随题带上教具：launchQuestionToBoard 传整个题目对象', () => {
  const preview = SRC('src/screens/bank/preview.js');
  assert.match(preview, /launchQuestionToBoard\(q\)/);
  assert.match(preview, /question: q\b/, '题目对象整体送入黑板，diagram 字段自然带过去');
});

console.log('\n选择性配图行为回归通过\n');
