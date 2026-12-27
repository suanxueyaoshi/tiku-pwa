// 工作台：默认落地、四张今日卡、四个快捷动作、AI 花费入口。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { previewStem } from '../src/ui/util.js';

const src = readFileSync('src/screens/workbench.js', 'utf8');
const landing = readFileSync('src/modules/shell/landing.js', 'utf8');
const shell = readFileSync('src/modules/shell/index.js', 'utf8');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n工作台测试\n');

test('工作台已注册为老师默认落地页', () => {
  assert.match(src, /id: 'workbench'/);
  assert.match(landing, /'workbench'/);
  assert.match(shell, /'workbench'/);
});

test('统计卡与快捷动作：稳定结构契约（不依赖展示文案）', () => {
  const between = (source, startMark, endMark) => {
    const a = source.indexOf(startMark);
    assert.ok(a >= 0, `找不到起始结构：${startMark}`);
    const b = source.indexOf(endMark, a + startMark.length);
    assert.ok(b >= 0, `找不到结束结构：${endMark}`);
    return source.slice(a, b);
  };
  // 四张统计卡：以 .wb-grid 容器结构为准，卡片标题文案随时会变，不作断言
  const grid = between(src, '<div class="wb-grid">', '<div class="wb-actions">');
  assert.equal((grid.match(/class="wb-stat/g) || []).length, 4, '统计卡应为 4 张（.wb-stat）');
  assert.equal((grid.match(/data-go=/g) || []).length, 4, '每张统计卡都应有功能入口（data-go）');
  assert.match(grid, /data-go="bank"/, '统计卡缺 bank 功能入口');
  // 四个快捷动作：以 .wb-actions 容器 + data-go 为准
  const actions = between(src, '<div class="wb-actions">', '<div class="wb-card" style="margin-bottom:12px">');
  assert.equal((actions.match(/class="wb-action"/g) || []).length, 4, '快捷动作应为 4 个（.wb-action）');
  for (const go of ['import', 'proof', 'compose', 'usage']) {
    assert.match(actions, new RegExp(`data-go="${go}"`), `快捷动作缺 data-go：${go}`);
  }
});

test('最近导入批次必须把批次编号传给待校对页', () => {
  assert.match(src, /data-batch-id="\$\{esc\(b\.id\)\}"/, '批次按钮缺少批次编号');
  assert.match(src, /goScreen\('proof', \{ batchId \}\)/, '点击批次没有把编号传给待校对页');
  const proof = readFileSync('src/screens/proof.js', 'utf8');
  assert.match(proof, /render\(el, ctx = \{\}\)/, '待校对页没有接收导航上下文');
  assert.match(proof, /state\.batchFilterId = ctx\?\.batchId \? String\(ctx\.batchId\) : null/, '待校对页没有保存选中的批次');
  assert.match(proof, /visibleRows = state\.batchFilterId[\s\S]{0,180}state\.batchFilterId/, '待校对列表没有按选中批次筛选');
});

test('工作台只读现有数据，不发假点数', () => {
  for (const mod of ['proof', 'compose', 'bank', 'usage']) assert.ok(src.includes(`'../modules/${mod}/index.js'`), `没接：${mod}`);
  assert.ok(!/wallet|点数|扣点/.test(src), '工作台不应再出现点数逻辑');
});

test('手机底栏是 5 栏，工作台排第一', () => {
  assert.match(shell, /\['workbench', '工作台'\]/);
  for (const id of ['bank', 'import', 'compose', '__more__']) assert.ok(shell.includes(`'${id}'`), `底栏缺 ${id}`);
});

test('最近待校对：题干先还原公式再截断，不露 $ 与 ^{}', () => {
  assert.match(src, /previewStem\(d\.stem, 46\)/);
  assert.ok(!/esc\(String\(d\.stem/.test(src), '还在直接转义原始题干');
  // 截图里那四条的真实形态
  assert.equal(
    previewStem('在△ABC中，角A，B，C的对边分别为a，b，c，已知$a=2$，$b=2$，A=．（1）', 60),
    '在△ABC中，角A，B，C的对边分别为a，b，c，已知a=2，b=2，A=．（1）',
  );
  assert.equal(
    previewStem('如图所示，已知圆$x^{2}$+y^{2}$+2x-3=0的圆心是点C，抛物线$y^{2}', 60),
    '如图所示，已知圆x²+y²+2x-3=0的圆心是点C，抛物线y²',
  );
  assert.equal(
    previewStem('已知函数f (x)=$2x^{2}$+mx+n的最小值为2，函数f (x)图像的对称轴为x=', 60),
    '已知函数f (x)=2x²+mx+n的最小值为2，函数f (x)图像的对称轴为x=',
  );
});

test('题干预览：长题截断不切半公式，填空横线与占位符不外露', () => {
  const long = '已知圆$x^{2}$+y^{2}$+2x-3=0的圆心是点C，抛物线$y^{2}$的焦点为F';
  assert.ok(!/\$|\^\{/.test(previewStem(long, 30)));
  assert.equal(previewStem('求m＝____的值'), '求m＝____的值');
  assert.equal(previewStem('根据[[IMG:3]]渐近线'), '根据渐近线');
  assert.equal(previewStem('A<b>&C'), 'A&lt;b&gt;&amp;C');
});

test('批次上下文能通过外壳导航传到页面，统计变量不重复声明', () => {
  assert.match(shell, /export async function goScreen\(screenId, ctx = \{\}, opts = \{\}\)/, '导航没有接收页面上下文');
  assert.match(shell, /await screen\.render\(contentEl, ctx\)/, '导航没有把上下文传给页面');
  assert.match(shell, /history\.pushState\(\{ screen: screenId, ctx \}/, '浏览器历史没有保存批次上下文');
  assert.match(shell, /goScreen\(id, e\.state\?\.ctx \?\? \{\}, \{ fromHistory: true \}\)/, '浏览器前进后退没有恢复批次上下文');
  const proof = readFileSync('src/screens/proof.js', 'utf8');
  assert.match(proof, /const st = await proof\.stats\(\{ batchId: state\.batchFilterId \}\)/, '统计必须按当前批次读取');
  assert.doesNotMatch(proof, /if \(!st\.pending\)/, '不得引用未定义的 st');
  assert.match(proof, /batchRows = newestBatch[\s\S]{0,100}state\.allRows\.filter/, '批次汇总必须包含该批次全部状态记录');
});

test('选中批次时，统计、清理、答案补录、OCR 和跨页合并都不得越界', () => {
  const proofScreen = readFileSync('src/screens/proof.js', 'utf8');
  const proofModule = readFileSync('src/modules/proof/index.js', 'utf8');
  assert.match(proofScreen, /proof\.stats\(\{ batchId: state\.batchFilterId \}\)/, '统计没有按当前批次计算');
  assert.match(proofScreen, /proof\.clearDone\(\{ batchId: state\.batchFilterId \}\)/, '清理已处理记录没有限定批次');
  assert.match(proofScreen, /proof\.autoMergeCrossPage\(\{ only: 'all', batchId: state\.batchFilterId \}\)/, '跨页合并没有限定批次');
  assert.match(proofScreen, /const targets = state\.batchFilterId[\s\S]{0,180}pendingRows\.filter/, '清空待校对没有限定批次');
  assert.match(proofModule, /stats\(\{ batchId = null \}/, '统计模块不支持批次条件');
  assert.match(proofModule, /crossPageCandidates\(\{ batchId = null \}/, '跨页候选不支持批次条件');
  assert.match(proofModule, /clearDone\(\{ batchId = null \}/, '已处理记录清理不支持批次条件');
  assert.match(proofScreen, /state\.batchFilterId\n      \? \{ removed: 0 \}/, '批次视图不应触发全队列自动查重');
  assert.doesNotMatch(proofScreen, /if \(!st\.pending\)/, '清空队列仍引用未定义的 st');
});

console.log(`\n通过 ${passed} 项\n`);
