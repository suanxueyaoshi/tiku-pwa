// 学情看板 analytics · 批 8
// 把"作答记录"变成老师看得懂的表：
//   谁做了什么、哪道题全班错得多、每天做了多少。
// 设计：**聚合函数是纯函数**（拿数组算），好测；取数在下面几个薄壳。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as concept from '../concept/index.js';
import * as klass from '../class/index.js';

export const id = 'analytics';
export const label = '班级学情';
export const batch = 8;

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

/* ---------------- 纯聚合（可单测） ---------------- */

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/**
 * 总览
 * attempts: [{ answers:[{correct, auto, score, maxScore, questionId}], gotScore, totalScore, studentName, finishedAt, createdAt }]
 */
export function summarize(attempts) {
  const finished = attempts.filter((a) => a.finishedAt);
  const students = new Set(attempts.map((a) => a.studentName).filter(Boolean));
  const got = finished.reduce((n, a) => n + (a.gotScore ?? 0), 0);
  const total = finished.reduce((n, a) => n + (a.totalScore ?? 0), 0);
  const answers = attempts.flatMap((a) => a.answers ?? []);

  return {
    attempts: attempts.length,
    finished: finished.length,
    students: students.size,
    avgScore: finished.length ? Math.round((got / finished.length) * 10) / 10 : 0,
    avgRate: pct(got, total),
    answers: answers.length,
    right: answers.filter((x) => x.correct === true).length,
    wrong: answers.filter((x) => x.correct === false).length,
    manual: answers.filter((x) => x.auto === false).length,
  };
}

/** 按题目：答对率（只统计学生真答过的） */
export function byQuestion(attempts, questionMap = {}) {
  const map = new Map();
  for (const a of attempts) {
    for (const ans of a.answers ?? []) {
      const qid = ans.questionId;
      if (!qid) continue;
      const rec = map.get(qid) ?? { questionId: qid, answered: 0, right: 0, wrong: 0, manual: 0 };
      rec.answered++;
      if (ans.correct === true) rec.right++;
      else if (ans.correct === false) rec.wrong++;
      else rec.manual++;
      map.set(qid, rec);
    }
  }
  return [...map.values()]
    .map((r) => ({
      ...r,
      stem: questionMap[r.questionId]?.stem ?? '（题目已删除）',
      rightRate: pct(r.right, r.answered - r.manual),
    }))
    .sort((a, b) => a.rightRate - b.rightRate || b.answered - a.answered);
}

/** 按学生 */
export function byStudent(attempts) {
  const map = new Map();
  for (const a of attempts) {
    const name = a.studentName || '（未署名）';
    const rec = map.get(name) ?? { name, attempts: 0, gotScore: 0, totalScore: 0, wrong: 0, manual: 0 };
    rec.attempts++;
    rec.gotScore += a.gotScore ?? 0;
    rec.totalScore += a.totalScore ?? 0;
    for (const ans of a.answers ?? []) {
      if (ans.correct === false) rec.wrong++;
      if (ans.auto === false) rec.manual++;
    }
    map.set(name, rec);
  }
  return [...map.values()]
    .map((r) => ({ ...r, avgScore: Math.round((r.gotScore / r.attempts) * 10) / 10, rate: pct(r.gotScore, r.totalScore) }))
    .sort((a, b) => b.rate - a.rate);
}

/** 按天 */
export function daily(attempts, days = 14) {
  const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
  const map = new Map();
  for (const a of attempts) {
    const t = a.finishedAt ?? a.createdAt;
    if (!t) continue;
    const k = dayKey(t);
    map.set(k, (map.get(k) ?? 0) + 1);
  }
  const out = [];
  const now = Date.now();
  for (let i = days - 1; i >= 0; i--) {
    const k = new Date(now - i * 86400000).toISOString().slice(0, 10);
    out.push({ date: k, count: map.get(k) ?? 0 });
  }
  return out;
}

/** 最难的题（至少要有人答过） */
export function hardest(questionStats, limit = 5) {
  return questionStats.filter((q) => q.answered - q.manual >= 1).slice(0, limit);
}

/* ---------------- 取数 ---------------- */

export async function loadAll() {
  const s = await me();
  const attempts = (await data.list('attempt', { limit: 5000 })).rows;
  if (s.role === 'admin') return attempts;
  if (s.role === 'student') return attempts.filter((a) => a.ownerId === s.user.id);
  // 教师只能统计自己管理班级中的学生；无班级归属的个人练习不混入班级学情。
  const classes = await klass.list();
  const studentIds = new Set(classes.flatMap((c) => (c.members ?? []).map((m) => m.studentId)));
  return attempts.filter((a) => studentIds.has(a.ownerId));
}

