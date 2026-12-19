// 学科自动判定正确率回归（2026-11-20）
// 背景：旧算法「关键词首个命中即返回、数学排最末」，数学卷里出现"作文"就被整卷判成语文。
// 本文件锁住新算法的三类行为：加权投票、混合卷降级 general、结构特征补盲。
// 全部纯函数，不依赖服务 / DOM。
import assert from 'node:assert/strict';
import { detectSubject, detectSubjectDetailed, detectSubjectHits } from '../src/modules/importer/profiles.js';

console.log('\n学科自动判定正确率回归\n');

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}

/* ---- 1. 单科卷：加权投票判对（含真实各科题干） ---- */
const SINGLE = [
  ['math', '2024山东春考数学模拟卷 一、选择题 1.已知集合A={x|x>1}，求A∩B'],
  ['math', '已知函数 f(x)=x²-3x，求它的单调递增区间'],
  ['math', '1. 计算 2+3×4= 2. 解方程 x²-5x+6=0 3. 求圆的面积'],
  ['math', '已知等差数列{a_n}的前n项和为S_n，求通项公式'],
  ['math', '1. 掷骰子求概率 2. 几何证明题'],
  ['chinese', '语文试卷 一、现代文阅读 二、文言文阅读 三、作文'],
  ['chinese', '一、古诗鉴赏 二、名句默写 三、作文'],
  ['chinese', '阅读下面的文字，完成后面小题'],
  ['english', '英语试卷 一、听力 二、阅读理解 三、完形填空'],
  ['english', 'Choose the best answer. 1. I ___ to school yesterday.'],
  ['english', '1. —What is your name? —My name is Tom.'],
  ['physics', '物理试卷 一、力学 1.一个物体受力F=10N求加速度'],
];
for (const [want, text] of SINGLE) {
  check(`判对 ${want}：${text.slice(0, 18)}…`, () => assert.equal(detectSubject(text), want));
}

/* ---- 2. 混合卷：判不准必须降级 general，不硬猜 ---- */
const MIXED = [
  '数学卷：某班45人，统计语文作文得分的平均分',
  '材料：函数与作文的跨学科综合题',
];
for (const text of MIXED) {
  check(`混合卷降级 general：${text.slice(0, 16)}…`, () => {
    const d = detectSubjectDetailed(text);
    assert.equal(d.id, 'general');
    assert.equal(d.confident, false);
    assert.ok(d.reason.includes('多学科') || d.reason.includes('没抓到'), '降级要给依据');
    assert.ok(d.hits.length >= 2, '要报出多学科命中');
  });
}

/* ---- 3. 结构特征补盲：纯英文题干 / 数学符号密度 ---- */
check('纯英文题干无中文关键词也能判 english', () => {
  assert.equal(detectSubject('Choose the best answer. 1. I ___ to school yesterday. A. go B. went C. goes D. going'), 'english');
});
check('无学科名仅靠符号与术语判 math', () => {
  assert.equal(detectSubject('求 ∫(x²+1)dx 的值，已知 x∈[0,π]，解不等式 x²≤4'), 'math');
});

/* ---- 4. 判定依据可读、可被人工复核 ---- */
check('detectSubjectDetailed 给出分数与依据', () => {
  const d = detectSubjectDetailed('数学试卷 已知函数 f(x)=x² 求单调区间');
  assert.equal(d.id, 'math');
  assert.equal(d.confident, true);
  assert.ok(d.scores.math >= 11, `math 分应被学科名+术语抬高，实际 ${d.scores.math}`);
  assert.ok(d.reason.includes('math'));
});

/* ---- 5. 多科提示仍兼容旧调用 ---- */
check('detectSubjectHits 报出多学科', () => {
  const hits = detectSubjectHits('数学 函数 语文 作文');
  assert.ok(hits.includes('math') && hits.includes('chinese'));
});

console.log(`\n通过 ${passed} 项\n`);
