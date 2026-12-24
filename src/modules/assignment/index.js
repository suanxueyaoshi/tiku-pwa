// 作业 assignment · 批 8
// 老师布置（哪个班 + 哪张卷 + 截止时间）→ 学生做 → 老师看谁交了、多少分。
// 关键设计：**布置时把题目快照下来**。
//   · 老师改了卷子，已发出去的作业不变（学生做的是发下来那一版）
//   · 学生不需要有题库权限也能做（快照随作业走）
//   · 真正的防作弊要靠服务端，本地版只是"界面上不给看答案"
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as compose from '../compose/index.js';
import * as bank from '../bank/index.js';
import * as klass from '../class/index.js';
import * as practice from '../practice/index.js';

export const id = 'assignment';
export const label = '作业';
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

async function teacherAssignment(aid, { adminRead = true } = {}) {
  const s = await me();
  if (s.role === 'student') throw fail('E_FORBIDDEN', '学生不能查看或管理作业成绩');
  const a = await data.get('assignment', aid);
  if (!a) throw fail('E_NOT_FOUND', '找不到这份作业');
  if (s.role === 'admin' && !adminRead) throw fail('E_FORBIDDEN', '管理员查看权限不等于修改教师作业的权限');
  if (s.role !== 'admin' && (a.createdBy ?? a.ownerId) !== s.user.id) {
    throw fail('E_FORBIDDEN', '只能管理自己布置的作业');
  }
  return { s, a };
}

/**
 * 学生所在班的 id。名单匹配是主证据；session.user.classIds 兜底
 * （跨设备时新设备可能没有名单副本，但登录时云端已下发了班级）。
 */
async function studentClassIds(s) {
  // 学生可见的班级列表本身就是"当前在班"的权威来源（数据层按名单过滤，且已脱敏）。
  const classes = await klass.list().catch(() => []);
  if (classes.length) return new Set(classes.map((c) => String(c.id)));
  return new Set((s.user?.classIds ?? []).map(String));
}

/** 一次作答/提交落库时的历史班级归属：目标班与本人当前在班取交集；全校作业用本人在班。 */
async function attemptClassIdsFor(s, a) {
  const mine = [...(await studentClassIds(s))];
  const target = [...new Set((a.classIds ?? []).map(String).filter(Boolean))];
  const chosen = target.length ? target.filter((id) => mine.includes(id)) : mine;
  return [...new Set(chosen.length ? chosen : mine)];
}

/**
 * 班级归属校验：作业没指定班=全校可见；指定了班则学生必须在其中一个班。
 * 学生用手改 ID / 猜 ID 拿到别班作业，必须在这里挡住，不能只靠列表过滤。
 */
async function assertVisibleToStudent(s, a) {
  if (s.role !== 'student') return;
  // 云端拉取但班级 ID 尚未映射到本地时，明确不可见，绝不把空 classIds 当成"全校作业"。
  if (a.classMappingPending && !(a.classIds ?? []).length) throw fail('E_FORBIDDEN', '这份作业尚未完成班级绑定');
  const target = (a.classIds ?? []).map(String);
  if (!target.length) return; // 全校作业
  const mine = await studentClassIds(s);
  if (!target.some((id) => mine.has(id))) throw fail('E_FORBIDDEN', '这份作业不是布置给你班的');
}

/** 学生拿到的作业（带班级校验），做题/答题/交卷三步都走它 */
async function studentAssignment(aid) {
  const s = await me();
  if (s.role !== 'student') throw fail('E_FORBIDDEN', '只有学生能做作业');
  const a = await data.get('assignment', aid);
  if (!a) throw fail('E_NOT_FOUND', '找不到这份作业');
  await assertVisibleToStudent(s, a);
  return { s, a };
}

/** 作答记录必须属于当前学生：防止拿别人的 attemptId 串号答题/交卷 */
async function assertMyAttempt(s, attemptId) {
  const attempt = await data.get('attempt', attemptId);
  if (!attempt) throw fail('E_NOT_FOUND', '找不到这次作答');
  if (attempt.ownerId && attempt.ownerId !== s.user.id) throw fail('E_FORBIDDEN', '这不是你的作答');
  return attempt;
}

/* ---------------- 布置 ---------------- */

