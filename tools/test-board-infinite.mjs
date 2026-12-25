// 电子黑板：无限画布（缩放范围 / 内容包围盒 / 全览 / 导出不裁 / 抓手与双指接线）
// 用法：node tools/test-board-infinite.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, summary } from './lib/harness.mjs';
import * as board from '../src/modules/board/index.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const boardSrc = read('src/screens/board.js')
  + read('src/screens/board/background.js')
  + read('src/screens/board/lecture-panel.js')
  + read('src/screens/board/switcher.js');
const css = read('src/ui/app.css');

const stroke = (points, extra = {}) => board.normalizeStroke({ tool: 'pen', color: '#111827', width: 4, points, ...extra });

await openFresh({ seed: true, login: { account: '13800000001', password: 'zhang12345' } });

await test('缩放范围 10%~800%，乱传值不炸', () => {
  assert.equal(board.MIN_SCALE, 0.1);
  assert.equal(board.MAX_SCALE, 8);
  assert.equal(board.clampScale(0.01), 0.1);
  assert.equal(board.clampScale(99), 8);
  assert.equal(board.clampScale(1.5), 1.5);
  assert.equal(board.clampScale(0), 1, '0 / 负数当成没设，回 1');
  assert.equal(board.clampScale('abc'), 1);
  assert.equal(board.clampScale(undefined), 1);
});

await test('视口存库时也夹紧（老代码里的 0.25~4 不再写死）', async () => {
  const { id } = await board.create({ title: '夹紧测试' });
  const far = await board.setView(id, { x: -12000, y: 9000, scale: 99 });
  assert.equal(far.scale, 8);
  assert.equal(far.x, -12000, '平移不设边界：无限画布就该能挪很远');
  assert.equal(far.y, 9000);
  const tiny = await board.setView(id, { x: 0, y: 0, scale: 0.001 });
  assert.equal(tiny.scale, 0.1);
  assert.equal((await board.get(id)).view.scale, 0.1, '读回来也是夹紧后的值');
});

await test('笔迹包围盒：一笔没有就是 null', () => {
  assert.equal(board.strokeBounds([]), null);
  assert.equal(board.strokeBounds(undefined), null);
  assert.equal(board.strokeBounds([{ tool: 'pen', width: 3, points: [] }]), null);
});

await test('笔迹包围盒：含线宽、支持负坐标', () => {
  const b = board.strokeBounds([
    stroke([{ x: -100, y: 50 }, { x: 20, y: 80 }], { width: 4 }),
  ]);
  assert.ok(b);
  // 线宽 4 → 半宽 2 + 2 的余量
  assert.equal(b.x, -104);
  assert.equal(b.y, 46);
  assert.equal(b.width, 128);   // -104 .. 24
  assert.equal(b.height, 38);   // 46 .. 84
});

await test('高亮笔更粗，包围盒留的余量也更大', () => {
  const pen = board.strokeBounds([stroke([{ x: 0, y: 0 }, { x: 10, y: 10 }], { width: 4 })]);
  const hi = board.strokeBounds([stroke([{ x: 0, y: 0 }, { x: 10, y: 10 }], { tool: 'highlighter', width: 4 })]);
  assert.ok(hi.x < pen.x, '高亮笔的包围盒要更宽');
});

await test('内容范围 = 笔迹 ∪ 底图（写到纸外面也框得住）', () => {
  const box = board.contentBox([stroke([{ x: 2000, y: 1400 }, { x: 2400, y: 1800 }])], {
    bg: { width: 1000, height: 1200 }, pad: 24,
  });
  assert.ok(box);
  assert.ok(box.x < 0, '底图从原点开始，左边要算进来');
  assert.ok(box.y < 0);
  assert.ok(box.x + box.width > 2400, '右边的笔迹要算进来');
  assert.ok(box.y + box.height > 1800);
});

await test('内容范围：什么都没有返回 null（全览时回原点）', () => {
  assert.equal(board.contentBox([]), null);
  assert.equal(board.contentBox([], { bg: null, bgHtml: null }), null);
  assert.ok(board.contentBox([], { bgHtml: { width: 1100, height: 1400 } }));
});

await test('全览：小内容放大居中，大内容缩到看得见', () => {
  const vp = { width: 1000, height: 1000 };
  const v1 = board.fitBox({ x: 0, y: 0, width: 200, height: 100 }, vp);
  assert.equal(v1.scale, 4.76);          // (1000-48)/200
  assert.equal(v1.x, 24);
  assert.equal(v1.y, 262);

  const v2 = board.fitBox({ x: -5000, y: -5000, width: 3000, height: 3000 }, vp);
  assert.ok(Math.abs(v2.scale - 952 / 3000) < 1e-9);   // (1000-48)/3000
  assert.ok(v2.x > 0 && v2.y > 0, '居中');

  const v3 = board.fitBox({ x: 0, y: 0, width: 20000, height: 20000 }, vp);
  assert.equal(v3.scale, 0.1, '太远的内容缩到最小，至少不会缩没影');
});

await test('全览：空框回原点 100%', () => {
  assert.deepEqual(board.fitBox(null, { width: 800, height: 600 }), { x: 0, y: 0, scale: 1 });
  assert.deepEqual(board.fitBox({ x: 0, y: 0, width: 0, height: 0 }, { width: 800, height: 600 }), { x: 0, y: 0, scale: 1 });
});

await test('不可信笔迹宽度不能把 NaN/Infinity 写进 SVG', () => {
  for (const width of ['not-a-number', Infinity, -Infinity, NaN]) {
    const normalized = board.normalizeStroke({ tool: 'pen', color: '#111827', width, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] });
    assert.equal(Number.isFinite(normalized.width), true);
    assert.ok(normalized.width >= 1 && normalized.width <= 40);
  }
  const svg = board.toSvg([{ tool: 'pen', color: '#111827', width: Infinity, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] }]);
  assert.ok(!/stroke-width="(?:NaN|Infinity|-Infinity)"/.test(svg));
});

