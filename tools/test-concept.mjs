import assert from 'node:assert/strict';
import { test, openFresh, passed } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as concept from '../src/modules/concept/index.js';
import * as bank from '../src/modules/bank/index.js';

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\n知识点测试\n');

await test('能建知识点、能建子知识点', async () => {
  const p = await concept.create({ name: '函数' });
  const c = await concept.create({ name: '单调性', parentId: p.id });
  const t = await concept.tree();
  assert.equal(t.length, 1);
  assert.equal(t[0].children[0].name, '单调性');
  assert.ok(c.id);
});

await test('同级重名会被拒', async () => {
  await assert.rejects(() => concept.create({ name: '函数' }), (e) => e.code === 'E_DUPLICATE');
});

await test('子孙 id 能算出来（筛父级要带子级）', async () => {
  const all = await concept.list();
  const parent = all.find((c) => c.name === '函数' && !c.parentId);
  const ids = concept.withDescendants(all, parent.id);
  assert.ok(ids.length >= 2);
});

await test('题目挂知识点后，能按知识点筛出来', async () => {
  const all = await concept.list();
  const parent = all.find((c) => c.name === '函数' && !c.parentId);
  const child = all.find((c) => c.name === '单调性');
  const ids = concept.withDescendants(all, parent.id);

  const q1 = await bank.save({ type: 'fill', stem: '求单调区间', parts: [{ answer: '1' }] });
  const q2 = await bank.save({ type: 'fill', stem: '无关题', parts: [{ answer: '2' }] });
  await concept.assign(q1.id, [child.id]);

  assert.equal((await bank.list({ conceptId: parent.id, conceptIds: ids })).total, 1, '筛父级要连子级一起出');
  assert.equal((await bank.list({ conceptId: parent.id, conceptIds: ids })).rows[0].id, q1.id);
  assert.equal((await bank.list({ conceptId: null, conceptIds: null })).total, 2);
  assert.ok(q2.id);
});

await test('题目能挂多个知识点', async () => {
  const all = await concept.list();
  const a = all[0].id, b = all[1].id;
  const q = await bank.save({ type: 'fill', stem: '多知识点题', parts: [{ answer: '1' }] });
  await concept.assign(q.id, [a, b, a]);
  assert.equal((await concept.ofQuestion(q.id)).length, 2, '去重');
});

await test('删知识点：子节点升为顶层，不连带删', async () => {
  const p = await concept.create({ name: '临时父' });
  const c = await concept.create({ name: '临时子', parentId: p.id });
  await concept.remove(p.id);
  const all = await concept.list();
  assert.equal(all.find((x) => x.id === c.id).parentId, null);
  assert.ok(!all.some((x) => x.id === p.id));
});

await test('一键铺一套常用知识点（英语，之前是空的）', async () => {
  const r = await concept.seed('english');
  assert.ok(r.created > 10, `应该建出十几个，实际 ${r.created}`);
  const t = await concept.tree({ subject: 'english' });
  assert.ok(t.length >= 4, '至少 4 个一级');
  const again = await concept.seed('english');
  assert.equal(again.skipped, true, '已经有就别重复铺');
});

await test('知识点被多少题用了（usage）', async () => {
  const all = await concept.list();
  const cid = all[0].id;
  const q = await bank.save({ type: 'fill', stem: '用量题', parts: [{ answer: '1' }] });
  await concept.assign(q.id, [cid]);
  const u = await concept.usage();
  assert.ok((u.get(cid) ?? 0) >= 1);
});
console.log(`\n通过 ${passed} 项\n`);
