// 试卷档案数据层回归：入库即归档 / 并档 / 改名 / 副本 / 移出 / 老卷接管。
// 关键铁律：档案只存索引（卷名 + 题号 + 版式 A3），一道题都不复制。
import assert from 'node:assert/strict';
import { test, openFresh, data } from './lib/harness.mjs';
import { DEMO_LOGIN } from './fixtures-demo.mjs';
import * as registry from '../src/modules/standard-paper/registry.js';

await openFresh({ seed: true, login: DEMO_LOGIN.zhang });

const newQ = async (o) => (await data.put('question', {
  type: 'fill', subject: 'math', difficulty: 'medium', stem: '题干', ...o,
})).id;

let q1; let q2; let q3;
await test('入库即归档：同卷多题并到同一份档案，版式恒 A3', async () => {
  q1 = await newQ({ no: '1', stem: '第一题', answer: 'A' });
  q2 = await newQ({ no: '2', stem: '第二题', answer: 'B' });
  q3 = await newQ({ no: '3', stem: '第三题', answer: 'C' });
  const id1 = await registry.attachQuestion({ key: '2026 春考数学', title: '2026 春考数学' }, q1);
  const id2 = await registry.attachQuestion({ key: '2026 春考数学', title: '2026 春考数学' }, q2);
  const id3 = await registry.attachQuestion({ key: '2026 春考数学', title: '2026 春考数学' }, q3);
  assert.equal(id1, id2, '同一份卷只建一份档案');
  assert.equal(id2, id3);

  const list = await registry.listArchives();
  assert.equal(list.length, 1);
  assert.equal(list[0].size, 'a3', '归档版式恒 A3');
  assert.equal(list[0].count, 3);
  assert.deepEqual(list[0].questionIds, [q1, q2, q3], '题号按入库顺序');
  assert.equal(list[0].stem, undefined, '档案里没有题干');
  assert.equal(list[0].options, undefined, '档案里没有选项');

  const qs = await registry.questionsOf(list[0]);
  assert.deepEqual(qs.map((x) => x.no), ['1', '2', '3'], '读出来按题号排');
  assert.equal((await registry.summarize(list[0], qs)).meta.split(' · ')[0], '3 题');
});

await test('改名：只改档案，不动题；撞名提示后仍允许', async () => {
  const a = (await registry.listArchives())[0];
  const before = await data.get('question', q1);

  const r = await registry.renameArchive(a.id, '2026 春考数学（定稿）');
  assert.equal(r.title, '2026 春考数学（定稿）');
  assert.equal(r.duplicates.length, 0);
  assert.equal((await data.get('question', q1)).stem, before.stem, '题没被改');
  assert.equal((await data.get('question', q1)).paperId, a.id, '题的档案归属没变');

  const r2 = await registry.renameArchive(a.id, '   ').then(() => null, (e) => e);
  assert.match(String(r2?.message ?? ''), /不能为空/, '空名拒绝');
});

await test('撞名允许但会报出来', async () => {
  const a = (await registry.listArchives())[0];
  const id2 = await registry.attachQuestion({ key: '乙卷', title: '乙卷' }, await newQ({ no: '1' }));
  const r = await registry.renameArchive(id2, a.title);
  assert.equal(r.title, a.title, '撞名不拦，直接改');
  assert.equal(r.duplicates.length >= 1, true, '但要把撞上的报出来');
});

await test('副本：共用同一批题，不复制题目', async () => {
  const a = (await registry.listArchives()).find((x) => x.key === '2026 春考数学');
  const r = await registry.duplicateArchive(a.id);
  assert.match(r.title, /副本/);
  const copy = await registry.getArchive(r.id);
  assert.deepEqual(copy.questionIds, a.questionIds, '副本指向同一批题');
  assert.notEqual(copy.key, a.key, '副本有自己的卷标识，不会抢原卷的并档位');
  assert.equal(copy.size, 'a3');
});

await test('移出归档：只删索引，题目一道不删', async () => {
  const copy = (await registry.listArchives()).find((x) => /副本/.test(x.title));
  const orig = (await registry.listArchives()).find((x) => x.key === '2026 春考数学');
  const before = await registry.questionsOf(copy);
  assert.equal(before.length, 3);
  await registry.removeArchive(copy.id);
  const still = await data.getMany('question', copy.questionIds);
  assert.equal(still.length, 3, '题目还在题库');
  assert.equal((await registry.listArchives()).some((x) => x.id === copy.id), false, '档案已移出');
  assert.equal((await data.get('question', q1)).paperId, orig.id, '副本共用题，移出副本不影响原卷归属');
});

await test('同一份卷重新导入：复活原档案，卷名保持改过的那个', async () => {
  const a = (await registry.listArchives()).find((x) => x.key === '2026 春考数学');
  const renamed = '2026 春考数学（定稿）';
  await registry.renameArchive(a.id, renamed);
  await registry.removeArchive(a.id);
  assert.equal((await registry.listArchives()).some((x) => x.key === '2026 春考数学'), false);

  const back = await registry.attachQuestion({ key: '2026 春考数学', title: '2026 春考数学' }, q1);
  assert.equal(back, a.id, '还是原来那份档案');
  const restored = await registry.getArchive(a.id);
  assert.equal(restored.title, renamed, '卷名不被覆盖');
  assert.equal(restored.deleted, false);
});

await test('老卷接管：确认后才建索引，并给题回写 paperId', async () => {
  const l1 = await newQ({ no: '1', stem: '老卷第一题', source_file: '高一期末数学.pdf' });
  const l2 = await newQ({ no: '2', stem: '老卷第二题', source_file: '高一期末数学.pdf' });
  assert.equal((await data.get('question', l1)).paperId ?? null, null, '接管前没有归属');

  const id = await registry.adoptLegacy({
    key: '高一期末数学.pdf',
    title: '高一期末数学',
    questionIds: [l1, l2],
  });
  const archive = await registry.getArchive(id);
  assert.equal(archive.title, '高一期末数学');
  assert.equal(archive.size, 'a3', '接管进来的也是 A3');
  assert.deepEqual(archive.questionIds, [l1, l2]);
  assert.equal((await data.get('question', l1)).paperId, id, '题回写了档案 id');
  assert.equal((await data.get('question', l2)).paperKey, '高一期末数学.pdf', '也写下卷标识');
});

console.log('\n试卷档案数据层回归通过\n');
