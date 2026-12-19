// 按图切题自动成框回归：GLM-OCR 的 layout_details 必须能定位题号并落到页图像素。
// 用法：node tools/test-question-boxes.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseQuestionBoxes, parseAnswerBoxes, questionBoxesToCrops } from '../src/modules/importer/question-boxes.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const paperSrc = readFileSync(new URL('../src/screens/paper.js', import.meta.url), 'utf8');
const aiSrc = readFileSync(new URL('../src/modules/ai/index.js', import.meta.url), 'utf8');
const serverSrc = readFileSync(new URL('../server/src/routes/ai.js', import.meta.url), 'utf8');
const fixture = JSON.parse(readFileSync(new URL('../tools/fixtures/2023山东春考数学-第1页-layout.json', import.meta.url), 'utf8'));

console.log('\n按图切题自动成框\n');

await test('真实第1页：10 道题都有框，题号连续', () => {
  const boxes = parseQuestionBoxes(fixture.layout_details, { pageInfo: fixture.data_info });
  assert.equal(boxes.length, 10);
  assert.deepEqual(boxes.map((b) => Number(b.no)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const b of boxes) {
    assert.ok(b.w > 100 && b.h > 40, `第${b.no}题框异常 ${b.w}×${b.h}`);
    assert.equal(b.page, 0);
  }
});

await test('题图不丢：第5题函数图、第9题三视图都进了同一道题的框', () => {
  const by = new Map(parseQuestionBoxes(fixture.layout_details, { pageInfo: fixture.data_info }).map((b) => [b.no, b]));
  const q4 = by.get('4'), q5 = by.get('5'), q6 = by.get('6');
  assert.ok(q5.h > q4.h * 2, `第5题没把图包进来：${q5.h} vs ${q4.h}`);
  assert.ok(q5.y <= 905, `第5题图 y=905，框顶 ${q5.y} 把它切掉了`);
  assert.ok(q5.y + q5.h >= 1162, '第5题图下沿没包进来');
  assert.ok(q6.y >= 1240, '第6题被并进了第5题');
  const q9 = by.get('9');
  assert.ok(q9.y + q9.h >= 1892, '第9题选项/三视图下沿被切掉');
});

await test('答案区图/解析文字不混进题干框', () => {
  const blocks = [
    { label: 'text', bbox_2d: [10, 100, 500, 180], content: '1. 第一题' },
    { label: 'text', bbox_2d: [10, 200, 500, 280], content: '参考答案' },
    { label: 'text', bbox_2d: [10, 300, 500, 380], content: '1. 解析里的第一题' },
  ];
  const layout = [blocks];
  const opts = { pageInfo: { pages: [{ width: 1468, height: 2052 }] } };
  assert.equal(parseQuestionBoxes(layout, opts).length, 1, '答案区的同题号被当成题干了');
  assert.equal(parseQuestionBoxes(layout, { ...opts, isAnswer: true }).length, 2, '答案卷不该被「参考答案」标题截断');
});

await test('归一化 bbox（0~1）与像素 bbox 都能读', () => {
  const norm = [[{ label: 'text', bbox_2d: [0.01, 0.1, 0.98, 0.2], w: 1000, h: 2000, content: '3. 题目' }]];
  const pix = [[{ label: 'text', bbox_2d: [10, 200, 980, 400], w: 1000, h: 2000, content: '3. 题目' }]];
  const a = parseQuestionBoxes(norm)[0], b = parseQuestionBoxes(pix)[0];
  assert.equal(a.x, b.x);
  assert.equal(a.y, b.y);
  assert.equal(a.w, b.w);
});

await test('双栏：左栏下一题才截断左栏，右栏题号不插进来', () => {
  const layout = [[
    { label: 'text', bbox_2d: [10, 100, 700, 180], content: '1. 左栏第一题' },
    { label: 'text', bbox_2d: [800, 110, 1450, 190], content: '2. 右栏第一题' },
    { label: 'text', bbox_2d: [10, 400, 700, 480], content: '3. 左栏第二题' },
  ]];
  const boxes = parseQuestionBoxes(layout, { pageInfo: { pages: [{ width: 1468, height: 2052 }] } });
  const q1 = boxes.find((b) => b.no === '1');
  assert.ok(q1.y + q1.h <= 405, `左栏第1题被右栏题截断：底 ${q1.y + q1.h}`);
  assert.ok(q1.w < 900, `左栏框宽 ${q1.w} 吃到了右栏`);
});

await test('输出结构与裁图接口一致，字段都是整数', () => {
  const crops = questionBoxesToCrops(parseQuestionBoxes(fixture.layout_details, { pageInfo: fixture.data_info }));
  assert.equal(crops.length, 10);
  for (const c of crops) {
    assert.equal(typeof c.no, 'string');
    assert.equal(typeof c.page, 'number');
    for (const k of ['x', 'y', 'w', 'h']) assert.ok(Number.isInteger(c[k]), `${k} 不是整数`);
  }
});

await test('接线：服务端透传版面坐标 → 前端保留 → 按图切题据此自动成框', () => {
  assert.match(serverSrc, /layout = data\.layout_details/, '服务端把 layout_details 丢了');
  assert.match(serverSrc, /\.\.\.\(layout \? \{ layout \} : \{\}\)/);
  assert.match(aiSrc, /layoutDetails: j\.layout/, '识别层没把坐标往上送');
  assert.match(paperSrc, /parseQuestionBoxes\(rec\?\.layoutDetails/);
  assert.match(paperSrc, /autoBoxesFromOcr\(pages/);
  assert.match(paperSrc, /已切到手动框选/, '识别失败必须回落手动，不能卡死');
  assert.match(paperSrc, /按识别框自动切图/, '自动切前要问一句');
});

await test('按钮不再写死「不识别」：既能自动也能手动', () => {
  assert.match(paperSrc, /data-upload title="[^"]*自动切[^"]*"/);
  assert.ok(!paperSrc.includes('按图切题（不识别）'), '旧按钮文案还在');
});

await test('同一份卷子自带答案：答案区按题号切成图，题号与题目对得上', () => {
  const ans = JSON.parse(readFileSync(new URL('../tools/eval/regression/2022/ocr/2022-p009.json', import.meta.url), 'utf8'));
  const boxes = parseAnswerBoxes(ans.layout, { pageInfo: ans.pageInfo });
  assert.deepEqual(boxes.map((b) => Number(b.no)), [1, 21, 26, 27, 28, 29]);
  for (const b of boxes) assert.ok(b.w > 100 && b.h > 20, `答案框异常 ${b.no}: ${b.w}×${b.h}`);
  // 这一页全是答案，不能再把答案题号当题目框切一遍
  assert.equal(parseQuestionBoxes(ans.layout, { pageInfo: ans.pageInfo }).length, 0);
});

await test('目录里的「参考答案」不当答案区（2021 第2页回归）', () => {
  const toc = JSON.parse(readFileSync(new URL('../tools/eval/regression/2021/ocr/2021-p002.json', import.meta.url), 'utf8'));
  assert.equal(parseAnswerBoxes(toc.layout, { pageInfo: toc.pageInfo }).length, 0);
});

await test('接线：OCR 同时取答案框 → 按题号挂到题目图 → 建卷带上 answerImage', () => {
  assert.match(paperSrc, /parseAnswerBoxes\(rec\?\.layoutDetails/);
  assert.match(paperSrc, /target\.answerImage = image/);
  assert.match(paperSrc, /answerImage: crop\.answerImage \|\| ''/);
});

console.log(`\n通过 ${passed} 项\n`);