await test('不可信笔迹颜色不能注入 SVG 属性或脚本', () => {
  const malicious = '" onload="alert(1)" <script>alert(2)</script>';
  const normalized = board.normalizeStroke({ tool: 'pen', color: malicious, width: 3, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] });
  assert.equal(normalized.color, '#111827', '未知颜色必须回退到固定色板');
  const svg = board.toSvg([{ tool: 'pen', color: malicious, width: 3, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] }]);
  assert.ok(svg.includes('stroke="#111827"'));
  assert.ok(!svg.includes('onload='));
  assert.ok(!svg.includes('<script>'));
});

await test('不可信笔迹颜色不能注入 SVG 属性或脚本', () => {
  const malicious = '" onload="alert(1)" <script>alert(2)</script>';
  const normalized = board.normalizeStroke({ tool: 'pen', color: malicious, width: 3, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] });
  assert.equal(normalized.color, '#111827', '未知颜色必须回退到固定色板');
  const svg = board.toSvg([{ tool: 'pen', color: malicious, width: 3, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] }]);
  assert.ok(svg.includes('stroke="#111827"'));
  assert.ok(!svg.includes('onload='));
  assert.ok(!svg.includes('<script>'));
});

await test('底图导出：没有浏览器清洗器时必须拒绝嵌入原始 HTML', () => {
  if (typeof globalThis.DOMParser === 'function') return;
  const svg = board.toSvg([], { bgHtml: { html: '<img src="data:image/svg+xml;base64,PHN2Zz4="><div style="background-image:url(https://evil.example/pixel)">危险底图</div>', width: 900, height: 1200 } });
  assert.ok(!svg.includes('evil.example'));
  assert.ok(!svg.includes('data:image/svg+xml'));
  assert.ok(!svg.includes('危险底图'));
});

await test('图片底图尺寸必须有限且在安全范围内', () => {
  const dataUrl = 'data:image/png;base64,AAAA';
  assert.throws(() => board.normalizeBackground({ dataUrl, width: Infinity, height: 100 }), (e) => e.code === 'E_VALIDATION');
  assert.throws(() => board.normalizeBackground({ dataUrl, width: 20001, height: 100 }), (e) => e.code === 'E_VALIDATION');
  assert.throws(() => board.normalizeBackground({ dataUrl, width: 100, height: 0 }), (e) => e.code === 'E_VALIDATION');
  assert.deepEqual(board.normalizeBackground({ dataUrl, width: 100, height: 200 }).width, 100);
});

await test('导出：viewBox 跟着内容走，写到 5000px 外也不裁', () => {
  const svg = board.toSvg([stroke([{ x: 5000, y: 3000 }, { x: 5200, y: 3100 }])]);
  const viewBox = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  assert.ok(viewBox[0] > 4900, '左边从笔迹附近开始，而不是 0');
  assert.ok(viewBox[1] > 2900);
  assert.ok(viewBox[2] < 400, '画布宽 = 内容宽 + 留白，不是写死 1600');
  assert.ok(svg.includes('stroke="#111827"'));
  assert.ok(!/viewBox="0 0 1600 900"/.test(svg));
});

await test('导出：负坐标（往左上写的）也在画面里', () => {
  const svg = board.toSvg([stroke([{ x: -800, y: -600 }, { x: -700, y: -500 }])]);
  const [x, y] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  assert.ok(x < -800);
  assert.ok(y < -600);
});

await test('导出：底图按原尺寸贴，不再被拉成导出框大小', () => {
  const bg = { dataUrl: 'data:image/png;base64,AAA', width: 1000, height: 1400 };
  const svg = board.toSvg([stroke([{ x: 1200, y: 100 }])], { bgImage: bg });
  assert.match(svg, /<image href="data:image\/png;base64,AAA" x="0" y="0" width="1000" height="1400"/);
  const w = Number(svg.match(/<svg[^>]*width="(\d+)"/)[1]);
  assert.ok(w > 1000, '笔迹写到图右边，导出要比图更宽');
});

await test('界面接线：抓手 / 双指 / 方向键 / 全览', () => {
  assert.match(boardSrc, /data-tool="hand"/);
  assert.match(boardSrc, /state\.tool === 'hand'/);
  assert.match(boardSrc, /const pointers = new Map\(\)/);
  assert.match(boardSrc, /pinch/);
  assert.match(boardSrc, /pointercancel/);
  assert.match(boardSrc, /ArrowLeft/);
  assert.match(boardSrc, /board\.contentBox/);
  assert.match(boardSrc, /board\.fitBox/);
  assert.match(boardSrc, /board\.clampScale/);
  // 缩放的上下限只能来自数据层，界面里不能再写死 4 / 0.25
  assert.ok(!/Math\.min\(4, Math\.max\(0\.25/.test(boardSrc), 'board.js 里还留着手写的缩放上下限');
});

await test('抓手指针：grab / grabbing，且不覆盖笔形光标', () => {
  assert.match(css, /\[data-canvas\]\[data-tool="hand"\]\s*\{\s*cursor:\s*grab/);
  assert.match(css, /\[data-canvas\]\[data-grabbing="1"\]\s*\{\s*cursor:\s*grabbing/);
  // 笔 / 高亮 / 橡皮的 SVG 光标还在
  assert.match(css, /\[data-canvas\]\s*\{[^}]*cursor:\s*url\('data:image\/svg\+xml/);
});

summary();
