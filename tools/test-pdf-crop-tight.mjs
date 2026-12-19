// PDF 原卷切图「按题收框」回归测试。
// 背景：老口径 left=题号x、right=整栏右边，短题右侧空一大片（真题 26–30 题最明显）。
// 现在按本题 y 区间内的文字 + 图形实际边界收框，但必须保证题目完整、双栏不越界。
import assert from 'node:assert/strict';
import { tightenQuestionBox, tightenQuestionBottom } from '../src/modules/parser/pdf.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

const base = {
  top: 100, bottom: 180, columnLeft: 26, columnRight: 800,
  q: { x: 50, x2: 200 },
};
const line = (x, x2, y) => ({ x, x2, y, y2: y + 16 });
const shape = (x, y, w, h) => ({ x, y, w, h });

await test('短题：右边不再撑到整栏，空白明显收掉', () => {
  const r = tightenQuestionBox({
    ...base,
    items: [line(50, 200, 100), line(50, 186, 124), line(50, 120, 148)],
  });
  assert.ok(r, '短题仍要切出框');
  assert.ok(r.x + r.w <= 240, `右边界应收在 240 内，实际 ${r.x + r.w}`);
  assert.ok(r.x >= 26 && r.x <= 50, '左边界保留题号前一点余量');
  assert.ok(r.w < base.columnRight - base.columnLeft, '不能等于整栏宽');
});

await test('长题：正文写满一栏时仍切到栏边，不截字', () => {
  const r = tightenQuestionBox({
    ...base,
    items: [line(50, 200, 100), line(50, 780, 124), line(50, 770, 148)],
  });
  assert.ok(r, '长题仍要切出框');
  assert.ok(r.x + r.w >= 780, `右边界要盖住最长行，实际 ${r.x + r.w}`);
  assert.ok(r.x + r.w <= 800, '但不能越出本栏');
});

await test('题里有图：图比文字宽，框要跟着图扩，不能把图切掉', () => {
  const r = tightenQuestionBox({
    ...base,
    items: [line(50, 160, 100), line(50, 150, 124)],
    graphics: [shape(90, 128, 510, 46)],
  });
  assert.ok(r, '带图题仍要切出框');
  assert.ok(r.x + r.w >= 600, `图右边 600 要被盖住，实际 ${r.x + r.w}`);
});

await test('跨题图形：主要部分落在下一题，不并进本题', () => {
  const r = tightenQuestionBox({
    ...base,
    items: [line(50, 160, 100)],
    graphics: [shape(90, 176, 600, 80)],   // 只和本题区间重叠 4px
  });
  assert.ok(r, '仍要切出框');
  // 题号行自身到 200（+12 余量 = 212）；跨题图右边 690 不能被并进来
  assert.ok(r.x + r.w <= 220, `跨题图不能把框撑大，实际 ${r.x + r.w}`);
});

await test('双栏右栏：图形越过页边时夹在本栏内', () => {
  const r = tightenQuestionBox({
    ...base,
    columnLeft: 400, columnRight: 800,
    q: { x: 430, x2: 520 },
    items: [line(430, 520, 100), line(430, 500, 124)],
    graphics: [shape(450, 130, 500, 40)],
  });
  assert.ok(r, '右栏仍要切出框');
  assert.ok(r.x >= 400, '不能越过中缝到左栏');
  assert.ok(r.x + r.w <= 800, '不能越过页边');
});

await test('页脚行不撑宽：页脚在页面右下角，不能把题框拉过去', () => {
  const r = tightenQuestionBox({
    ...base,
    items: [
      line(50, 200, 100),
      { ...line(960, 1108, 1589), str: '第4页共10页' },
    ],
  });
  assert.ok(r, '仍要切出框');
  assert.ok(r.x + r.w <= 220, `页脚不能参与左右边界，实际 ${r.x + r.w}`);
});

