import { seedDemo } from './fixtures-demo.mjs';
// 公共题库：改名 + 切换 + 别人共享的题可见
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n公共题库测试\n');

const bankSrc = readFileSync('src/screens/bank.js', 'utf8') + readFileSync('src/screens/bank/toolbar.js', 'utf8');

await test('界面上不再出现"校本库"三个字', () => {
  assert.ok(!bankSrc.includes('校本库'), '还有旧称呼');
});

await test('有「全部 / 我的题目 / 公共题库」三个切换', () => {
  for (const s of ['all', 'mine', 'shared']) assert.ok(bankSrc.includes(`data-scope="${s}"`), `缺 ${s}`);
});

await test('查询带了 scope（切了才会真筛）', () => {
  assert.ok(bankSrc.includes('scope: state.scope'));
});

await test('共享出去的题，别的老师能在"公共题库"里看到', async () => {
  await data.open({ adapter: createMemoryAdapter() });
  await seedDemo(auth);

  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await bank.save({ type: 'choice', stem: '张老师的私有题', options: ['A.1'], parts: [{ answer: 'A' }] });
  const shared = await bank.save({ type: 'choice', stem: '张老师共享的题', options: ['A.1'], parts: [{ answer: 'A' }] });
  await bank.shareToSchool(shared.id);
  assert.equal((await bank.list({ scope: 'shared' })).total, 1, '自己的共享题也应出现在公共题库，便于管理');

  const dup = await bank.save({ type: 'choice', stem: '张老师共享的题', options: ['A.1'], parts: [{ answer: 'A' }] }, { force: true });
  await bank.shareToSchool(dup.id, { force: true });
  const d = await bank.publicDuplicates({ threshold: 95 });
  assert.ok(d.pairs.length >= 1, '公共题库应找出重复对');
  assert.ok(bankSrc.includes('data-public-dedup'), '公共题库没有去重按钮');
  assert.ok(bankSrc.includes('openPublicDedup'), '去重按钮没接逻辑');

  await auth.logout();
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  const pub = await bank.list({ scope: 'shared' });
  assert.equal(pub.total, 2, `李老师应看到 2 道公共题，实际 ${pub.total}`);
  assert.ok(pub.rows[0].stem.includes('共享'));

  const mine = await bank.list({ scope: 'mine' });
  assert.equal(mine.total, 0, '李老师自己没有题');
});

await test('公共题库里仍然是"别人的题不能改"（只读）', () => {
  assert.ok(bankSrc.includes("只读"), '没有只读标记');
  const cardsSrc = readFileSync('src/screens/bank/cards.js', 'utf8');
  assert.ok(cardsSrc.includes('别人的题：只读'), '没有只读标记');
  assert.ok(cardsSrc.includes('r.ownerId !== userId'), '私有操作没有按归属区分');
});

console.log(`\n通过 ${passed} 项\n`);
