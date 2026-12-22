import assert from 'node:assert/strict';
import { parseFigureBoxes } from '../src/modules/importer/figure-boxes.js';

const sampleS59 = {
  markdown: '# 图片归属歧义（SYNTHETIC 合成）\n\n1. 如图求面积。（本应有图）\n2. 如图求周长。（本应有图）\n\n![](page=1, bbox=[80, 100, 260, 175])\n',
  layout: {
    page: 1,
    blocks: [
      { label: 'text', bbox_2d: [30, 40, 200, 60], content: '1. 如图求面积' },
      { label: 'text', bbox_2d: [30, 190, 200, 210], content: '2. 如图求周长' },
      { label: 'figure', bbox_2d: [80, 100, 260, 175], content: '' },
    ],
  },
};
const figures = parseFigureBoxes(sampleS59.markdown, sampleS59.layout);
assert.equal(figures.length, 1);
assert.equal(figures[0].no, '', 'the figure must not be assigned to the most recent question');
assert.equal(figures[0].unassigned, true);
assert.equal(figures[0].reason, 'ambiguous-layout-owner');
assert.deepEqual(figures[0].candidateNos, ['1', '2']);
assert.equal(figures[0].page, 1);

// The exact same block list passed directly remains supported.
const direct = parseFigureBoxes(sampleS59.markdown, sampleS59.layout.blocks);
assert.equal(direct[0].unassigned, true);
assert.deepEqual(direct[0].candidateNos, ['1', '2']);

// A unique visual/text hint still allows a confident assignment.
const uniqueLayout = {
  page: 1,
  blocks: [
    { label: 'text', bbox_2d: [30, 40, 200, 60], content: '1. 计算 2+2' },
    { label: 'text', bbox_2d: [30, 190, 200, 210], content: '2. 如图求周长' },
    { label: 'figure', bbox_2d: [80, 100, 260, 175], content: '' },
  ],
};
const unique = parseFigureBoxes(sampleS59.markdown, uniqueLayout);
assert.equal(unique[0].no, '2');
assert.notEqual(unique[0].unassigned, true);

console.log('S59 figure ambiguity regression: 10 assertions passed');
