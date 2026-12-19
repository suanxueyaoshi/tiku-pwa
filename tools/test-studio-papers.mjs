// AI 工作台 · 出卷核心回归：① 计划成卷、② 换一题、③ 同款卷/AB 卷
import assert from 'node:assert/strict';
import { test, openFresh, data } from './lib/harness.mjs';
import * as compose from '../src/modules/compose/index.js';
import {
  usable, matchScore, makeRandom, pickForPlan, toItem,
  createFromPlan, buildParallelItems, createParallelPaper, rankSwapCandidates,
} from '../src/modules/assistant/studio/papers.js';
import { normalizePlan } from '../src/modules/assistant/studio/intent.js';

await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

const mk = (id, type, difficulty, conceptIds = ['c1'], subject = 'math') => ({
  id, stem: `题干 ${id}`, type, difficulty, conceptIds, subject, stage: 'active', deleted: false,
});
const pool = [
  mk('a1', 'choice', 'medium'), mk('a2', 'choice', 'hard'), mk('a3', 'choice', 'easy', ['c2']),
  mk('a4', 'choice', 'medium', ['c2']), mk('a5', 'choice', 'medium', ['c1']),
  mk('b1', 'fill', 'medium'), mk('b2', 'fill', 'easy'), mk('b3', 'fill', 'hard', ['c2']),
  mk('c1', 'solve', 'medium'), mk('c2', 'solve', 'hard'), mk('c3', 'solve', 'medium', ['c2']),
  mk('deleted', 'choice', 'medium'), mk('pending', 'fill', 'medium'),
];
pool.find((q) => q.id === 'deleted').deleted = true;
pool.find((q) => q.id === 'pending').stage = 'pending';
// 让「照旧卷出同款卷」能回查到原题的题型/难度/知识点（真实产品里这些题本来就在 data 里）
for (const q of pool) await data.put('question', { ...q });

const plan = normalizePlan({
  count: 6, subject: 'math', difficulty: 'medium', conceptIds: ['c1'],
  breakdown: [{ type: 'choice', count: 2 }, { type: 'fill', count: 2 }, { type: 'solve', count: 2 }],
});

await test('只挑已入库的题：待校对 / 已删的题绝不进发给学生的卷子', () => {
  assert.equal(usable(pool[0]), true);
  assert.equal(usable(pool.find((q) => q.id === 'pending')), false);
  assert.equal(usable(pool.find((q) => q.id === 'deleted')), false);
  assert.equal(matchScore(pool.find((q) => q.id === 'pending'), { type: 'fill' }), -1);
});

await test('匹配分：同题型 / 同难度 / 同知识点 / 同科目分别加分', () => {
  const ctx = { type: 'choice', difficulty: 'medium', subject: 'math', conceptIds: ['c1'] };
  assert.ok(matchScore(mk('x', 'choice', 'medium', ['c1']), ctx) > matchScore(mk('y', 'fill', 'hard', ['c2'], 'english'), ctx));
  assert.ok(matchScore(mk('x', 'choice', 'easy', ['c1']), ctx) > matchScore(mk('y', 'choice', 'hard', ['c2']), ctx));
});

await test('① 按计划挑题：数量、题型配比、去重、可复现', () => {
  const r = pickForPlan(plan, pool, { seed: 42 });
  assert.equal(r.items.length, 6);
  assert.equal(new Set(r.items.map((x) => x.questionId)).size, 6);
  const byType = (t) => r.items.filter((x) => pool.find((q) => q.id === x.questionId)?.type === t).length;
  assert.equal(byType('choice'), 2);
  assert.equal(byType('fill'), 2);
  assert.equal(byType('solve'), 2);
  assert.equal(r.short, 0);
  assert.ok(!r.items.some((x) => x.questionId === 'pending' || x.questionId === 'deleted'));
  assert.equal(r.items[0].order, 1);
  assert.equal(toItem(mk('z', 'solve', 'easy'), 0).score, 10);
  const again = pickForPlan(plan, pool, { seed: 42 });
  assert.deepEqual(r.items.map((x) => x.questionId), again.items.map((x) => x.questionId));
  const rnd = makeRandom(42);
  assert.ok(rnd() >= 0 && rnd() < 1);
});

await test('① 题库不够时如实报缺口，不悄悄塞无关题凑数', () => {
  const small = pool.slice(0, 3);
  const r = pickForPlan(plan, small, { seed: 1 });
  assert.ok(r.short > 0);
  assert.ok(r.warnings.length > 0);
  assert.equal(r.picked, r.items.length);
});

await test('① 一句话出卷真的落成一张卷子（compose 里能读回来）', async () => {
  const r = await createFromPlan(plan, { pool, seed: 3 });
  assert.ok(r.id);
  const paper = await compose.get(r.id);
  assert.equal(paper.items.length, 6);
  assert.equal(paper.origin, 'ai-studio');
  assert.equal(paper.header.subject, 'math');
  assert.ok(paper.header.totalScore > 0);
});

await test('③ 同款卷：逐题换成题库里不重样的题，考点与题型尽量对齐', () => {
  const paper = { items: [toItem(mk('a1', 'choice', 'medium'), 0), toItem(mk('b1', 'fill', 'medium'), 1)] };
  const map = { a1: pool.find((q) => q.id === 'a1'), b1: pool.find((q) => q.id === 'b1') };
  const r = buildParallelItems(paper, map, pool, { mode: 'same', seed: 9 });
  assert.equal(r.items.length, 2);
  const used = new Set(paper.items.map((x) => x.questionId));
  r.items.forEach((it, i) => {
    assert.ok(!used.has(it.questionId), '新卷不能出现旧卷的原题');
    const old = pool.find((x) => x.id === paper.items[i].questionId);
    const now = pool.find((x) => x.id === it.questionId);
    assert.equal(now.type, old.type, '题型要跟原卷对应位置一致');
  });
  assert.equal(r.replaced, 2);
});

await test('③ AB 卷：难度整体抬一档，仍能生成真卷子', async () => {
  const base = await createFromPlan(plan, { pool, seed: 5 });
  const r = await createParallelPaper(base.id, { mode: 'ab', seed: 11, pool });
  assert.ok(r.id && r.id !== base.id);
  const oldPaper = await compose.get(base.id);
  const newPaper = await compose.get(r.id);
  const oldIds = new Set(oldPaper.items.map((x) => x.questionId));
  assert.ok(newPaper.items.length > 0);
  assert.ok(newPaper.items.every((x) => !oldIds.has(x.questionId)), 'AB 卷题目不能跟 A 卷重样');
  assert.ok(r.title.includes('B 卷'));
});

await test('② 换一题：给 10 道备选，排除原题和卷内题，按同考点同难度排序', () => {
  const cur = pool.find((q) => q.id === 'a1');
  const list = rankSwapCandidates(cur, pool, { usedIds: ['a2', 'b1'], limit: 10 });
  assert.ok(list.length > 0 && list.length <= 10);
  assert.ok(!list.some((x) => x.q.id === 'a1' || x.q.id === 'a2' || x.q.id === 'b1'));
  for (let i = 1; i < list.length; i += 1) assert.ok(list[i - 1].score >= list[i].score);
  assert.ok(list[0].reasons.length > 0);
});

await test('② 备选题里不出现待校对 / 已删题', () => {
  const list = rankSwapCandidates(pool[0], pool, { usedIds: [] });
  assert.ok(!list.some((x) => x.q.id === 'pending' || x.q.id === 'deleted'));
});
