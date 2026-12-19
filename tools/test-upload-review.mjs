// 上传试卷讲评（importToNewPaper）测试
// 验证：上传文件 → 切题 → 自动建一张「讲评卷」→ 可直接进讲评（默认空白卷讲解）。
// 不依赖 OCR 后端：用 preImported 跳过真实识别，直接喂 batchId。
import assert from 'node:assert/strict';
import { test, openFresh, summary } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as paper from '../src/modules/paper/index.js';

await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

const BATCH = 'b_upload_review_test';

console.log('\n上传试卷讲评（importToNewPaper）测试\n');

await test('compose.importToNewPaper 是函数', () => {
  assert.equal(typeof compose.importToNewPaper, 'function');
});

await test('草稿 → 建讲评卷：上传后直接生成一张可进讲评的卷子', async () => {
  // 模拟「切题」产出的待校对草稿（用 preImported 跳过真实 OCR）
  await proof.addDrafts([
    { no: '1', stem: '1+1 等于几？', options: ['1', '2', '3', '4'], type: 'choice', answer: '2', batchId: BATCH },
    { no: '2', stem: '2+2 等于几？', options: ['3', '4', '5', '6'], type: 'choice', answer: '4', batchId: BATCH },
    { no: '3', stem: '3+3 等于几？', options: ['5', '6', '7', '8'], type: 'choice', answer: '6', batchId: BATCH },
  ]);
  const r = await compose.importToNewPaper({ fileName: '模拟卷.pdf', preImported: { batchId: BATCH } });
  assert.ok(r.paperId, '应返回新卷 paperId');
  assert.equal(r.count, 3, '三道题都进了卷子');

  const p = await compose.get(r.paperId);
  assert.equal(p.title, '模拟卷 · 讲评卷', '标题带「讲评卷」后缀（去掉文件扩展名）');
  assert.equal(p.origin, 'review-upload', '来源标记为上传讲评');
  assert.equal(p.items.length, 3, '卷子含 3 题');

  // 能直接被讲评页打开
  const opened = await paper.open(r.paperId);
  assert.equal(opened.items.length, 3, '讲评页能打开这张卷子');
});

await test('默认空白卷讲解：进讲评页时 createSession 默认 mode=blank', () => {
  const s = paper.createSession([{ questionId: 'x' }, { questionId: 'y' }]);
  assert.equal(s.mode, 'blank', '默认空白卷讲解');
  assert.equal(s.total, 2);
});

await test('没有切出题目时明确报错，不静默建空卷', async () => {
  await assert.rejects(
    () => compose.importToNewPaper({ fileName: '空.pdf', preImported: { batchId: 'b_no_such_batch' } }),
    (e) => e.code === 'E_EMPTY',
  );
});

summary();
