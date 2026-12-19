// AI 工作台 · 出卷核心：一句话的计划 → 从自己题库挑题 → 成卷；平行卷 / AB 卷 / 换一题
// 挑题只认「已入库」的题，待校对 / 已删的题绝不进发给学生的卷子。
import * as compose from '../../compose/index.js';
import * as data from '../../data/index.js';
import * as search from '../../search/index.js';
import { TYPES, normalizePlan } from './intent.js';

/** 可复现的伪随机：seed 一样，抽出来的题就一样；老师「换一批」只需换 seed。 */
export function makeRandom(seed) {
  let x = (Number(seed) || 1) >>> 0;
  if (!x) x = 2463534242;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}

const DIFF_RANK = { easy: 0, medium: 1, hard: 2 };
export const usable = (q) => Boolean(q && q.id && !q.deleted && (q.stage ?? 'active') === 'active');

/** 单题相对计划的匹配分（纯函数），界面「换一题」也复用这套口径。 */
export function matchScore(q, { type = '', difficulty = '', subject = '', conceptIds = [], keywords = [] } = {}) {
  if (!usable(q)) return -1;
  let s = 0;
  if (type && q.type === type) s += 6;
  if (subject && q.subject === subject) s += 3;
  if (difficulty && q.difficulty) {
    const gap = Math.abs((DIFF_RANK[q.difficulty] ?? 1) - (DIFF_RANK[difficulty] ?? 1));
    s += gap === 0 ? 4 : gap === 1 ? 1 : 0;
  }
  const want = new Set((conceptIds ?? []).map(String));
  for (const c of q.conceptIds ?? []) if (want.has(String(c))) s += 5;
  const text = `${q.stem ?? ''} ${(q.tags ?? []).join(' ')}`;
  for (const k of keywords ?? []) if (k && text.includes(k)) s += 2;
  return s;
}

