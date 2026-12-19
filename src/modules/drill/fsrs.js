// FSRS 风格调度：稳定性/难度/可提取性；保留旧字段，避免复习页大改。
const DAY = 24 * 60 * 60 * 1000;
const W = [0.4, 0.6, 2.4, 5.8, 4.93, 0.94, 0.86, 0.01, 1.49, 0.14, 0.94, 2.18, 0.05, 0.34, 1.26, 0.29, 2.61, 0.1, 0.5];
const clampD = (d) => Math.min(10, Math.max(1, d));
const clampS = (s) => Math.max(0.1, s);

export function retrievability(stability, elapsedDays) {
  if (!stability || stability <= 0) return 0;
  return Math.pow(1 + Math.max(0, elapsedDays) / (9 * stability), -1);
}

function initialStability(rating) {
  if (rating === 1) return W[0];
  if (rating === 2) return W[0] + W[1];
  if (rating === 4) return W[0] + W[2];
  return W[0] + W[1] * 0.5;
}

function nextStability(prev, rating, r) {
  const s = clampS(Number(prev.stability) || 0);
  if (!s) return initialStability(rating);
  if (rating === 1) {
    return clampS(W[11] * Math.pow(Number(prev.difficulty) || 5, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r)));
  }
  const hard = rating === 2 ? W[15] : 1;
  const easy = rating === 4 ? W[16] : 1;
  return clampS(s * (1 + Math.exp(W[8]) * (11 - clampD(Number(prev.difficulty) || 5)) * Math.pow(s, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1) * hard * easy));
}

/** 兼容旧 review.js 的 nextState 形状，内部换成 FSRS 字段。 */
export function nextState(prev = {}, correct, now = Date.now()) {
  const rating = correct ? 3 : 1;
  const last = Number(prev.lastReviewAt) || now;
  const elapsedDays = Math.max(0, (now - last) / DAY);
  const r = retrievability(Number(prev.stability) || 0, elapsedDays);
  const difficulty = clampD((Number(prev.difficulty) || 5) - W[6] * (rating - 3));
  const stability = nextStability(prev, rating, r);
  const rightStreak = correct ? (Number(prev.rightStreak) || 0) + 1 : 0;
  const wrongCount = correct ? (Number(prev.wrongCount) || 0) : (Number(prev.wrongCount) || 0) + 1;
  // 目标保持率 0.9：间隔天数由稳定性换算；最低 1 天，最长 365 天。
  const days = Math.min(365, Math.max(1, Math.round(stability * (rating === 4 ? 1.3 : 1))));
  const mastered = correct && stability >= 60 && rightStreak >= 3;
  return {
    stage: Math.min(3, Math.floor(days / 3)),
    rightStreak,
    wrongCount,
    nextReviewAt: mastered ? null : now + days * DAY,
    mastered,
    stability,
    difficulty,
    reps: (Number(prev.reps) || 0) + 1,
    lapses: (Number(prev.lapses) || 0) + (correct ? 0 : 1),
    lastReviewAt: now,
    retrievability: r,
    intervalDays: days,
  };
}
