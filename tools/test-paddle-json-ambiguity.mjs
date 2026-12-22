import assert from 'node:assert/strict';
import { parsePaddleResult, applyPaddleFigureConflicts } from '../src/modules/importer/paddle-json.js';
import { evaluateApproval } from '../src/modules/proof/approval.js';

const ambiguous = {
  prunedResult: {
    parsing_res_list: [
      { block_label: 'text', block_content: '1. 如图所示，求函数的值。', block_bbox: [10, 10, 400, 100] },
      { block_label: 'text', block_content: '2. 如图所示，判断下列结论。', block_bbox: [10, 120, 400, 210] },
      { block_label: 'image', block_content: '<img src="figure-a.png">', block_bbox: [80, 80, 320, 150] },
    ],
  },
};
const parsed = parsePaddleResult(ambiguous);
assert.equal(parsed.imageBlocks.length, 1);
assert.equal(parsed.imageBlocks[0].no, '', 'ambiguous image must not be assigned to the most recent OCR question');
assert.equal(parsed.imageBlocks[0].unassigned, true);
assert.deepEqual(parsed.imageBlocks[0].candidateNos, ['1', '2']);
assert.equal(parsed.imageBlocks[0].page, 1);


const questions = applyPaddleFigureConflicts(
  [{ no: '1', stem: '如图所示，求函数的值。' }, { no: '2', stem: '如图所示，判断下列结论。' }],
  parsed.imageBlocks,
);
assert.equal(questions.filter((q) => q.figureConflict).length, 2);
assert.deepEqual(questions[0].figureConflictDetails[0].candidateNos, ['1', '2']);
for (const q of questions.filter((x) => x.figureConflict)) {
  const approval = evaluateApproval({ ...q, source: 'JSON 导入' });
  assert.ok(approval.warnings.some((w) => w.code === 'IMAGE_CONFLICT'));
  assert.equal(approval.needsConfirm, true);
}

const unique = {
  prunedResult: {
    parsing_res_list: [
      { block_label: 'text', block_content: '1. 计算 2+2。', block_bbox: [10, 10, 400, 100] },
      { block_label: 'text', block_content: '2. 如图所示，判断下列结论。', block_bbox: [10, 120, 400, 210] },
      { block_label: 'image', block_content: '<img src="figure-b.png">', block_bbox: [80, 80, 320, 150] },
    ],
  },
};
const uniqueParsed = parsePaddleResult(unique);
assert.equal(uniqueParsed.imageBlocks[0].no, '2', 'a single uniquely hinted overlapping question may own the image');
assert.notEqual(uniqueParsed.imageBlocks[0].unassigned, true);

const noCoordinates = {
  prunedResult: {
    parsing_res_list: [
      { block_label: 'text', block_content: '1. 如图所示，求函数的值。', block_bbox: [10, 10, 400, 100] },
      { block_label: 'image', block_content: '<img src="figure-c.png">' },
    ],
  },
};
const noBoxParsed = parsePaddleResult(noCoordinates);
assert.equal(noBoxParsed.imageBlocks[0].no, '');
assert.equal(noBoxParsed.imageBlocks[0].unassigned, true, 'missing coordinates must not silently fall back to OCR order');

console.log('Paddle figure ambiguity: 14 assertions passed');