export async function create({ title = '', paperId, classIds = [], dueAt = null, note = '' } = {}) {
  const s = await me();
  if (s.role === 'student') throw fail('E_FORBIDDEN', '学生不能布置作业');
  if (!paperId) throw fail('E_VALIDATION', '要选一张卷子');
  const normalizedClassIds = [...new Set((classIds ?? []).map(String).filter(Boolean))];
  // 不能把其他老师的班级 ID 填进作业；管理员可跨班布置。
  if (s.role !== 'admin') {
    for (const classId of normalizedClassIds) await klass.get(classId);
  }

  const paper = await compose.get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');

  // 快照题目（含答案，供判分；界面永远不渲染 answer）
  const items = [];
  for (const it of paper.items ?? []) {
    const q = await bank.get(it.questionId).catch(() => null);
    if (!q) continue;
    items.push({
      questionId: q.id,
      type: q.type,
      stem: q.stem,
      options: q.options ?? [],
      images: q.images ?? [],
      score: it.score ?? 5,
      answer: q.parts?.[0]?.answer ?? '',
      solution: q.parts?.[0]?.solution ?? '',
      materialId: q.materialId ?? null,
    });
  }
  if (!items.length) throw fail('E_VALIDATION', '这张卷子没有题');

  const { id: aid } = await data.put('assignment', {
    title: String(title || paper.title || '作业').slice(0, 120),
    paperId,
    paperTitle: paper.title ?? '',
    questionCount: items.length,
    items,
    classIds: normalizedClassIds,
    dueAt: dueAt ? Number(dueAt) : null,
    note: String(note ?? '').slice(0, 500),
    closed: false,
    createdBy: s.user.id,
    createdByName: s.user.name,
    // ownerId 必填：备份恢复/云同步落库走 hardPut，它要求内容行有归属；
    // 同时 createdBy 保留，老师端列表仍按它筛"我布置的"。
    ownerId: s.user.id,
    visibility: 'school',     // 同校可见（数据层按 visibility 判定）
  });
  return { id: aid, questionCount: items.length };
}

export async function close(aid) {
  await teacherAssignment(aid, { adminRead: false });
  await data.put('assignment', { id: aid, closed: true });
  return { ok: true };
}

export async function remove(aid) {
  await teacherAssignment(aid, { adminRead: false });
  await data.remove('assignment', aid);
  return { ok: true };
}

/* ---------------- 查 ---------------- */

export async function get(aid) {
  return data.get('assignment', aid);
}

