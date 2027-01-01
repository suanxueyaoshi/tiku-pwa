// 题目进黑板（A 栅格化 + B 默认干净）：接线与边界回归
// 用法：node tools/test-question-in-board.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, summary } from './lib/harness.mjs';
import { buildCardSvg, rasterizeQuestionCard, _resetStyleCache } from '../src/modules/board/card-raster.js';
import * as board from '../src/modules/board/index.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const boardSrc = read('src/screens/board.js');
const panelSrc = read('src/screens/board/lecture-panel.js');
const lectureSrc = read('src/modules/board/lecture.js');
const rasterSrc = read('src/modules/board/card-raster.js');

await openFresh({ seed: true, login: { account: '13800000001', password: 'zhang12345' } });

await test('题目卡 SVG：命名空间、样式内联、字体 data URI 都就位', () => {
  const html = '<div>第1题 $x^2$</div>';
  const css = '@font-face{font-family:Katex_Main;src:url(data:font/woff2;base64,AAA)}';
  const svg = buildCardSvg(html, css, 1100, 1400);
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), '必须是合法 SVG 根');
  assert.ok(svg.includes('foreignObject'), '走 foreignObject 嵌题目');
  assert.ok(svg.includes('xmlns="http://www.w3.org/1999/xhtml"'), 'XHTML 命名空间不能丢');
  assert.ok(svg.includes(css), 'KaTeX 样式必须内联');
  assert.ok(svg.includes('data:font/woff2;base64'), '字体必须内联成 data URI');
  assert.ok(svg.includes(html), '题目内容必须在里面');
  assert.ok(svg.includes('width="1100"') && svg.includes('height="1400"'), '尺寸要写进 SVG');
  // 越界尺寸夹紧
  assert.ok(buildCardSvg('x', '', 99999, 1).includes('width="4000"'), '宽度夹到 4000');
});

await test('栅格化在 Node 环境安全降级，不抛异常', async () => {
  _resetStyleCache();
  const r = await rasterizeQuestionCard('<div>题</div>');
  assert.equal(r, null, '没有 document/Image 时必须返回 null，让调用方走 DOM 底图');
});

await test('A 三处入口都先栅格化，失败降级回 DOM 底图', () => {
  assert.ok(lectureSrc.includes('rasterizeQuestionCard'), '从题库/试卷上黑板要先栅格化');
  assert.ok(panelSrc.includes('rasterizeQuestionCard'), '切题要先栅格化');
  assert.ok(lectureSrc.includes('await board.setBackground(boardId, raster)'), '成功走图片底图');
  assert.ok(lectureSrc.includes('await board.setBackgroundHtml(boardId'), '失败退回 DOM 底图');
  assert.ok(panelSrc.includes('applyQuestionCard'), '切题统一走铺卡函数');
});

await test('B 默认干净：三处入口不再自动恢复旧笔迹', () => {
  // 切题：明确置空，不再 loadNote 铺回来
  assert.ok(panelSrc.includes('state.strokes = []'), '切题后必须是干净画布');
  assert.ok(panelSrc.includes('await board.replaceStrokes(state.boardId, [])'), '干净画布要落盘');
  // 上黑板：不再铺 restored
  assert.ok(!/replaceStrokes\(boardId,\s*restored\)/.test(lectureSrc), '上黑板不能自动铺旧笔迹');
  // 重开：不再自动 loadNote 覆盖现场
  assert.ok(/if \(!restored.length && \(state.strokes \?\? \[\]\)\.length\)/.test(panelSrc), '重开只在归档空时迁移老数据');
});

await test('B 旧板书不丢：归档仍在，按钮按需调出', () => {
  assert.ok(panelSrc.includes('async function recallNote()'), '有调出旧板书函数');
  assert.ok(panelSrc.includes('notes.loadNote(ctx)'), '调出时才读归档');
  assert.ok(panelSrc.includes('data-recall'), '讲题条有「调出旧板书」按钮');
  assert.ok(panelSrc.includes('async function clearInkOnly()'), '有只清笔迹函数');
  assert.ok(panelSrc.includes('data-clear-ink'), '讲题条有「只清笔迹」按钮');
  assert.ok(boardSrc.includes('data-fab-recall') && boardSrc.includes('data-fab-clearink'), '讲课模式悬浮条也同步');
  // 只清笔迹不删归档：clearInkOnly 里不出现 clearNote
  const seg = panelSrc.slice(panelSrc.indexOf('async function clearInkOnly()'));
  assert.ok(!seg.slice(0, 500).includes('clearNote'), '只清笔迹不能删归档');
});

await test('导出不再丢题：图片底图 + DOM 底图两条路径都覆盖', () => {
  assert.ok(boardSrc.includes('rasterizeQuestionCard(state.bgHtml.html'), 'DOM 底图导出前现栅格化');
  assert.ok(boardSrc.includes('bgHtml: bg ? null : state.bgHtml'), '降级时把题目传给 toSvg');
  assert.ok(boardSrc.includes('bgImage: bg'), '图片底图导出');
});

await test('toSvg 支持 DOM 底图 foreignObject 兜底', () => {
  const svg = board.toSvg([], { width: 1100, height: 1400, bgHtml: { html: '<div>第2题</div>', width: 1100, height: 1400 } });
  // Node 测试环境没有 DOMParser；导出必须 fail-closed，不能把未清洗 HTML 塞进 SVG。
  // 真实浏览器有 DOMParser 时，才允许白名单清洗后嵌入 foreignObject。
  if (typeof globalThis.DOMParser === 'function') {
    assert.ok(svg.includes('foreignObject'), '浏览器白名单清洗后应嵌入题目 HTML');
    assert.ok(svg.includes('第2题'), '题目内容在导出里');
  } else {
    assert.ok(!svg.includes('foreignObject'), '没有 DOMParser 时必须拒绝嵌入未清洗 HTML');
    assert.ok(!svg.includes('第2题'), '未清洗题目 HTML 不得进入导出');
  }
  // 有图片底图时不重复塞 DOM
  const svg2 = board.toSvg([], { bgImage: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 100 }, bgHtml: { html: '<div>题</div>' } });
  assert.ok(!svg2.includes('foreignObject'), '已有图片底图就别再塞 DOM 底图');
  assert.ok(svg2.includes('<image '), '图片底图正常导出');
});

await test('底图与笔迹同坐标：redraw 用同一份 view', () => {
  assert.ok(boardSrc.includes('ctx.translate(state.view.x, state.view.y)'), '笔迹跟随 view');
  assert.ok(boardSrc.includes('ctx.drawImage(state.bgImage'), '图片底图在同一画布绘制');
});

summary();
