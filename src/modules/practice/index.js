// 判分引擎 practice · 批 5
// 纯函数为主：好测、好改、不依赖界面。
// 判分口径（用户已定）：单选按字母；多选"少选给一半、错选给 0"；
//   填空做归一化比较（全半角/空格/大小写/常见写法）；解答题交人工。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as klass from '../class/index.js';
import { scoringRuleFor, gradeByRule, countBlanks, MODES, DEFAULT_PARTIAL_RATIO } from './scoring-rules.js';

// P1-⑥：评分规则是可存档的数据，组卷/讲评可以直接读，不用再靠题干里的手写说明
export { scoringRuleFor, describeRule, withScoring, MODES } from './scoring-rules.js';

export const id = 'practice';
export const label = '判分引擎';
export const batch = 5;

/* ---------------- 作答信号：用时 / 自评把握 / 错因 ----------------
 * 这三个字段决定「是不会、是慢、还是粗心」，是学情方案最便宜的原料。
 * 全部可选：学生不点就不记，不打断做题。
 */
export const CONFIDENCE_LEVELS = ['sure', 'unsure', 'guess'];
export const ERROR_CAUSES = ['concept', 'calc', 'read', 'method', 'time'];
const MAX_DURATION_MS = 6 * 60 * 60 * 1000;   // 超过 6 小时视为挂机，不记

/** 只收合法值，脏数据一律丢掉；返回空对象表示这次没有可用信号 */
export function sanitizeSignals({ durationMs, confidence, errorCause } = {}) {
  const out = {};
  const d = Number(durationMs);
  if (Number.isFinite(d) && d >= 0) out.durationMs = Math.min(MAX_DURATION_MS, Math.round(d));
  if (CONFIDENCE_LEVELS.includes(confidence)) out.confidence = confidence;
  if (ERROR_CAUSES.includes(errorCause)) out.errorCause = errorCause;
  return out;
}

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

/* ---------------- 答案归一化 ---------------- */

/** 全角 → 半角、去空格、统一小写、统一几种常见写法 */
export function normalizeAnswer(input) {
  return String(input ?? '')
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
    .replace(/[，,、；;]/g, ',')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[−–—]/g, '-')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')   // \frac{a}{b} → a/b
    .replace(/\\dfrac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
    .replace(/\\sqrt\{([^{}]+)\}/g, '√$1')
    .replace(/\$/g, '')
    .toLowerCase();
}

/** 填空题：把"答案"拆成可接受的多个写法 */
export function acceptedAnswers(answer) {
  const raw = String(answer ?? '');
  const parts = raw.split(/[；;]|或|或者/).map((x) => x.trim()).filter(Boolean);
  return (parts.length ? parts : [raw]).map(normalizeAnswer).filter(Boolean);
}

/* ---------------- 单选 / 多选 / 判断 ---------------- */

function lettersOf(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim().toUpperCase()).filter(Boolean).sort();
  const s = String(value ?? '').toUpperCase();
  const found = s.match(/[A-H]/g);
  return found ? [...new Set(found)].sort() : [];
}

export function gradeChoice(question, picked) {
  const correct = lettersOf(question?.parts?.[0]?.answer ?? '');
  const mine = lettersOf(picked);
  const ok = mine.length === 1 && correct.length === 1 && mine[0] === correct[0];
  return { correct: ok, ratio: ok ? 1 : 0, auto: true, expected: correct.join('') };
}

export function gradeMulti(question, picked) {
  const correct = lettersOf(question?.parts?.[0]?.answer ?? '');
  const mine = lettersOf(picked);
  if (!mine.length) return { correct: false, ratio: 0, auto: true, expected: correct.join(''), reason: '没选' };

  const wrong = mine.filter((x) => !correct.includes(x));
  if (wrong.length) {
    return { correct: false, ratio: 0, auto: true, expected: correct.join(''), reason: `选了不该选的 ${wrong.join('')}` };
  }
  if (mine.length === correct.length) {
    return { correct: true, ratio: 1, auto: true, expected: correct.join('') };
  }
  // 少选：给一半（用户定的口径，现已显式写进 scoring-rules.js 的规则对象）
  return { correct: false, ratio: DEFAULT_PARTIAL_RATIO, auto: true, expected: correct.join(''), reason: '少选，给一半' };
}

export function gradeJudge(question, picked) {
  const correct = normalizeAnswer(question?.parts?.[0]?.answer ?? '');
  const mine = normalizeAnswer(picked);
  const toBool = (s) => (['对', '正确', '√', 'true', 't', '1', '是'].includes(s) ? '对' : ['错', '错误', '×', 'false', 'f', '0', '否'].includes(s) ? '错' : s);
  const ok = toBool(mine) === toBool(correct) && correct !== '';
  return { correct: ok, ratio: ok ? 1 : 0, auto: true, expected: correct };
}

export function gradeFill(question, input) {
  const accepted = acceptedAnswers(question?.parts?.[0]?.answer ?? '');
  if (!accepted.length) return { correct: null, ratio: 0, auto: false, expected: '', reason: '这题没有标准答案，需人工' };
  const mine = normalizeAnswer(input);
  if (!mine) return { correct: false, ratio: 0, auto: true, expected: accepted[0], reason: '没填' };
  const ok = accepted.includes(mine);
  return { correct: ok, ratio: ok ? 1 : 0, auto: true, expected: accepted[0] };
}

/* ---------------- P1-⑥ 多空按空计分 ---------------- */

/**
 * 多空题（语法填空 / 默写 / 一行多空）：每题拆成若干空，答对几个给几分。
 * 规则来自 scoringRuleFor()，不在题干里写"每空 2 分"这种人肉说明。
 */
