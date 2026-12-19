// 错题间隔复习：FSRS 风格调度；1/3/7/14 旧字段仍保留用于展示。
import * as data from '../data/index.js';
import { nextState } from './fsrs.js';

export { nextState };
export const INTERVALS = [1, 3, 7, 14];
const DAY = 24 * 60 * 60 * 1000;
const keyOf = (questionId) => `drill-review:${questionId}`;

export async function recordAnswer(questionId, correct, now = Date.now()) {
  if (!questionId) return null;
  const id = keyOf(questionId);
  const old = await data.get('settings', id).catch(() => null);
  const prev = old?.value ?? {};
  const value = { ...nextState(prev, Boolean(correct), now), questionId, updatedAt: now };
  await data.put('settings', { id, value });
  return value;
}

export async function dueQuestions(limit = 20, now = Date.now()) {
  const { rows } = await data.list('settings', { limit: 5000 });
  const due = rows
    .filter((r) => String(r.id).startsWith('drill-review:') && r.value && !r.value.mastered)
    .filter((r) => !r.value.nextReviewAt || Number(r.value.nextReviewAt) <= now)
    .sort((a, b) => Number(a.value.nextReviewAt || 0) - Number(b.value.nextReviewAt || 0))
    .slice(0, Math.max(1, Number(limit) || 20));
  return due.map((r) => ({ questionId: String(r.id).slice('drill-review:'.length), ...r.value }));
}
