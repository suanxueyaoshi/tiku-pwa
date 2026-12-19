// 自动标知识点（批量）+ 人工核对支持
// 目标：老师不用一个个点；自动标完能筛出来核对，改错了随时改。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as bank from '../bank/index.js';
import { suggestForQuestion, supportsMathTopics } from './auto-tag.js';

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  return s;
}

/** 高置信度：知识点名字和题干里的词完全对上（score>=3） */
export const HIGH_SCORE = 3;

/**
 * 给题库里"还没标知识点"的题自动打标。
 * @param {{apply?: boolean, limit?: number, onlyUnlabeled?: boolean}} opts
 * @returns {{scanned:number, suggested:number, applied:number, rows:Array}}
 */
export async function autoTagBank({ apply = false, limit = 1000, onlyUnlabeled = true } = {}) {
  await me();
  const all = await import('./index.js').then((m) => m.list());
  const wl = all.filter((c) => c.whitelist === true);
  const concepts = wl.length ? wl : all;
  if (!concepts.length) return { scanned: 0, suggested: 0, applied: 0, rows: [], reason: 'no-concepts' };

  const { rows } = await bank.list({ limit: 5000 });
  const targets = rows
    .filter((q) => (onlyUnlabeled ? !(q.conceptIds ?? []).length : true))
    .slice(0, Math.max(1, limit));

  const out = [];
  let applied = 0;
  for (const q of targets) {
    // 数学话题词表只能用于数学题；语文/英语题跳过，别把数学知识点挂上去。
    // '' / unclassified 是老数据，仍按数学处理（与显示层兜底一致）。
    const subject = q.subject || 'math';
    if (!supportsMathTopics(subject)) continue;
    const s = suggestForQuestion(q, concepts, subject);
    if (!s.length) continue;
    const best = s[0];
    out.push({ questionId: q.id, stem: q.stem, name: best.name, conceptId: best.conceptId, score: best.score, reason: best.reason });

    if (apply && best.score >= HIGH_SCORE) {
      await bank.save({ ...q, conceptIds: [...new Set([...(q.conceptIds ?? []), best.conceptId])], conceptSource: 'auto' }, { force: true });
      applied++;
    }
  }
  return { scanned: targets.length, suggested: out.length, applied, rows: out };
}

/** 核对用：列出"自动标的"题（可按知识点筛） */
export async function autoTaggedQuestions({ conceptId = '', limit = 200 } = {}) {
  await me();
  const { rows } = await bank.list({ limit: 5000 });
  return rows
    .filter((q) => q.conceptSource === 'auto' || (q.conceptIds ?? []).length)
    .filter((q) => (conceptId ? (q.conceptIds ?? []).includes(conceptId) : true))
    .slice(0, limit)
    .map((q) => ({ id: q.id, stem: q.stem, conceptIds: q.conceptIds ?? [], conceptSource: q.conceptSource ?? 'manual' }));
}

/** 人工确认这一批标对了（标记 verified，核对列表里就不再打扰） */
export async function confirmTags(ids = []) {
  await me();
  let n = 0;
  for (const id of ids) {
    const q = await bank.get(id).catch(() => null);
    if (!q) continue;
    await bank.save({ ...q, conceptSource: 'verified' }, { force: true });
    n++;
  }
  return { ok: true, confirmed: n };
}
