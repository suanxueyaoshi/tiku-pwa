// 刷题 drill · 批 7（二期：知识点与刷题）
// 一句话：学生自己挑知识点 → 一次一题 → 立刻判对错 → 错题重练。
// 数据：每次刷题记一条 attempt（source='drill'），学情看板能直接吃到。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as bank from '../bank/index.js';
import * as practice from '../practice/index.js';
import * as review from './review.js';

export const id = 'drill';
export const label = '刷题';
export const batch = 7;
export const implemented = true;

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

export const MODES = {
  random: '随机刷',
  concept: '按知识点刷',
  wrong: '错题重练',
  review: '今日复习',
};

/**
 * 开一轮刷题。
 * @param {object} opts
 * @param {string[]} opts.conceptIds 知识点（空 = 不限）
 * @param {string} opts.difficulty easy/medium/hard（空 = 不限）
 * @param {string} opts.type 题型（空 = 不限）
 * @param {number} opts.count 题数（1~50）
 * @param {string} opts.mode random | concept | wrong
 */
export async function start({ conceptIds = [], difficulty = '', type = '', count = 10, mode = 'random', subject = '' } = {}) {
  const s = await me();
  const raw = Number(count);
  const n = Math.min(50, Math.max(1, Number.isFinite(raw) && raw >= 1 ? Math.round(raw) : raw === 0 ? 1 : 10));

  let questions = [];
  if (mode === 'wrong') {
    questions = await wrongQuestions(n);
  } else if (mode === 'review') {
    const due = await review.dueQuestions(n);
    for (const item of due) {
      const q = await bank.get(item.questionId).catch(() => null);
      if (q) questions.push(q);
    }
  } else {
    const picked = await bank.pickByConcepts({ conceptIds, difficulty, type, count: n, subject });
    questions = picked?.questions ?? picked?.rows ?? [];
  }

  const attempt = await practice.startAttempt({
    source: 'drill',
    title: `${MODES[mode] ?? '刷题'} · ${questions.length} 题`,
    paperId: null,
    studentName: s.user.name,
  });

  return {
    attemptId: attempt.id,
    mode,
    count: questions.length,
    questionIds: questions.map((q) => q.id),
    questions,
  };
}

/**
 * 按指定题号开一轮（今日计划用）：只做计划里那几道，不重新抽题。
 * 题目被删/找不到就跳过，最后如实返回实际题数。
 */
export async function startByIds(questionIds = [], { title = '今日计划' } = {}) {
  const s = await me();
  const ids = [...new Set((questionIds ?? []).filter(Boolean))].slice(0, 50);
  const questions = [];
  for (const qid of ids) {
    const q = await bank.get(qid).catch(() => null);
    if (q) questions.push(q);
  }
  if (!questions.length) return { attemptId: null, mode: 'plan', count: 0, questionIds: [], questions: [] };

  const attempt = await practice.startAttempt({
    source: 'drill',
    title: `${title} · ${questions.length} 题`,
    paperId: null,
    studentName: s.user.name,
  });
  return {
    attemptId: attempt.id,
    mode: 'plan',
    count: questions.length,
    questionIds: questions.map((q) => q.id),
    questions,
  };
}

/** 错题：从自己之前的作答里挑判错的题 */
export async function wrongQuestions(limit = 10) {
  const s = await me();
  const { rows } = await data.list('attempt', { limit: 200 });
  const mine = rows.filter((a) => a.studentName === s.user.name || a.studentId === s.user.id);
  const wrongIds = [];
  for (const a of mine) {
    for (const ans of a.answers ?? []) {
      if (ans.correct === false && ans.questionId && !wrongIds.includes(ans.questionId)) wrongIds.push(ans.questionId);
    }
  }
  const out = [];
  for (const qid of wrongIds.slice(0, limit)) {
    const q = await bank.get(qid).catch(() => null);
    if (q) out.push(q);
  }
  return out;
}

/** 答一题：判对错 + 记进 attempt；signals 可带用时/把握/错因 */
export async function answer(attemptId, questionOrId, value, score = 5, signals = {}) {
  await me();
  // 可以传整道题，也可以只传题号（会自动取回来）
  const question = typeof questionOrId === 'string'
    ? await bank.get(questionOrId).catch(() => null)
    : questionOrId;
  if (!question || !question.id) throw fail('E_NOT_FOUND', '找不到这道题');
  const r = await practice.answerQuestion(attemptId, question, value, score, signals);
  const g = practice.gradeQuestion(question, value);
  if (g.correct !== null) await review.recordAnswer(question.id, g.correct).catch(() => {});
  return {
    correct: g.correct,
    ratio: g.ratio,
    auto: g.auto,
    expected: g.expected,
    reason: g.reason ?? '',
    answer: question?.parts?.[0]?.answer ?? '',
    solution: question?.parts?.[0]?.solution ?? '',
    attempt: r,
  };
}

/** 补记把握/错因：只改可选字段，不动答案与对错 */
export async function tag(attemptId, questionId, patch = {}) {
  await me();
  return practice.tagAnswer(attemptId, questionId, patch);
}

export async function finish(attemptId) {
  await me();
  return practice.submitAttempt(attemptId, { maxTotal: 0 });
}

/** 这一轮的对错统计 */
export async function progress(attemptId) {
  await me();
  const a = await data.get('attempt', attemptId);
  if (!a) throw fail('E_NOT_FOUND', '找不到这次刷题');
  const answers = a.answers ?? [];
  return {
    answered: answers.length,
    right: answers.filter((x) => x.correct === true).length,
    wrong: answers.filter((x) => x.correct === false).length,
    manual: answers.filter((x) => x.correct === null).length,
    answers,
  };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