export async function report({ days = 14 } = {}) {
  const attempts = await loadAll();
  const questions = {};
  for (const a of attempts) {
    for (const ans of a.answers ?? []) {
      if (!ans.questionId || questions[ans.questionId]) continue;
      const q = await data.get('question', ans.questionId).catch(() => null);
      if (q) questions[ans.questionId] = q;
    }
  }
  const concepts = await concept.list().catch(() => []);
  const qStats = byQuestion(attempts, questions);
  const cStats = byConcept(attempts, questions, concepts);
  return {
    overview: summarize(attempts),
    questions: qStats,
    hardest: hardest(qStats, 6),
    students: byStudent(attempts),
    daily: daily(attempts, days),
    concepts: cStats,
    weakestConcepts: weakestConcepts(cStats, 6),
  };
}

export function describe() {
  return { id, label, batch, implemented: true };
}

/* ---------------- 按知识点 ---------------- */

/**
 * 把作答按知识点汇总。
 * · 一道题挂多个知识点 → 每个知识点都记一次
 * · rollup：父知识点把子孙的作答也算进来（"函数"包含"单调性"）
 * · 答对率分母仍只算"能自动判的"（待人工不算，避免假 0%）
 */
export function byConcept(attempts, questionMap = {}, allConcepts = [], { rollup = true } = {}) {
  const base = new Map();   // conceptId → 统计
  for (const a of attempts) {
    for (const ans of a.answers ?? []) {
      const q = questionMap[ans.questionId];
      const cids = q?.conceptIds ?? [];
      for (const cid of cids) {
        const rec = base.get(cid) ?? { conceptId: cid, answered: 0, right: 0, wrong: 0, manual: 0 };
        rec.answered++;
        if (ans.correct === true) rec.right++;
        else if (ans.correct === false) rec.wrong++;
        else rec.manual++;
        base.set(cid, rec);
      }
    }
  }

  const childrenOf = new Map();
  for (const c of allConcepts) {
    const p = c.parentId ?? null;
    if (!p) continue;
    if (!childrenOf.has(p)) childrenOf.set(p, []);
    childrenOf.get(p).push(c.id);
  }
  const descendants = (cid) => {
    const out = [];
    const stack = [...(childrenOf.get(cid) ?? [])];
    while (stack.length) {
      const x = stack.pop();
      out.push(x);
      stack.push(...(childrenOf.get(x) ?? []));
    }
    return out;
  };

  const rows = [];
  for (const c of allConcepts) {
    const scope = new Set([c.id, ...(rollup ? descendants(c.id) : [])]);
    // 逐条作答看"这道题挂的知识点有没有落在 scope 里"，落在就记一次
    // （不能把子节点的统计相加：一道题同时挂两个子知识点会被数两遍）
    const rec = { conceptId: c.id, answered: 0, right: 0, wrong: 0, manual: 0 };
    for (const a of attempts) {
      for (const ans of a.answers ?? []) {
        const cids = questionMap[ans.questionId]?.conceptIds ?? [];
        if (!cids.some((x) => scope.has(x))) continue;
        rec.answered++;
        if (ans.correct === true) rec.right++;
        else if (ans.correct === false) rec.wrong++;
        else rec.manual++;
      }
    }
    if (!rec.answered) continue;
    rows.push({
      conceptId: c.id,
      name: c.name,
      parentId: c.parentId ?? null,
      depth: 0,
      ...rec,
      rightRate: pct(rec.right, rec.answered - rec.manual),
      own: base.has(c.id),
    });
  }

  // 补上"有作答但知识点被删了"的情况
  for (const [cid, rec] of base) {
    if (allConcepts.some((c) => c.id === cid)) continue;
    rows.push({
      conceptId: cid, name: '（知识点已删除）', parentId: null, depth: 0,
      ...rec, rightRate: pct(rec.right, rec.answered - rec.manual), own: true,
    });
  }

  return rows.sort((a, b) => a.rightRate - b.rightRate || b.answered - a.answered);
}

/** 最弱的知识点（至少要有人真答过） */
export function weakestConcepts(rows, limit = 6) {
  return rows.filter((r) => r.answered - r.manual >= 1).slice(0, limit);
}