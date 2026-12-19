// 学生端 student · 批 5
// 职责：把"学生能做的事"收敛到这一层，界面只调这里。
// 现在能做：看可做的卷子 → 开一次作答 → 逐题作答（自动判分）→ 交卷 → 看结果。
import * as auth from '../auth/index.js';
import * as data from '../data/index.js';
import * as compose from '../compose/index.js';
import * as paper from '../paper/index.js';
import * as practice from '../practice/index.js';

export const id = 'student';
export const label = '学生端';
export const batch = 5;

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

/** 开一次作答：返回卷子内容（题目 + 材料），不含答案 */
export async function begin(paperId) {
  const s = await me();
  const d = await paper.open(paperId);
  const items = (d.items ?? [])
    .filter((x) => x.question)
    .map((x) => ({
      questionId: x.question.id,
      score: x.score ?? 5,
      question: stripAnswer(x.question),
      material: x.material ? { title: x.material.title, body: x.material.body } : null,
    }));

  const { id: attemptId } = await practice.startAttempt({
    paperId,
    source: 'student',
    title: d.paper?.title ?? '练习',
    studentName: s.user.name,
  });

  return { attemptId, title: d.paper?.title ?? '练习', items, total: items.length };
}

/**
 * 交一题：**判分用的是库里的真题**，不是界面上那份"去掉答案"的副本。
 * （界面拿不到答案，判分必须回到数据层做。）
 */
export async function answer(attemptId, item, value) {
  const qid = item?.questionId ?? item?.question?.id;
  if (!qid) throw fail('E_VALIDATION', '这道题没有 id');
  const full = await data.get('question', qid);
  if (!full) throw fail('E_NOT_FOUND', '题库里找不到这道题（可能被删了）');
  return practice.answerQuestion(attemptId, full, value, item.score ?? 5);
}

/** 交卷：算总分 + 逐题对错 */
export async function finish(attemptId, { maxTotal = 0 } = {}) {
  const r = await practice.submitAttempt(attemptId, { maxTotal });
  const attempt = await practice.getAttempt(attemptId);
  return { ...r, attempt };
}

/** 我的历史（按时间倒序） */
export async function myHistory() {
  await me();
  return practice.listAttempts();
}

/** 去掉答案，避免"答案在题目里"被学生看到 */
export function stripAnswer(question) {
  const { parts, ...rest } = question ?? {};
  return {
    ...rest,
    parts: (parts ?? []).map((p) => ({ no: p.no, stem: p.stem, score: p.score })),
  };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
