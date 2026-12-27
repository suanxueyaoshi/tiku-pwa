// 双轨入库守卫：原页切图随草稿确认入库，题库/讲评看到原卷那道题，文字轨只负责搜索组卷。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, auth, approveWithTeacherConfirm } from './lib/harness.mjs';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as paper from '../src/modules/paper/index.js';
import { stemCellHtml, previewModalHtml, sourceAnchorHtml } from '../src/screens/bank/views.js';

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

const CROP = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
let question = null;
let withCrop = null;

await test('草稿确认入库：原卷切图 + 页码 + 版面框 + 来源文件一起带走', async () => {
  const added = await proof.addDrafts([{
    no: '7', stem: '如图，在△ABC 中，AB＝AC，∠A＝40°，则∠B 的度数是（　　）',
    options: ['A．40°', 'B．50°', 'C．70°', 'D．80°'],
    answer: 'C', type: 'choice', subject: 'math', page: 1, pageEnd: 1,
    sourceDocId: 'pdf-demo-1', sourceFileName: '2025春考数学.pdf',
    sourceCrop: CROP, sourceCropPage: 1, bbox: [46, 446, 854, 696],
  }]);
  assert.equal(added.created, 1);
  const drafts = await proof.list({ status: 'pending' });
  const d = drafts.find((x) => String(x.no) === '7');
  assert.ok(d, '草稿进了待校对队列');
  assert.equal(d.sourceCrop, CROP, '切图留在草稿上');

  const res = await approveWithTeacherConfirm(d.id, {});
  const q = await bank.get(res.questionId);
  assert.equal(q.sourceCrop, CROP, '确认后切图进正式题');
  assert.equal(q.sourceCropPage, 1, '切图页码跟着走');
  assert.equal(q.sourceDocId, 'pdf-demo-1', '原卷凭证 id 跟着走');
  assert.equal(q.source_file, '2025春考数学.pdf', '来源文件是真文件名，不是内部 id');
  assert.equal(q.page, 1, '页码进正式题，「看原卷这块」才找得到');
  assert.deepEqual(q.bbox, [46, 446, 854, 696], '版面框保留');
  assert.match(q.stem, /△ABC/, '文字轨原样保留，没被图覆盖');
  question = q;
});

await test('题库渲染：题面显示原卷切图，文字轨仍可被搜索/组卷', async () => {
  withCrop = (await bank.list({ keyword: '△ABC', limit: 100 })).rows?.find((x) => x.sourceCrop);
  assert.ok(withCrop, '文字轨仍能被搜到');
  const html = stemCellHtml(withCrop);
  assert.match(html, /class="q-img source-crop"/, '列表显示原卷切图');
  assert.match(html, /文字轨（搜索 \/ 组卷 \/ 判分用）/, '文字轨标注用途');
  assert.match(html, /△ABC/, '文字内容没丢');
  const modal = previewModalHtml(withCrop, { mine: true, answer: 'C', solution: '', inCart: false });
  assert.match(modal, /data-source-page/, '预览里有「看原卷这块」');
  assert.match(modal, /原卷切片/, '锚点角标在');
  assert.match(sourceAnchorHtml(withCrop), /2025春考数学\.pdf/, '锚点显示真文件名');
});

await test('普通老题不造假：没有切图就照旧显示题干，没有锚点按钮', () => {
  const old = { id: 'old', stem: '已知 a=1，求 a+1', options: [], parts: [{ answer: '2' }], type: 'fill' };
  assert.doesNotMatch(stemCellHtml(old), /source-crop/);
  assert.doesNotMatch(previewModalHtml(old, { mine: true, answer: '2', solution: '', inCart: false }), /data-source-page/);
  assert.equal(sourceAnchorHtml(old), '');
});

await test('讲评卷快照带切图：普通卷 open 后仍能回原卷', async () => {
  const p = await compose.create({ title: '双轨讲评测试', items: [{ questionId: question.id, score: 5 }] });
  const opened = await paper.open(p.id);
  const item = opened.items.find((it) => it.questionId === question.id);
  assert.ok(item, '题目在卷里');
  assert.equal(item.question.sourceCrop, CROP, '讲评题拿到原卷切图');
  assert.equal(item.question.sourceDocId, 'pdf-demo-1', '讲评题拿到原卷凭证');
  assert.equal(item.question.page, 1, '讲评题拿到页码');
});

await test('接线守卫：切图只做呈现，不允许反向覆盖文字', () => {
  const src = readFileSync('src/screens/proof/source-page.js', 'utf8');
  assert.match(src, /export async function cropSourceForDraft/, '有统一的切图入口');
  assert.match(src, /doc\.kind !== 'pdf'/, 'PDF 仍按文字层定位，不猜坐标');
  const screen = readFileSync('src/screens/proof.js', 'utf8');
  assert.match(screen, /mountSourceCropCard/, '校对页挂了原卷切图卡');
  assert.doesNotMatch(screen, /sourceCrop[\s\S]{0,120}=\s*blocks\(\)\.stem/, '图不写回题干');
  const preview = readFileSync('src/screens/bank/preview.js', 'utf8');
  assert.match(preview, /data-source-page/, '题库预览接了原卷按钮');
  const paperScreen = readFileSync('src/screens/paper.js', 'utf8');
  assert.match(paperScreen, /data-source-page/, '讲评页接了原卷按钮');
});

console.log('\n双轨入库回归通过\n');