function sortByScore(rows, ctx, rnd) {
  return rows
    .map((q) => ({ q, s: matchScore(q, ctx), r: rnd() }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.r - b.r)
    .map((x) => x.q);
}

/**
 * 按计划从题库池挑题（纯函数）。返回 { items, picked, short, warnings }
 * items 形状直接是 compose.create 要的 [{questionId, order, score, group}]。
 */
export function pickForPlan(plan, pool = [], { excludeIds = [], seed = 1 } = {}) {
  const p = normalizePlan(plan);
  const rows = (Array.isArray(pool) ? pool : []).filter(usable);
  const rnd = makeRandom(seed);
  const used = new Set((excludeIds ?? []).map(String));
  const items = [];
  const warnings = [];
  const ctx = {
    difficulty: p.difficulty, subject: p.subject,
    conceptIds: p.conceptIds, keywords: [...p.keywords, ...p.conceptNames],
  };

  const take = (wantType, n, tag) => {
    let got = 0;
    const ranked = sortByScore(rows.filter((q) => q.type === wantType && !used.has(String(q.id))), { ...ctx, type: wantType }, rnd);
    for (const q of ranked) {
      if (got >= n) break;
      used.add(String(q.id));
      items.push(toItem(q, items.length));
      got += 1;
    }
    if (got < n) warnings.push(`${tag}差 ${n - got} 题`);
    return got;
  };

  for (const b of p.breakdown) {
    const t = TYPES.find((x) => x.id === b.type);
    take(b.type, b.count, t?.label ?? b.type);
  }
  // 题型不满时，用同科目其它题型补齐（不让老师拿到一张半截卷）
  const need = p.count - items.length;
  if (need > 0) {
    const rest = sortByScore(rows.filter((q) => !used.has(String(q.id))), ctx, rnd);
    for (const q of rest.slice(0, need)) {
      used.add(String(q.id));
      items.push(toItem(q, items.length));
    }
    if (items.length < p.count) warnings.push(`题库里符合的题只有 ${items.length} 道，已按现有题成卷`);
  }
  return {
    items,
    picked: items.length,
    short: Math.max(0, p.count - items.length),
    warnings,
  };
}

export function toItem(q, index) {
  return {
    questionId: q.id,
    order: index + 1,
    score: q.type === 'solve' ? 10 : 5,
    group: q.type === 'solve' ? '三、解答题' : q.type === 'fill' ? '二、填空题' : '一、选择题',
    partNo: null,
  };
}

/** 读一份轻量题库池：优先用检索索引，索引不可用时退回全量。 */
export async function loadPool({ limit = 100000 } = {}) {
  try {
    const docs = await search.allDocs({ limit });
    if (Array.isArray(docs) && docs.length) return docs;
  } catch { /* 索引没建好，退回全量 */ }
  const { rows } = await data.list('question', { limit: 3000 });
  return rows;
}

/** ① 一句话出卷：把可编辑的计划落成一张真卷子。 */
export async function createFromPlan(plan, { pool = null, seed = 1 } = {}) {
  const p = normalizePlan(plan);
  const rows = pool ?? await loadPool();
  const r = pickForPlan(p, rows, { seed });
  if (!r.items.length) {
    const e = new Error('题库里没有可用的题：先录几道题，或把知识点条件放宽');
    e.code = 'E_EMPTY';
    throw e;
  }
  const header = {
    subject: p.subject,
    grade: p.grade,
    className: p.className,
    examName: p.title,
  };
  const { id } = await compose.create({ title: p.title, items: r.items, header, origin: 'ai-studio' });
  return { id, title: p.title, ...r, plan: p };
}

/** 给界面下拉用：最近的卷子（id / 标题 / 题数） */
export async function listPaperOptions({ limit = 30 } = {}) {
  const rows = await compose.list();
  return rows.slice(0, limit).map((p) => ({
    id: p.id,
    title: p.title ?? '未命名试卷',
    count: (p.items ?? []).length,
    origin: p.origin ?? '',
  }));
}

async function questionMapOf(paper) {
  const map = {};
  for (const it of paper.items ?? []) {
    const q = await data.get('question', it.questionId).catch(() => null);
    if (q) map[it.questionId] = q;
  }
  return map;
}

/**
 * ③ 照旧卷出同款卷 / AB 卷（纯函数挑题部分）。
 * mode='same' 逐题找同考点同难度的替身；mode='ab' 难度整体抬一档、顺序打乱。
 */
export function buildParallelItems(paper, questionMap = {}, pool = [], { mode = 'same', seed = 7 } = {}) {
  const rnd = makeRandom(seed);
  const rows = (Array.isArray(pool) ? pool : []).filter(usable);
  const originalIds = new Set((paper.items ?? []).map((it) => String(it.questionId)));
  const used = new Set(originalIds);
  const out = [];
  const warnings = [];

  for (const it of paper.items ?? []) {
    const cur = questionMap[it.questionId];
    let difficulty = cur?.difficulty ?? '';
    if (mode === 'ab' && DIFF_RANK[difficulty] !== undefined) {
      difficulty = difficulty === 'hard' ? 'hard' : difficulty === 'easy' ? 'medium' : 'hard';
    }
    const ctx = {
      type: cur?.type ?? '', difficulty,
      subject: cur?.subject ?? '',
      conceptIds: cur?.conceptIds ?? [], keywords: [],
    };
    const ranked = sortByScore(rows.filter((q) => q.type === ctx.type && !used.has(String(q.id))), ctx, rnd);
    // 同题型里挑不到就放宽题型，但仍必须是题库里没用过的题
    const next = ranked[0] ?? sortByScore(rows.filter((q) => !used.has(String(q.id))), ctx, rnd)[0];
    // 题库里实在没有可换的题就跳过这一题，并如实说清楚；
    // 绝不把原题塞回「不重样」的新卷里，那等于骗老师。
    if (!next) { warnings.push(`第 ${out.length + 1} 题没找到可换的题，已略过（题库可用的题不够）`); continue; }
    used.add(String(next.id));
    out.push({ ...toItem(next, out.length), score: it.score ?? toItem(next, out.length).score, group: it.group ?? toItem(next, out.length).group });
  }
  const replaced = out.filter((x, i) => x.questionId !== paper.items?.[i]?.questionId).length;
  if (mode === 'ab') {
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    out.forEach((it, i) => { it.order = i + 1; });
  }
  return { items: out, warnings, replaced };
}

/** ③ 异步：照一张已有卷子生成新卷（题目不重样）。 */
export async function createParallelPaper(paperId, { mode = 'same', seed = 7, pool = null } = {}) {
  const paper = await compose.get(paperId);
  if (!paper) { const e = new Error('找不到这张卷子'); e.code = 'E_NOT_FOUND'; throw e; }
  const rows = pool ?? await loadPool();
  const map = await questionMapOf(paper);
  const r = buildParallelItems(paper, map, rows, { mode, seed });
  if (!r.items.length) { const e = new Error('这张卷子没有题目'); e.code = 'E_EMPTY'; throw e; }
  const label = mode === 'ab' ? 'B 卷（平行卷）' : '同款卷（题目不重样）';
  const title = `${paper.title ?? '练习卷'} · ${label}`;
  const { id } = await compose.create({
    title, items: r.items, header: { ...(paper.header ?? {}), examName: title }, origin: 'ai-studio-parallel',
  });
  return { id, title, ...r, sourcePaperId: paperId, mode };
}

/** ② 换一题：给 10 道同考点同难度的备选，附可读的匹配理由。 */
export function rankSwapCandidates(cur, pool = [], { usedIds = [], limit = 10 } = {}) {
  const used = new Set((usedIds ?? []).map(String));
  const rows = (Array.isArray(pool) ? pool : []).filter((q) => usable(q) && String(q.id) !== String(cur?.id) && !used.has(String(q.id)));
  const ctx = {
    type: cur?.type ?? '', difficulty: cur?.difficulty ?? '', subject: cur?.subject ?? '',
    conceptIds: cur?.conceptIds ?? [], keywords: [],
  };
  const rnd = makeRandom(20261115);
  return sortByScore(rows, ctx, rnd).slice(0, limit).map((q) => {
    const reasons = [];
    if (q.difficulty === cur?.difficulty && cur?.difficulty) reasons.push('同难度');
    const same = (q.conceptIds ?? []).filter((c) => (cur?.conceptIds ?? []).includes(c)).length;
    if (same) reasons.push(`${same} 个同知识点`);
    if (q.type === cur?.type) reasons.push('同题型');
    return { q, score: matchScore(q, ctx), reasons: reasons.length ? reasons.join(' · ') : '题库里较接近的一题' };
  });
}

/** ② 异步：取一张卷子的题目列表 + 原题信息，供界面点「换一题」。 */
export async function paperQuestions(paperId) {
  const paper = await compose.get(paperId);
  if (!paper) { const e = new Error('找不到这张卷子'); e.code = 'E_NOT_FOUND'; throw e; }
  const map = await questionMapOf(paper);
  return {
    paper,
    rows: (paper.items ?? []).map((it, i) => ({ item: it, no: i + 1, q: map[it.questionId] ?? null })),
  };
}

/** ② 异步：把卷子里某题换成备选题（页面点一下就换）。 */
export async function replaceQuestion(paperId, oldQuestionId, newQuestionId) {
  const paper = await compose.get(paperId);
  if (!paper) { const e = new Error('找不到这张卷子'); e.code = 'E_NOT_FOUND'; throw e; }
  const idx = (paper.items ?? []).findIndex((it) => String(it.questionId) === String(oldQuestionId));
  if (idx < 0) { const e = new Error('这道题不在这张卷子里'); e.code = 'E_NOT_FOUND'; throw e; }
  const old = paper.items[idx];
  const q = await data.get('question', newQuestionId).catch(() => null);
  const items = paper.items.map((it, i) => (i === idx ? { ...toItem(q ?? { id: newQuestionId, type: old.group?.includes('解答') ? 'solve' : 'choice' }, i), score: old.score, group: old.group } : it));
  await compose.updateItems(paperId, items);
  return { ok: true, questionId: newQuestionId, title: paper.title };
}
