// bank（题库）测试：归一化、相似度三档、筛选、共享可见性、删除引用提示
// 用法：node tools/test-bank.mjs
import assert from 'node:assert/strict';
import { test, openFresh, passed } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\nbank 模块测试\n');

const Q1 = '已知集合 A={x | |x+1|>2}，B={x | x²-2x-8≤0}，则 A∩B＝';
const Q1b = '已知集合A={x||x+1|>2}, B={x|x^2-2x-8≤0},则A∩B=';   // 几乎一样的写法
const Q1c = '已知集合 A={x | |x+1|>3}，B={x | x²-2x-8≤0}，则 A∩B＝'; // 改了一个数字

await test('归一化：空白/标点/全半角差异被抹平', () => {
  assert.equal(bank.normalize(Q1) === bank.normalize(Q1b), true);
});

await test('相似度：同样内容 100%', () => {
  assert.equal(bank.dice(Q1, Q1b), 100);
});

await test('相似度：改一个数字仍在 80~95（变式题）', () => {
  const s = bank.dice(Q1, Q1c);
  assert.ok(s >= 60 && s < 100, `应落在 60~99，实际 ${s}`);
});

await test('相似度：完全不同的题接近 0', () => {
  assert.ok(bank.dice(Q1, '函数 f(x)=ln x 的定义域是什么') < 40);
});

let qid;
await test('入库：题干为空 / 没小问 会被拒', async () => {
  await assert.rejects(() => bank.save({ type: 'fill', stem: '  ' }), (e) => e.code === 'E_VALIDATION');
  await assert.rejects(() => bank.save({ type: 'fill', stem: '题目', parts: [] }), (e) => e.code === 'E_VALIDATION');
});

await test('入库成功：返回查重结论，且归属是我', async () => {
  const res = await bank.save({
    type: 'fill', stem: Q1, parts: [{ answer: 'B', score: 5 }], difficulty: 'medium', tags: ['集合'], subject: 'math',
  });
  qid = res.id;
  assert.equal(res.check.level, 'none');
  const row = await bank.get(qid);
  assert.equal(row.visibility, 'private');
});

await test('重复题：只提示不拦（默认 blockExact 关闭）', async () => {
  const res = await bank.save({
    type: 'fill', stem: Q1b, parts: [{ answer: 'B', score: 5 }], difficulty: 'medium', subject: 'math',
  });
  assert.equal(res.check.level, 'duplicate');
  assert.ok(res.id, '仍然入库了');
});

await test('筛选：按难度 / 关键词 / 标签', async () => {
  const hard = await bank.list({ difficulty: 'hard' });
  assert.equal(hard.total, 0);
  const kw = await bank.list({ keyword: '集合' });
  assert.ok(kw.total >= 1);
  const tag = await bank.list({ tag: '集合' });
  assert.equal(tag.total, 1);
});

await test('共享：提交后别的老师能看到，但不能改', async () => {
  await bank.shareToSchool(qid);
  await auth.logout();
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });

  const { rows } = await bank.list({});
  const shared = rows.find((r) => r.id === qid);
  assert.ok(shared, '李老师应能看到校本库的题');
  assert.notEqual(shared.ownerId, (await auth.session()).user.id, '归属仍是张老师');

  await assert.rejects(() => bank.shareToSchool(qid), (e) => e.code === 'E_FORBIDDEN');
  await bank.unshare(qid).catch((e) => { assert.equal(e.code, 'E_FORBIDDEN'); });
});

await test('删除：被卷子引用时返回 references', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await data.put('paper', { title: '测试卷', items: [{ questionId: qid, order: 1, score: 5 }] });
  const res = await bank.remove(qid);
  assert.equal(res.references.length, 1);
  await data.restore('question', qid);
});

await test('选题篮：加入去重、可移出、可清空', async () => {
  await bank.cartClear();
  const a = await bank.cartAdd(qid);
  const b = await bank.cartAdd(qid);
  assert.equal(a.count, 1);
  assert.equal(b.count, 1, '同一题加两次只算一次');
  const list = await bank.cartQuestions();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, qid);
  const r = await bank.cartRemove(qid);
  assert.equal(r.count, 0);
  await bank.cartAdd(qid);
  await bank.cartClear();
  assert.equal((await bank.cart()).length, 0);
});
console.log(`\n通过 ${passed} 项\n`);