await test('超大矢量框是版面噪声：不撑宽也不撑高', () => {
  const giant = shape(100, 124, 991, 1384);   // 真实卷里合并出来的跨页巨框
  const box = tightenQuestionBox({
    ...base,
    pageHeight: 1684, columnRight: 1189,
    items: [line(50, 200, 100)],
    graphics: [giant],
  });
  assert.ok(box.x + box.w <= 220, `巨框不能撑宽，实际 ${box.x + box.w}`);
  const bottom = tightenQuestionBottom({
    top: 100, pageHeight: 1684, columnLeft: 26, columnRight: 1189,
    q: { x: 50, x2: 200 }, nextY: 1684,
    items: [{ ...line(50, 200, 100), str: '题目内容' }],
    graphics: [giant],
  });
  assert.ok(bottom <= 180, `巨框不能撑高，实际 ${bottom}`);
});

await test('大图不被误伤：占页高 60% 的真实题图仍要纳入', () => {
  const big = shape(90, 120, 700, 600);   // 1684 页高的 36%，真实立体几何图量级
  const r = tightenQuestionBox({
    ...base, pageHeight: 1684, bottom: 740,   // 真实的 bottom 由图底算出来，会盖住整张图
    items: [line(50, 200, 100)], graphics: [big],
  });
  assert.ok(r.x + r.w >= 790, `大图右边要保留，实际 ${r.x + r.w}`);
  const bottom = tightenQuestionBottom({
    top: 100, pageHeight: 1684, columnLeft: 26, columnRight: 800,
    q: { x: 50, x2: 200 }, nextY: 1684,
    items: [{ ...line(50, 200, 100), str: '题目内容' }], graphics: [big],
  });
  assert.ok(bottom >= 720, `大图底边要保留，实际 ${bottom}`);
});

await test('极短题：保留最小宽度，不切成窄条', () => {
  const r = tightenQuestionBox({
    ...base,
    q: { x: 50, x2: 70 },
    items: [line(50, 70, 100)],
  });
  assert.ok(r, '极短题仍要切出框');
  assert.ok(r.w >= 120, `最小宽度兜底，实际 ${r.w}`);
});

await test('没有文字也没有图：按题号行给一个可用框，不返回 null', () => {
  const r = tightenQuestionBox({ ...base, items: [], graphics: [] });
  assert.ok(r, '题号行本身就够切出一个框');
  assert.ok(r.w >= 120, '仍要走最小宽度兜底');
});

/* ---------- 下边界：页面最后一题不切整页空白 ---------- */

const bottomBase = {
  top: 100, pageHeight: 1684, columnLeft: 26, columnRight: 800,
  q: { x: 50, x2: 200 }, nextY: 1684,
};
const textLine = (x, x2, y, str = '题目内容') => ({ x, x2, y, y2: y + 16, str });

await test('页尾最后一题：收到内容末尾，不切整页空白和页脚', () => {
  const r = tightenQuestionBottom({
    ...bottomBase,
    items: [
      textLine(50, 200, 100),
      textLine(50, 320, 124),
      textLine(50, 260, 148),
      textLine(640, 790, 1620, '第 4 页 共 10 页'),
    ],
  });
  assert.ok(r <= 180, `下边界应收在内容末尾附近，实际 ${r}`);
  assert.ok(r >= 160, '仍要留一点余量，别贴着最后一行');
});

await test('页尾题里有图：图比文字低，下边界要盖住图', () => {
  const r = tightenQuestionBottom({
    ...bottomBase,
    items: [textLine(50, 200, 100)],
    graphics: [shape(90, 300, 400, 120)],
  });
  assert.ok(r >= 430 && r <= 450, `图底 420 + 余量要被覆盖，实际 ${r}`);
});

await test('后面还有题号：下边界保持原来的题间切法', () => {
  const r = tightenQuestionBottom({
    ...bottomBase, nextY: 400,
    items: [textLine(50, 200, 100), textLine(50, 200, 380)],
  });
  assert.equal(r, 394, '有下一题时仍按 nextY-6 切');
});

await test('页尾题内容极少：保留最小高度，不切成细条', () => {
  const r = tightenQuestionBottom({ ...bottomBase, items: [textLine(50, 200, 100)] });
  assert.ok(r - bottomBase.top >= 60, `最小高度兜底，实际 ${r - bottomBase.top}`);
});

console.log(`\n${passed} 项 PDF 切图收框测试通过`);
