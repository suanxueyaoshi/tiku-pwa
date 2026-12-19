// 题库看题弹窗的一题一图：4 个数学模板、AI 抽参、老师确认、SVG 渲染。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ANIM_KEY, ANIM_PERIOD_MS, animPhase, animValue, animPhaseInverse,
  scoreDiagramHint, hintAllowsDiagram, approvedDiagram, TEMPLATES,
} from '../src/modules/diagram/index.js';

const mod = readFileSync('src/modules/diagram/index.js', 'utf8');
const preview = readFileSync('src/screens/bank/preview.js', 'utf8');
const views = readFileSync('src/screens/bank/views.js', 'utf8');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n一题一图模块测试\n');

test('数学 4 模板都在，且有 AI JSON 约束', () => {
  for (const t of ['quadratic', 'linear', 'lineCircle', 'trig']) assert.ok(mod.includes(`${t}:`) || mod.includes(`${t}: {`), `缺 ${t}`);
  assert.ok(mod.includes('只返回一个 JSON'));
  assert.ok(mod.includes('unsupported'));
});

test('AI 调用带 feature=diagram，进现有账本', () => {
  assert.ok(mod.includes("feature: 'diagram'"));
  assert.ok(mod.includes('chatText'));
});

test('老师确认后才保存，不自动落库（改为随题写 payload）', () => {
  assert.ok(mod.includes('data-confirm'));
  assert.ok(mod.includes('saveDiagramToQuestion'), '确认后写进题目 payload，不再存 localStorage');
  assert.ok(mod.includes("data.put('question', { id: q.id, diagram })"), '局部更新题目，避开循环依赖');
  assert.ok(mod.includes('确认用于讲题'));
  assert.ok(!mod.includes('localStorage.setItem(SAVE_KEY'), '不再往 localStorage 存图');
});

test('审核门禁：只有 approved 的教具才算数', () => {
  assert.ok(mod.includes("d.status === 'approved'"), '看题页/黑板只认 approved');
  assert.ok(mod.includes('approvedDiagram'));
});

test('旧 localStorage 配置一次性迁移到 payload', () => {
  assert.ok(mod.includes('takeLegacyDiagram'), '有迁移入口');
  assert.ok(mod.includes("status: 'approved', source: 'legacy'"), '迁移来的老图视作已确认');
  assert.ok(mod.includes('delete map[id]'), '读完从本机删除，避免反复迁移');
});

test('选择性配图打标：用现成字段算分，四级深度', () => {
  for (const k of ['img', 'kind', 'hard', 'need', 'space']) assert.ok(mod.includes(`${k}:`), `信号 ${k} 存在`);
  assert.ok(mod.includes('scoreDiagramHint'), '有打标函数');
  assert.ok(mod.includes("score >= 8"), 'L3 阈值');
  assert.ok(mod.includes("score >= 6"), 'L2 阈值');
  assert.ok(mod.includes("score >= 3"), 'L1 阈值');
});

test('看题页按层级显隐：L0 完全不打扰', () => {
  assert.ok(mod.includes("hint?.level === 'L0'"), 'L0 隐藏卡片');
  assert.ok(mod.includes('host.hidden = true'), 'L0 整卡隐藏');
});

test('入库时自动打标，且已有 hint 不覆盖', () => {
  const bankSrc = readFileSync('src/modules/bank/index.js', 'utf8');
  assert.ok(bankSrc.includes("import { scoreDiagramHint }"), 'bank 引入打标');
  assert.ok(bankSrc.includes('q.diagramHint ?? scoreDiagramHint'), '老师调过的 hint 不被覆盖');
});

test('动态演示入口已从看题弹窗挪到设置页', () => {
  assert.ok(!views.includes('data-diagram'), '看题弹窗不再渲染动态演示卡片');
  assert.ok(!preview.includes('mountDiagramCard'), '看题弹窗不再挂载教具');
  const settings = readFileSync('src/screens/settings.js', 'utf8');
  assert.ok(settings.includes('openDiagramStudio'), '设置页引入独立入口');
  assert.ok(settings.includes('data-diagram-studio'), '设置页有动态演示按钮');
  const studio = readFileSync('src/screens/settings/diagram-studio.js', 'utf8');
  assert.ok(studio.includes('mountDiagramCard'), '独立入口仍挂载已有教具能力');
});

test('播放动画：四个数学模板各有主参数，且都在模板取值域内', () => {
  for (const [type, key] of Object.entries(ANIM_KEY)) {
    const p = TEMPLATES[type].params.find((x) => x.k === key);
    assert.ok(p, `${type} 的主参数 ${key} 必须存在`);
    for (let t = 0; t <= ANIM_PERIOD_MS; t += 100) {
      const v = animValue(p, t);
      assert.ok(v >= p.min - 1e-9 && v <= p.max + 1e-9, `${type} 动画值越界: ${v}`);
    }
  }
});

test('播放动画：相位是 0→1→0 平滑往复，不是跳变', () => {
  assert.ok(Math.abs(animPhase(0)) < 1e-9);
  assert.ok(Math.abs(animPhase(ANIM_PERIOD_MS / 2) - 1) < 1e-9);
  assert.ok(Math.abs(animPhase(ANIM_PERIOD_MS)) < 1e-9);
  assert.ok(animPhase(ANIM_PERIOD_MS / 4) > 0.49 && animPhase(ANIM_PERIOD_MS / 4) < 0.51);
});

test('播放动画：从当前值反推相位，接续播放不跳回起点', () => {
  const p = TEMPLATES.quadratic.params[0]; // a: -2..2
  const v = 0.7;
  const t = animPhaseInverse(p, v);
  assert.ok(Math.abs(animValue(p, t) - v) < 0.05, '反推后再算应回到原值');
});

test('播放动画：只动内存参数不写库，确认按钮是唯一入库口', () => {
  assert.ok(mod.includes('data-play'), '有播放按钮');
  assert.ok(mod.includes('data-reset'), '有重置按钮');
  assert.ok(mod.includes('stopAnim'), '重新解析/拖动/确认时会停帧');
  assert.ok(mod.includes('clearInterval(animTimer)'), '定时器可清理，不留悬挂回调');
  // 播放回调里只允许 data.put 出现在确认用的 saveDiagramToQuestion 内
  const putCalls = (mod.match(/data\.put\(/g) || []).length;
  assert.equal(putCalls, 1, '整个模块只有确认路径写一次库');
  assert.ok(mod.includes('config.params[animKey]'), '播放改的是内存参数');
});

test('纯函数打标：L0 不打扰、L1 提示、L2/L3 才给生成入口', () => {
  assert.equal(scoreDiagramHint({ stem: '求 1+1 的值' }).level, 'L0');
  assert.equal(hintAllowsDiagram(scoreDiagramHint({ stem: '求 1+1 的值' })), false);
  const solid = scoreDiagramHint({ stem: '求棱锥的体积，如图', tags: ['立体几何', '重点'], images: ['x'] });
  assert.equal(solid.level, 'L3');
  assert.equal(hintAllowsDiagram(solid), true);
  assert.equal(approvedDiagram({ diagram: { type: 'linear', status: 'pending' } }), null);
  assert.ok(approvedDiagram({ diagram: { type: 'linear', status: 'approved' } }));
});

console.log(`\n通过 ${passed} 项\n`);
