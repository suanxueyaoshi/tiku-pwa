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

test('四张今日卡与四个快捷动作都在', () => {
  for (const key of ['待校对', '我的试卷', '题库题目', '本月 AI 花费']) assert.ok(src.includes(key), `缺卡片：${key}`);
  for (const go of ['proof', 'compose', 'bank', 'usage']) assert.ok(src.includes(`data-go="${go}"`), `缺动作：${go}`);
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

console.log(`\n通过 ${passed} 项\n`);
