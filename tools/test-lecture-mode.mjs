// 讲课模式 + ZoomIt 式工具：接线与边界回归
// 用法：node tools/test-lecture-mode.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, summary } from './lib/harness.mjs';
import * as zoomit from '../src/modules/board/zoomit.js';
import { LECTURE_MODE_CSS } from '../src/screens/board/lecture-mode.css.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const boardSrc = read('src/screens/board.js');
const pickupSrc = read('src/modules/board/zoomit.js');
const cardSrc = read('src/modules/board/lecture.js');
const cssSrc = read('src/ui/app.css');

await openFresh({ seed: true, login: { account: '13800000001', password: 'zhang12345' } });

await test('局部放大按 2 倍，缩放上限夹紧', () => {
  assert.equal(zoomit.LECTURE_ZOOM_FACTOR, 2);
  assert.equal(zoomit.zoomTarget(1), 2);
  assert.equal(zoomit.zoomTarget(1.5), 3);
  assert.equal(zoomit.zoomTarget(5), 8, '不能越过 800%');
  assert.equal(zoomit.zoomTarget(8), 8, '已经到顶就保持，别白切一次');
  assert.equal(zoomit.zoomTarget(0.1), 0.2);
});

await test('抓屏只在本机完成：用完必停轨道，不联网', () => {
  assert.ok(pickupSrc.includes('getDisplayMedia'), '走浏览器原生选窗口');
  assert.ok(pickupSrc.includes('getTracks().forEach'), '抓完必须关摄像头/屏幕轨道');
  assert.ok(pickupSrc.includes('toDataURL'), '在本地画布上转成图片');
  assert.ok(!/fetch\(|XMLHttpRequest|upload/i.test(pickupSrc), '抓屏内容不外传');
});

await test('讲课模式样式全部限定作用域，不动全局 CSS', () => {
  assert.ok(LECTURE_MODE_CSS.includes('[data-lecture-mode="on"]'), '必须带作用域');
  for (const sel of ['.lecture-fab', '.laser-dot', '.q-no']) {
    assert.ok(LECTURE_MODE_CSS.includes(sel), `缺样式：${sel}`);
  }
  assert.ok(!cssSrc.includes('.lecture-fab'), '样式不写进全局 app.css，免得被 SW 缓存卡住');
  assert.ok(boardSrc.includes('data-lecture-mode-style'), '样式随黑板页注入');
});

await test('讲课模式接线：入口、悬浮条、退出路线齐全', () => {
  for (const key of ['data-lecture-mode', 'data-lecture-fab', 'data-fab-prev', 'data-fab-next',
    'data-fab-ans', 'data-fab-sol', 'data-fab-laser', 'data-fab-zoom', 'data-fab-exit']) {
    assert.ok(boardSrc.includes(key), `缺按钮：${key}`);
  }
  assert.ok(boardSrc.includes('setLectureMode(false)'), 'Esc 必须能退出');
  assert.ok(boardSrc.includes('state.lectureMode = false'), '重进黑板不能残留讲课模式');
});

await test('ZoomIt 快捷键与三种工具都接到界面', () => {
  assert.ok(boardSrc.includes('/^[123]$/.test(e.key)'), 'Ctrl+1/2/3 快捷键');
  assert.ok(boardSrc.includes('toggleZoom()'), '局部放大');
  assert.ok(boardSrc.includes('setLaser(!state.laserOn)'), '激光笔');
  assert.ok(boardSrc.includes('captureScreen()'), '抓屏到黑板');
  assert.ok(boardSrc.includes('pointerleave'), '鼠标移出画布时红点要消失');
});

await test('切题提示说清真相：单题进入时不再误说「先进入讲题」', () => {
  assert.ok(boardSrc.includes('这次只送来一道题'), '单题进入要说明没有题目清单可切');
  assert.ok(boardSrc.includes('已经到第一题/最后一题了'), '到头要提示边界');
  assert.ok(boardSrc.includes('state.lecture?.items?.length'), '按题目清单长度判断');
});

await test('题卡题号带类名，讲课时才能放大；答案仍不进底图', () => {
  assert.ok(cardSrc.includes('class="q-no"'), '题号要能被讲课模式选中');
  assert.ok(!cardSrc.includes('答案：'), '底图仍然不许带答案');
});

summary();
