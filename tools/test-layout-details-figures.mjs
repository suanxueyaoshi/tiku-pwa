import assert from 'node:assert/strict';
import { parseFigureBoxes } from '../src/modules/importer/figure-boxes.js';

const layout = {
  page: 1,
  layout_details: [[
    { label: 'text', bbox_2d: [45, 913, 512, 1248], content: '5. 如图所示，求面积。' },
    { label: 'image', bbox_2d: [75, 905, 450, 1162], content: '' },
    { label: 'text', bbox_2d: [30, 1547, 480, 1589], content: '9. 三视图如图所示。' },
    { label: 'image', bbox_2d: [66, 1598, 190, 1726], content: '' },
    { label: 'image', bbox_2d: [66, 1740, 190, 1838], content: '' },
    { label: 'text', bbox_2d: [30, 1903, 480, 2043], content: '10. 求下列函数的值。' },
  ]],
};
const figures = parseFigureBoxes('', layout);
assert.equal(figures.length, 3);
assert.deepEqual(figures.map((x) => x.no), ['5', '9', '9']);
assert.ok(figures.every((x) => x.page === 1));
assert.equal(figures.filter((x) => x.unassigned).length, 0);

const ambiguous = {
  page: 1,
  layout_details: [[
    { label: 'text', bbox_2d: [10, 10, 400, 100], content: '1. 如图所示，求面积。' },
    { label: 'text', bbox_2d: [10, 120, 400, 210], content: '2. 如图所示，求周长。' },
    { label: 'image', bbox_2d: [80, 80, 320, 140], content: '' },
  ]],
};
const uncertain = parseFigureBoxes('', ambiguous);
assert.equal(uncertain.length, 1);
assert.equal(uncertain[0].no, '');
assert.equal(uncertain[0].unassigned, true);
assert.deepEqual(uncertain[0].candidateNos, ['1', '2']);
console.log('layout_details：3 张图片按坐标归属；歧义图保持未归属，全部通过');
