// 图框补强 + 打分虚词容错的回归测试（2026-11-27）
// 依据 2026 卷真实漏检：OCR 把图挪到页尾留「22题图」图注、表格只有 layout bbox。
import { test } from './lib/harness.mjs';
import assert from 'node:assert/strict';
import { parseFigureBoxes } from '../src/modules/importer/figure-boxes.js';

await test('图注优先：页尾集中排图也能归回原题号，不再全算给最后一题', () => {
  const md = [
    '21、已知 F1 是双曲线的左焦点……',
    '22、如图所示，某几何体的三视图……',
    '23、已知向量……',
    '![](page=0,bbox=[285,1590,580,1722])',
    '![](page=0,bbox=[286,1755,424,1896])',
    '22题图',
    '![](page=0,bbox=[876,1578,1243,1855])',
    '25题图',
  ].join('\n');
  const boxes = parseFigureBoxes(md);
  assert.equal(boxes.filter((b) => b.no === '22').length, 2, '图注前的两张图归 22 题');
  assert.equal(boxes.filter((b) => b.no === '25').length, 1, '图注后的那张图归 25 题');
  assert.ok(boxes.every((b) => b.source === 'placeholder'));
});

await test('无图注时回退最近题号：旧行为不破', () => {
  const md = '5、已知如图\n![](page=0,bbox=[10,20,30,40])\n6、下一题';
  const boxes = parseFigureBoxes(md);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].no, '5');
  assert.deepEqual(boxes[0].bbox, [10, 20, 30, 40]);
});

await test('layout 补框：表格 HTML 没有图片占位，用真实 bbox 补回并归到所在题', () => {
  const md = '7、已知直线过点（0,2）\n<table border="1"><tr><td>X</td><td>1</td></tr></table>\n8、下一题';
  const layout = [[{
    label: 'table', native_label: 'table', bbox_2d: [210, 1692, 1320, 1814],
    content: '<table border="1"><tr><td>X</td><td>1</td></tr></table>',
  }]];
  const boxes = parseFigureBoxes(md, layout);
  const t = boxes.find((b) => b.source === 'layout');
  assert.ok(t, '应补出一个 layout 框');
  assert.equal(t.no, '7', '按 content 在原文中的位置归到 7 题');
  assert.deepEqual(t.bbox, [210, 1692, 1320, 1814]);
});

await test('绝不瞎编：layout 无归属或坐标非法就不补', () => {
  const md = '1、第一题\n2、第二题';
  const layout = [[
    { label: 'image', bbox_2d: [10, 10, 50, 50], content: '' },
    { label: 'table', bbox_2d: [5, 5, 5, 9], content: '<table>找不到</table>' },
    { label: 'text', bbox_2d: [1, 1, 9, 9], content: '1、第一题' },
  ]];
  assert.deepEqual(parseFigureBoxes(md, layout), []);
});

await test('去重：同一框既在占位符又在 layout 里只算一次', () => {
  const md = '3、看图\n![](page=0,bbox=[10,20,30,40])\n4、下一题';
  const layout = [[{ label: 'image', bbox_2d: [10, 20, 30, 40], content: '3、看图' }]];
  const boxes = parseFigureBoxes(md, layout);
  assert.equal(boxes.length, 1);
});

await test('答案区仍被排除，布局框和占位符都不混进题面', () => {
  const md = '1、题面\n参考答案\n![](page=0,bbox=[10,20,30,40])';
  const layout = [[{ label: 'image', bbox_2d: [11, 21, 31, 41], content: '参考答案' }]];
  assert.deepEqual(parseFigureBoxes(md, layout), []);
});

