// 题库 ↔ 试题篮 互斥显示 + 双向拖拽（2026-11-21）
// 验证：在篮里的题从题库列表隐藏、但总数恒定；双向拖拽接线与按钮兜底都在。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, openFresh } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';

const SRC = (p) => fs.readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\n题库 ↔ 试题篮 双向拖拽测试\n');

const a = await bank.save({ type: 'choice', stem: '互斥显示测试题甲：下列说法正确的是（ ）', options: ['A. 甲', 'B. 乙'], parts: [{ answer: 'A' }] });
const b = await bank.save({ type: 'fill', stem: '互斥显示测试题乙：填空____', parts: [{ answer: '乙' }] });
const c = await bank.save({ type: 'choice', stem: '互斥显示测试题丙：另一个选择题（ ）', options: ['A. 甲', 'B. 乙'], parts: [{ answer: 'B' }] });

await test('默认口径零回归：bank.list 不传 excludeCart 时三题都在', async () => {
  const r = await bank.list({ limit: 100 });
  assert.ok([a.id, b.id, c.id].every((id) => r.rows.some((x) => x.id === id)));
  assert.equal(r.cartTotal, 0);
});

await test('加篮即从题库隐藏，但总数仍把篮里的题算进去', async () => {
  await bank.cartAdd(b.id);
  const all = await bank.list({ limit: 100 });
  const view = await bank.list({ limit: 100, excludeCart: true });
  assert.ok(!view.rows.some((x) => x.id === b.id), '篮里的题不该出现在题库列表');
  assert.ok(view.rows.some((x) => x.id === a.id));
  assert.equal(view.cartTotal, 1);
  assert.equal(view.total + view.cartTotal, all.total, '总数恒定：题库可见 + 篮中命中');
  assert.equal(view.all, all.all, '全库总数不随拖拽变化');
});

await test('移出后题按原样回到题库，不销毁题目', async () => {
  await bank.cartRemove(b.id);
  const view = await bank.list({ limit: 100, excludeCart: true });
  assert.ok(view.rows.some((x) => x.id === b.id));
  assert.equal(view.cartTotal, 0);
  assert.ok(await data.get('question', b.id), '移出只改归属，题目本身还在');
});

await test('科目计数分桶：可见 + 篮中 = 全量', async () => {
  await bank.cartAdd(c.id);
  const counts = await bank.subjectCounts({});
  assert.equal(counts.visible.all + counts.cart.all, counts.all);
  assert.ok(counts.cart.all >= 1);
  await bank.cartClear();
});

await test('题库页接线：双向拖拽、分解统计、知识点树标注、按钮兜底都在', () => {
  const bjs = SRC('screens/bank.js');
  const drag = SRC('screens/bank/cart-drag.js');
  const finder = SRC('screens/bank/finder.js');
  const cards = SRC('screens/bank/cards.js');
  const cart = SRC('ui/question-cart.js');
  for (const s of [
    'q.excludeCart = true', 'cartTotal', 'finder?.sync(total + cartTotal, cartTotal, total)',
    'wireBankCartDrag(', 'data-count-cart', 'locateQuestion(',
    'data-drag-card data-from="bank"', 'data-drag-handle', '加入试题篮：这道题从题库隐藏',
  ]) assert.ok(bjs.includes(s), `bank.js 缺 ${s}`);
  for (const s of [
    'mountPointerDrag(', 'data-from="bank"', 'data-from="basket"',
    'undoLast', 'basketHit(', 'bankHit(', 'CART_SOFT_LIMIT',
  ]) assert.ok(drag.includes(s), `cart-drag.js 缺 ${s}`);
  assert.ok(finder.includes('＝ 题库 ${state.lastVisible'), '顶部要有分解统计');
  assert.ok(finder.includes('conceptCartUsage(') && finder.includes('篮 ${inCart}'), '知识点树要标注含篮中几题');
  assert.ok(cards.includes('data-from="bank"') && cards.includes('+ 加入篮'), '题卡要有拖属性且保留按钮');
  assert.ok(cart.includes('data-from="basket"') && cart.includes('data-drag-handle'), '篮内条目要能拖回题库');
});
