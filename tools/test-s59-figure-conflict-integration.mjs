import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as importer from '../src/modules/importer/index.js';
import * as proof from '../src/modules/proof/index.js';
import { parseFigureBoxes } from '../src/modules/importer/figure-boxes.js';
import { cropFigureBoxes } from '../src/modules/importer/figure-crops.js';
import { evaluateApproval } from '../src/modules/proof/approval.js';
import { openFresh } from './lib/harness.mjs';

const file = 'test-data/local-sample-corpus/samples/synthetic/S59-图片归属歧义布局.json';
const raw = JSON.parse(readFileSync(file, 'utf8'));
await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });
const figures = parseFigureBoxes(raw.markdown, raw.layout);
assert.equal(figures.length, 1);
assert.equal(figures[0].unassigned, true);
assert.deepEqual(figures[0].candidateNos, ['1', '2']);
const preserved = await cropFigureBoxes('', figures);
assert.equal(preserved.length, 1);
assert.equal(preserved[0].unassigned, true);
await importer.createDrafts(raw.markdown, { source: '图片识别 · S59 合成回归', figures: preserved });
const drafts = await proof.list();
const candidates = drafts.filter((d) => d.figureConflict && d.figureConflictDetails && d.figureConflictDetails.some((x) => x.candidateNos && x.candidateNos.includes('1') && x.candidateNos.includes('2')));
assert.equal(candidates.length, 2, '两个候选题都必须进入带冲突标记的校对草稿');
for (const draft of candidates) {
  const approval = evaluateApproval(draft);
  assert.ok(approval.warnings.some((w) => w.code === 'IMAGE_CONFLICT'));
  assert.equal(approval.needsConfirm, true);
}
console.log('S59 end-to-end: 未归属 → 两道候选题标记 → IMAGE_CONFLICT 人工确认，全部通过');