export function gradeBlanks(question, input, score = 5) {
  const expected = question?.parts?.[0]?.answer ?? question?.answer ?? '';
  const rule = scoringRuleFor(question, { score });
  const g = gradeByRule(rule, expected, input);
  return {
    correct: g.ratio === 1,
    ratio: g.ratio,
    auto: true,
    expected: String(expected),
    scoring: rule,
    detail: g.detail,
  };
}

/* ---------------- 统一入口 ---------------- */

export function gradeQuestion(question, answer) {
  const type = question?.type ?? 'fill';
  if (type === 'choice') return { ...gradeChoice(question, answer), type };
  if (type === 'multi') return { ...gradeMulti(question, answer), type };
  if (type === 'judge') return { ...gradeJudge(question, answer), type };
  if (type === 'fill') {
    // 单空仍走老口径；只有确实是多空才按空计分，避免改变既有判分行为
    if (countBlanks(question) >= 2) return { ...gradeBlanks(question, answer), type };
    return { ...gradeFill(question, answer), type };
  }
  return { correct: null, ratio: 0, auto: false, expected: '', type, reason: '解答题需人工判' };
}

/* ---------------- 一次作答（attempt） ---------------- */

export async function startAttempt({ paperId = null, source = 'paper', title = '', studentName = '', term = '' } = {}) {
  const s = await me();
  const { id: attemptId } = await data.put('attempt', {
    paperId: paperId ?? null,
    source,
    title,
    studentName: studentName || s.user.name,
    term: term || String(new Date().getFullYear()) + '学年',
    answers: [],          // [{ questionId, answer, ratio, correct, auto, score, durationMs?, confidence?, errorCause? }]
    totalScore: 0,
    gotScore: 0,
    startedAt: Date.now(),
    finishedAt: null,
  });
  return { id: attemptId };
}

export async function answerQuestion(attemptId, question, answer, maxScore = 5, signals = {}) {
  await me();
  const a = await data.get('attempt', attemptId);
  if (!a) throw fail('E_NOT_FOUND', '找不到这次作答');
  if (a.finishedAt) throw fail('E_CONFLICT', '这次作答已经交卷了');

  const g = gradeQuestion(question, answer);
  const score = g.ratio ? Math.round(maxScore * g.ratio * 10) / 10 : 0;
  // P1-⑥：把这次用的评分规则一并存档，讲评时能解释「为什么给这几分」
  const scoring = scoringRuleFor(question, { score: maxScore });
  const extra = sanitizeSignals(signals);
  const answers = [...(a.answers ?? []).filter((x) => x.questionId !== question.id), {
    questionId: question.id,
    answer: Array.isArray(answer) ? answer.join('') : String(answer ?? ''),
    ratio: g.ratio,
    correct: g.correct,
    auto: g.auto,
    score,
    maxScore,
    expected: g.expected,
    scoring,
    conceptIds: [...(question.conceptIds ?? [])],   // 存档：以后算学生知识掌握用
    at: Date.now(),
    ...extra,                                       // 用时 / 自评把握 / 错因（可缺）
  }];
  await data.put('attempt', { id: attemptId, answers });
  return { ok: true, ...g, score, ...extra };
}

/**
 * 补记作答信号：学生答完再点「会/不确定/猜」或「错因」时调用。
 * 只允许改这三个可选字段，答案与对错一律不动；交卷后也能补记（回看时补）。
 */
export async function tagAnswer(attemptId, questionId, patch = {}) {
  await me();
  const a = await data.get('attempt', attemptId);
  if (!a) throw fail('E_NOT_FOUND', '找不到这次作答');
  const extra = sanitizeSignals(patch);
  if (!Object.keys(extra).length) return { ok: true, changed: 0 };
  let changed = 0;
  const answers = (a.answers ?? []).map((x) => {
    if (x.questionId !== questionId) return x;
    changed++;
    return { ...x, ...extra };
  });
  if (!changed) throw fail('E_NOT_FOUND', '这次作答里没有这道题');
  await data.put('attempt', { id: attemptId, answers });
  return { ok: true, changed, ...extra };
}

export async function submitAttempt(attemptId, { maxTotal = 0 } = {}) {
  await me();
  const a = await data.get('attempt', attemptId);
  if (!a) throw fail('E_NOT_FOUND', '找不到这次作答');
  const answers = a.answers ?? [];
  const gotScore = Math.round(answers.reduce((n, x) => n + (x.score ?? 0), 0) * 10) / 10;
  const totalScore = maxTotal || answers.reduce((n, x) => n + (x.maxScore ?? 0), 0);
  await data.put('attempt', { id: attemptId, gotScore, totalScore, finishedAt: Date.now() });
  return {
    gotScore,
    totalScore,
    right: answers.filter((x) => x.correct === true).length,
    wrong: answers.filter((x) => x.correct === false).length,
    manual: answers.filter((x) => x.auto === false).length,
    count: answers.length,
  };
}

export async function getAttempt(attemptId) {
  return data.get('attempt', attemptId);
}

export async function listAttempts({ paperId = null } = {}) {
  const s = await me();
  const { rows } = await data.list('attempt', { limit: 500 });
  let visible = rows;
  if (s.role === 'student') {
    visible = rows.filter((r) => r.ownerId === s.user.id);
  } else if (s.role === 'teacher') {
    const classes = await klass.list();
    const studentIds = new Set(classes.flatMap((c) => (c.members ?? []).map((m) => m.studentId)));
    visible = rows.filter((r) => studentIds.has(r.ownerId));
  }
  return visible
    .filter((r) => (paperId ? r.paperId === paperId : true))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export function describe() {
  return { id, label, batch, implemented: true };
}
