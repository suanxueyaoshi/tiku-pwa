// 试卷微操 paper · 批 4
// 两个模式：空白卷讲解（只讲题）、已做卷讲评（带对/错标记）。
// 设计取舍：**不出纸**——讲评就在屏幕上进行；进度、标记都可存档。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as compose from '../compose/index.js';

export const id = 'paper';
export const label = '试卷微操';
export const batch = 4;

export const MODES = {
  blank: '空白卷讲解',
  review: '已做卷讲评',
};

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

/* ---------------- 打开一张卷子 ---------------- */

/** 把卷子 + 题目 + 材料拼成"可以讲"的结构 */
export async function open(paperId) {
  await me();
  const paper = await compose.get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');

  // Word 按题号切题的讲评卷：题干/公式/表格/图/答案都在 item 自带的 question 快照里，
  // 不反查题库（草稿只在校对队列，没确认入库）。讲评渲染和题库题完全一样。
  if (paper.origin === 'review-word') {
    const items = (paper.items ?? []).map((it, i) => {
      const q = it.question ?? {};
      const score = it.score ?? q.parts?.[0]?.score ?? 5;
      return {
        questionId: it.questionId,
        question: {
          id: it.questionId,
          kind: 'text',
          stem: q.stem ?? '',
          options: q.options ?? [],
          tables: q.tables ?? [],
          images: q.images ?? [],
          // 双轨草稿进讲评：原页切图 + 锚点一起带过去，讲评看到的也是原卷那道题。
          sourceCrop: q.sourceCrop ?? '',
          sourceCropPage: q.sourceCropPage ?? q.page ?? null,
          sourceFileName: q.sourceFileName ?? q.source_file ?? '',
          sourceDocId: q.sourceDocId ?? '',
          page: q.page ?? null,
          pageEnd: q.pageEnd ?? q.page ?? null,
          bbox: q.bbox ?? null,
          parts: q.parts?.length ? q.parts : [{ answer: '', solution: '', score }],
        },
        answer: '', hint: '', answerImage: '',
        score,
        material: null,
        order: it.order ?? i + 1,
      };
    });
    return { paper, items };
  }

  // 按图切题的讲评卷：题图只属于讲评卷，不入题库。
  // 答案 / 提示 / 答案图存在卷子这一题上（不是题库），讲完能留下来，下次讲还能看到。
  if (paper.origin === 'review-images') {
    const items = (paper.items ?? []).map((it, i) => {
      const answer = String(it.answer ?? '');
      const hint = String(it.hint ?? '');
      const answerImage = String(it.answerImage ?? '');
      const score = it.score ?? 5;
      const parts = Array.isArray(it.parts) && it.parts.length
        ? it.parts
        : [{ image: it.image, page: it.page, box: it.box }];
      return {
        questionId: it.questionId,
        question: {
          id: it.questionId, kind: 'image', images: parts.map((p) => p.image).filter(Boolean), stem: '', options: [],
          parts: [{ answer, solution: hint, score }],
        },
        answer, hint, answerImage, score,
        page: it.page, box: it.box, parts,
        material: null,
        order: it.order ?? i + 1,
      };
    });
    return { paper, items };
  }

  const items = [];
  for (const item of paper.items ?? []) {
    const q = await data.get('question', item.questionId).catch(() => null);
    if (!q) { items.push({ questionId: item.questionId, score: item.score, missing: true }); continue; }
    const material = q.materialId ? await data.get('material', q.materialId).catch(() => null) : null;
    items.push({ questionId: q.id, question: q, score: item.score, material, order: item.order });
  }

  return { paper, items };
}

/* ---------------- 讲课进度（纯函数，好测） ---------------- */

export function createSession(items, { mode = 'blank' } = {}) {
  return {
    mode,
    index: 0,
    total: items.length,
    revealed: [],        // 已公布答案的下标
    marks: {},           // 下标 → 'right' | 'wrong' | 'key'
    startedAt: Date.now(),
  };
}

export function current(session, items) {
  const item = items[session.index];
  if (!item) return null;
  return {
    ...item,
    revealed: session.revealed.includes(session.index),
    mark: session.marks[session.index] ?? null,
  };
}

export function next(session) {
  if (session.index >= session.total - 1) return session;
  return { ...session, index: session.index + 1 };
}

export function prev(session) {
  if (session.index <= 0) return session;
  return { ...session, index: session.index - 1 };
}

export function goto(session, index) {
  const i = Math.max(0, Math.min(session.total - 1, Number(index) || 0));
  return { ...session, index: i };
}

export function reveal(session, index = session.index) {
  if (session.revealed.includes(index)) return session;
  return { ...session, revealed: [...session.revealed, index] };
}

export function hideAll(session) {
  return { ...session, revealed: [] };
}

export function mark(session, value, index = session.index) {
  const marks = { ...session.marks };
  if (!value) delete marks[index];
  else marks[index] = value;     // right | wrong | key
  return { ...session, marks };
}

export function stats(session) {
  const values = Object.values(session.marks);
  return {
    total: session.total,
    done: Object.keys(session.marks).length,
    right: values.filter((v) => v === 'right').length,
    wrong: values.filter((v) => v === 'wrong').length,
    key: values.filter((v) => v === 'key').length,
    revealed: session.revealed.length,
  };
}


/* ---------------- 已做卷讲评：读学生作答 ---------------- */

/** 把一次作答里的答案统一成"选项字母数组"（多选是多个） */
export function lettersOfAnswer(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
  const s = String(value ?? '').toUpperCase();
  const found = s.match(/[A-H]/g);
  return found ? [...new Set(found)] : [];
}

