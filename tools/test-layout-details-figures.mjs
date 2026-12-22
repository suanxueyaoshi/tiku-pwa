import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseFigureBoxes } from '../src/modules/importer/figure-boxes.js';

const raw = JSON.parse(readFileSync('test-data/local-sample-corpus/samples/text-data/T15-版面JSON.json', 'utf8'));
const pageBlocks = raw.layout_details[0];
assert.ok(pageBlocks.length > 10);
const figures = parseFigureBoxes('', { page: 1, blocks: pageBlocks });
assert.equal(figures.length, 3, '三张版面图片都应被读取');
assert.equal(figures.filter(x => x.no === '5').length, 1, '第 5 题图应按空间坐标归属');
assert.equal(figures.filter(x => x.no === '9').length, 2, '第 9 题两张三视图应归属第 9 题');
assert.equal(figures.filter(x => x.unassigned).length, 0, '有唯一图示题意的版面图片不应误标歧义');
console.log('T15 layout_details: 4 assertions passed');