/** 老师视角：我布置的（管理员看全校） */
export async function listForTeacher() {
  const s = await me();
  const { rows } = await data.list('assignment', { limit: 500 });
  const mine = s.role === 'admin' ? rows : rows.filter((r) => r.createdBy === s.user.id);
  return mine.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

/** 学生视角：布置给"我的班"的、没关的 */
export async function listForStudent() {
  const s = await me();
  if (s.role !== 'student') return [];
  const classes = await klass.list().catch(() => []);
  const myClassIds = classes.map((c) => c.id);
  const ids = myClassIds.length ? myClassIds : (s.user?.classIds ?? []);

  const { rows } = await data.list('assignment', { limit: 500 });
  return rows
    .filter((r) => !r.closed)
    .filter((r) => !(r.classMappingPending && !(r.classIds ?? []).length))
    .filter((r) => (r.classIds ?? []).length === 0 || (r.classIds ?? []).some((x) => ids.includes(x)))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

/* ---------------- 学生做 ---------------- */

/** 去掉答案后的题目（给界面用） */
export function forStudent(assignment) {
  return (assignment?.items ?? []).map((it) => ({
    questionId: it.questionId,
    type: it.type,
    stem: it.stem,
    options: it.options ?? [],
    images: it.images ?? [],
    score: it.score ?? 5,
  }));
}

/** 学生开做：建一次作答，返回题目（无答案） */
export async function beginForStudent(aid) {
  const { s, a } = await studentAssignment(aid);
  if (a.closed) throw fail('E_CONFLICT', '这份作业已经收了');

  const { id: attemptId } = await practice.startAttempt({
    paperId: a.paperId,
    source: 'assignment',
    title: a.title,
    studentName: s.user.name,
  });
  // 历史归属在开做时即固定，后续转班或作业改班不得改写这次作答的班级。
  const classIds = await attemptClassIdsFor(s, a);
  await data.put('attempt', { id: attemptId, assignmentId: aid, classIds });
  return { attemptId, title: a.title, items: forStudent(a), note: a.note ?? '', dueAt: a.dueAt ?? null };
}

/** 学生答一题：用快照里的答案判分 */
export async function answerForStudent(aid, attemptId, index, value) {
  const { s, a } = await studentAssignment(aid);
  await assertMyAttempt(s, attemptId);
  const it = (a?.items ?? [])[index];
  if (!it) throw fail('E_NOT_FOUND', '找不到这道题');

  const question = {
    id: it.questionId,
    type: it.type,
    parts: [{ answer: it.answer, solution: it.solution }],
  };
  return practice.answerQuestion(attemptId, question, value, it.score ?? 5);
}

/** 学生交作业 */
export async function submitForStudent(aid, attemptId) {
  const { s } = await studentAssignment(aid);
  await assertMyAttempt(s, attemptId);
  const a = await get(aid);
  if (a.closed) throw fail('E_CONFLICT', '这份作业已经收了');

  const r = await practice.submitAttempt(attemptId, {
    maxTotal: (a.items ?? []).reduce((n, it) => n + (it.score ?? 5), 0),
  });
  return submit(aid, attemptId).then(() => r);
}

/** 交卷后挂到作业上 */
export async function submit(aid, attemptId) {
  const s = await me();
  const a = await get(aid);
  if (!a) throw fail('E_NOT_FOUND', '找不到这份作业');
  await assertVisibleToStudent(s, a);

  const attempt = await data.get('attempt', attemptId);
  if (!attempt) throw fail('E_NOT_FOUND', '找不到这次作答');
  if (!attempt.finishedAt) throw fail('E_CONFLICT', '还没交卷');
  const attemptIds = (attempt.classIds ?? []).map(String).filter(Boolean);
  // 历史归属优先沿用作答创建时的班级；旧数据没有时按当前作业/班级补一次。
  const classIds = attemptIds.length
    ? attemptIds
    : (s.role === 'student' ? await attemptClassIdsFor(s, a) : (a.classIds ?? []).map(String));

  await data.put('attempt', { id: attemptId, assignmentId: aid, ...(attemptIds.length ? {} : { classIds }) });
  const { rows } = await data.list('assignmentSubmission', { limit: 1000 });
  const existing = rows.find((x) => x.assignmentId === aid && x.studentId === s.user.id);

  await data.put('assignmentSubmission', {
    id: existing?.id,
    assignmentId: aid,
    attemptId,
    // ownerId 保留学生身份：云端同步要据此判「谁写的」，老师端靠 visibility:'school' 读汇总。
    ownerId: s.user.id,
    studentId: s.user.id,
    studentName: attempt.studentName || s.user.name,
    score: attempt.gotScore ?? 0,
    total: attempt.totalScore ?? 0,
    submittedAt: Date.now(),
    classIds,
    visibility: 'school',
  });
  return { ok: true };
}

/** 老师看：谁交了、多少分 */
export async function submissions(aid) {
  await teacherAssignment(aid);
  const { rows } = await data.list('assignmentSubmission', { limit: 1000 });
  return rows
    .filter((r) => r.assignmentId === aid)
    .sort((a, b) => (b.score / (b.total || 1)) - (a.score / (a.total || 1)));
}

/** 作业概况：应交人数、已交、平均分 */
export async function stats(aid) {
  const { a: assignment } = await teacherAssignment(aid);
  const subs = await submissions(aid);

  const classes = await klass.list().catch(() => []);
  const expected = new Set();
  for (const c of classes) {
    if ((assignment.classIds ?? []).length && !(assignment.classIds ?? []).includes(c.id)) continue;
    for (const m of c.members ?? []) expected.add(m.studentId);
  }

  const avg = subs.length
    ? Math.round((subs.reduce((n, x) => n + (x.total ? x.score / x.total : 0), 0) / subs.length) * 1000) / 10
    : 0;

  return {
    expected: expected.size,
    submitted: subs.length,
    missing: expected.size ? Math.max(0, expected.size - subs.length) : 0,
    avgRate: avg,
    avgScore: subs.length ? Math.round((subs.reduce((n, x) => n + x.score, 0) / subs.length) * 10) / 10 : 0,
    named: subs.map((x) => x.studentName),
  };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