/**
 * 统计一张卷子的作答情况。
 * 返回：
 *   attempts  做了几次
 *   questions Map(questionId → { answered, right, wrong, manual, options: {A:3,B:5…}, rightRate })
 *   ranking   按答对率升序（最难的在前）
 */
export async function attemptStats(paperId) {
  await me();
  const { rows } = await data.list('attempt', { limit: 5000 });
  const mine = rows.filter((a) => a.paperId === paperId && a.finishedAt);

  const questions = new Map();
  for (const a of mine) {
    for (const ans of a.answers ?? []) {
      const qid = ans.questionId;
      if (!qid) continue;
      const rec = questions.get(qid) ?? { questionId: qid, answered: 0, right: 0, wrong: 0, manual: 0, options: {} };
      rec.answered++;
      if (ans.correct === true) rec.right++;
      else if (ans.correct === false) {
        rec.wrong++;
        for (const L of lettersOfAnswer(ans.answer)) rec.options[L] = (rec.options[L] ?? 0) + 1;
      } else rec.manual++;
      questions.set(qid, rec);
    }
  }

  for (const rec of questions.values()) {
    const gradable = rec.answered - rec.manual;
    rec.rightRate = gradable ? Math.round((rec.right / gradable) * 1000) / 10 : 0;
  }

  const ranking = [...questions.values()].sort((a, b) => a.rightRate - b.rightRate || b.answered - a.answered);

  return {
    attempts: mine.length,
    students: new Set(mine.map((a) => a.studentName).filter(Boolean)).size,
    questions,
    ranking,
  };
}
/* ---------------- 纯图卷：把答案 / 提示留在这一题上 ---------------- */

/**
 * 按图切题的卷子没有题库记录，答案、提示、答案图、分值都存在 paper.items 里。
 * 只改指定那一题，其余字段原样保留；普通卷的答案仍要在题库里改。
 */
export async function setItemNotes(paperId, questionId, patch = {}) {
  await me();
  const p = await compose.get(paperId);
  if (!p) throw fail('E_NOT_FOUND', '找不到这张卷子');
  if (p.origin !== 'review-images') throw fail('E_VALIDATION', '这道题的答案请在题库里修改');
  const items = (p.items ?? []).map((it) => {
    if (it.questionId !== questionId) return it;
    const next = { ...it };
    if ('answer' in patch) next.answer = String(patch.answer ?? '').slice(0, 20000);
    if ('hint' in patch) next.hint = String(patch.hint ?? '').slice(0, 20000);
    if ('answerImage' in patch) next.answerImage = String(patch.answerImage ?? '').slice(0, 4000000);
    if ('score' in patch) {
      const n = Number(patch.score);
      next.score = Number.isFinite(n) && n >= 0 ? Math.min(100, Math.round(n * 2) / 2) : 5;
    }
    return next;
  });
  await compose.updateItems(paperId, items);
  return { ok: true };
}

/* ---------------- 答案卷整卷配对 ---------------- */

/**
 * 把切好的答案图按顺序配到题目上（纯函数，不改原数组）。
 * startAt 是 1-based 题号：答案卷只含后半部分题时，可从第 27 题开始配。
 * 多出来的答案图不硬塞，返回 extra 让界面明确提示；不覆盖已写的答案文字 / 提示。
 * 已经有答案图的题会被重新覆盖（重配本来就是这个意思），数量放在 replaced 里好提示。
 */
export function pairAnswerImages(items = [], images = [], { startAt = 1 } = {}) {
  const src = Array.isArray(images) ? images : [];
  const source = Array.isArray(items) ? items : [];
  const total = source.length;
  const from = Math.max(1, Math.min(total || 1, Number(startAt) || 1));
  let paired = 0;
  let replaced = 0;
  const next = source.map((it, i) => {
    const img = src[i - (from - 1)];
    if (i < from - 1 || !img) return it;
    paired += 1;
    if (it.answerImage) replaced += 1;
    return { ...it, answerImage: String(img) };
  });
  return { items: next, paired, replaced, extra: Math.max(0, src.length - paired), from, total };
}

/** 写回卷子：只用于按图切的纯图讲评卷，普通卷答案仍在题库里管 */
export async function applyAnswerImages(paperId, images, { startAt = 1 } = {}) {
  await me();
  const p = await compose.get(paperId);
  if (!p) throw fail('E_NOT_FOUND', '找不到这张卷子');
  if (p.origin !== 'review-images') throw fail('E_VALIDATION', '答案卷配对只用于按图切的讲评卷');
  const r = pairAnswerImages(p.items ?? [], images, { startAt });
  await compose.updateItems(paperId, r.items);
  return { ok: true, paired: r.paired, replaced: r.replaced, extra: r.extra, from: r.from, total: r.total };
}

/** 撤销整卷配对：只清答案图，不动老师手写的答案 / 提示 / 分值 */
export async function clearAnswerImages(paperId) {
  await me();
  const p = await compose.get(paperId);
  if (!p) throw fail('E_NOT_FOUND', '找不到这张卷子');
  if (p.origin !== 'review-images') throw fail('E_VALIDATION', '答案卷配对只用于按图切的讲评卷');
  let cleared = 0;
  const items = (p.items ?? []).map((it) => {
    if (!it.answerImage) return it;
    cleared += 1;
    return { ...it, answerImage: '' };
  });
  await compose.updateItems(paperId, items);
  return { ok: true, cleared };
}

/* ---------------- 存/取进度 ---------------- */

export async function saveSession(paperId, session) {
  await me();
  await data.put('settings', { id: `paperSession:${paperId}`, value: session });
  return { ok: true };
}

export async function loadSession(paperId) {
  const row = await data.get('settings', `paperSession:${paperId}`).catch(() => null);
  return row?.value ?? null;
}

export function describe() {
  return { id, label, batch, implemented: true };
}
