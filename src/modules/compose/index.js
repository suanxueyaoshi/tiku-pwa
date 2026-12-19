import { xmlEsc } from '../esc.js';
// 自动组卷 compose · 批 2
// 三块：① 按条件抽题 ② 通道（接住选题篮/试卷微操推来的题）③ 模板（先不做）＋ 导出 Word
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as bank from '../bank/index.js';
import { applyPlan, listTemplates } from './templates.js';
import { plainify } from './latex-plain.js';
import {
  normalizeHeader, normalizeLayout, htmlStyle, answerSheetHtml, pageSize, sealMarkup, sealCss,
  ANSWER_SHEET_STYLES,
} from './layout.js';

export { ANSWER_SHEET_STYLES };
import { buildDocx } from './docx.js';
import { scoringRuleFor, describeRule } from '../practice/scoring-rules.js';
import { EXPORT_PAPER_LAYOUT, EXPORT_CONTENT, effectivePaper, exportFileName } from './export-options.js';

// 导出配置已拆到 export-options.js；保留再导出，compose.effectivePaper / compose.exportFileName 路径不变
export { EXPORT_PAPER_LAYOUT, EXPORT_CONTENT, effectivePaper, exportFileName };

/** P1-⑥：组卷侧读评分规则。规则是独立数据，不再往题干里塞"每空 2 分"的手写说明。 */
export function itemScoring(item = {}, q = null) {
  return scoringRuleFor(q ?? { type: item.type ?? 'fill', stem: item.stem ?? '' }, { score: item.score ?? 5 });
}
export function scoringNote(item = {}, q = null) {
  return describeRule(itemScoring(item, q));
}

export const id = 'compose';
export const label = '自动组卷';
export const batch = 2;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/* ---------------- 卷子 ---------------- */

export async function list() {
  const { rows } = await data.list('paper', { limit: 200 });
  return rows.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export async function get(id_) {
  return data.get('paper', id_);
}

/**
 * 取一张卷子"卷面上真正能看到的题"，按卷内顺序返回。
 *
 * 正式卷：questionId 指向题库，正常查库。
 * 讲评卷（按题号切题 / 按图切题）：题目不写正式题库，题面只在卷子自己的 item 快照里——
 *   review-word 用 item.question，review-images 用 item.image / item.parts[].image。
 * 以前组卷详情只按 questionId 查题库，这类卷子预览会整卷变成「题目已删除」。
 * 题目本身仍然只有一份（在卷子上），这里只做读取，不回写题库。
 */
export async function previewQuestions(paper) {
  const items = Array.isArray(paper?.items) ? paper.items : [];
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i] ?? {};
    let q = null;
    if (it.questionId) {
      try { q = await bank.get(it.questionId); } catch { q = null; }
    }
    if (!q && it.question && typeof it.question === 'object') {
      const snap = it.question;
      const parts = Array.isArray(snap.parts) && snap.parts.length
        ? snap.parts
        : [{ answer: it.answer ?? '', solution: it.hint ?? '', score: it.score ?? 5 }];
      q = {
        ...snap,
        id: it.questionId || snap.id || `item_${i}`,
        type: snap.type || it.type || 'solve',
        stem: snap.stem ?? it.stem ?? '',
        options: Array.isArray(snap.options) ? snap.options : [],
        images: Array.isArray(snap.images) ? snap.images : [],
        parts,
      };
    }
    if (!q) {
      const fromParts = Array.isArray(it.parts) ? it.parts.map((p) => p?.image).filter(Boolean) : [];
      const images = [it.image, ...fromParts].filter(Boolean);
      if (images.length || it.answer || it.hint) {
        q = {
          id: it.questionId || `item_${i}`,
          type: 'solve',
          stem: '',
          options: [],
          images,
          parts: [{ answer: it.answer ?? '', solution: it.hint ?? '', score: it.score ?? 5 }],
        };
      }
    }
    if (!q) {
      q = {
        id: it.questionId || `item_${i}`,
        type: 'solve',
        stem: `（第 ${i + 1} 题没有题面）`,
        options: [], images: [], parts: [],
      };
    }
    out.push({ ...q, _i: i, _group: it.group || '试题' });
  }
  return out;
}

/** 从选题篮生成一张卷子。opts.ids 可指定只带勾选的题（去组卷自动带入）；失效题自动跳过。 */
export async function fromCart({ title = '未命名试卷', header = {}, ids = null } = {}) {
  let qs = await bank.cartQuestions();
  if (Array.isArray(ids) && ids.length) {
    const want = new Set(ids);
    qs = qs.filter((q) => want.has(q.id));
  }
  qs = qs.filter((q) => !q.__invalid);
  if (!qs.length) throw fail('E_EMPTY', '选题篮是空的，先去题库加几道');

  const items = qs.map((q, i) => ({
    questionId: q.id,
    order: i + 1,
    score: q.type === 'solve' ? 10 : q.type === 'fill' ? 5 : 5,
    group: q.type === 'solve' ? '二、解答题' : '一、客观题',
    partNo: null,
  }));

  return create({ title, header, items });
}

/** 按条件抽题（题型 + 难度 + 数量） */
export async function generate({ title = '自动组卷', criteria = [], header = {}, subject = '' } = {}) {
  const picked = [];
  for (const c of criteria) {
    // P1：科目可限制，避免自动组卷把语文/数学题混进一张卷
    const { rows } = await bank.list({ type: c.type, difficulty: c.difficulty, subject: subject || undefined });
    const pool = rows.filter((q) => !picked.some((p) => p.id === q.id));
    picked.push(...shuffle(pool).slice(0, c.count ?? 0));
  }
  if (!picked.length) throw fail('E_EMPTY', '按这些条件没抽到题');

  const items = picked.map((q, i) => ({
    questionId: q.id, order: i + 1,
    score: q.type === 'solve' ? 10 : 5,
    group: q.type === 'solve' ? '二、解答题' : '一、客观题',
    partNo: null,
  }));
  return create({ title, header, items });
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export async function create({ title, header = {}, items = [], origin = 'compose' }) {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');

  const totalScore = items.reduce((n, it) => n + (it.score ?? 0), 0);
  // 调用方明确给了满分 = 老师心里有个"这张卷要 150 分"的目标，之后改题分值不能悄悄把它改掉
  const given = header.totalScore;
  const manual = given !== undefined && given !== null && String(given).trim() !== '';
  const { id: pid } = await data.put('paper', {
    title: title.trim() || '未命名试卷',
    header: { ...header, totalScore: manual ? Math.round(Number(given) || 0) : totalScore, totalScoreManual: manual },
    items,
    origin,
    withAnswers: false,
  });
  return { id: pid };
}

/**
 * 套用旧卷：拿一张已有卷子当底稿，复制成一张新卷（题目只复制引用，题目本体不复制、不销毁）。
 * 卷头（含老师手设的满分）、版式、是否附答案页都一起带过去；新卷独立，改它不影响底稿。
 */
export async function duplicate(sourceId, { title } = {}) {
  const src = await get(sourceId);
  if (!src) throw fail('E_NOT_FOUND', '这张卷子已经不在了');
  const finalTitle = String(title ?? `${src.title ?? '未命名试卷'}（副本）`).trim() || '未命名试卷';
  const { id } = await create({
    title: finalTitle,
    header: { ...(src.header ?? {}) },
    items: JSON.parse(JSON.stringify(src.items ?? [])),
    origin: 'reuse',
  });
  if (src.layout) await setLayout(id, src.layout);
  if (src.withAnswers) await setWithAnswers(id, true);
  return { id };
}

export async function updateItems(paperId, items) {
  const p = await get(paperId);
  const totalScore = items.reduce((n, it) => n + (it.score ?? 0), 0);
  const h = p.header ?? {};
  // 卷头满分是老师写的"承诺"，明确设过就别每次改题都覆盖它——
  // 否则「各题合计 ≠ 满分」永远不会出现，一键补齐差额也就没意义了。
  const header = { ...h, totalScore: h.totalScoreManual ? h.totalScore : totalScore };
  await data.put('paper', {
    id: paperId,
    items: items.map((it, i) => ({ ...it, order: i + 1 })),
    header,
  });
  return { ok: true, totalScore };
}

export async function moveItem(paperId, questionId, dir) {
  const p = await get(paperId);
  const items = (p.items ?? []).slice();
  const i = items.findIndex((it) => it.questionId === questionId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= items.length) return { ok: false };
  [items[i], items[j]] = [items[j], items[i]];
  return updateItems(paperId, items);
}

export async function setScore(paperId, questionId, score) {
  const p = await get(paperId);
  const n = Number(score) || 0;
  const items = (p.items ?? []).map((it) => {
    if (it.questionId !== questionId) return it;
    // 已经挂了评分规则的条目，改总分时同步每空分值，别留一份过期的规则
    const scoring = it.scoring
      ? { ...it.scoring, points: n, creditPerBlank: Math.round((n / (it.scoring.blankCount || 1)) * 10) / 10 }
      : null;
    return { ...it, score: n, ...(scoring ? { scoring } : {}) };
  });
  return updateItems(paperId, items);
}

export async function removeItem(paperId, questionId) {
  const p = await get(paperId);
  return updateItems(paperId, (p.items ?? []).filter((it) => it.questionId !== questionId));
}

export async function setWithAnswers(paperId, on) {
  await data.put('paper', { id: paperId, withAnswers: Boolean(on) });
  return { ok: true };
}

/* ---------------- 编辑补短板（第二批） ---------------- */
//
// 用户 2026-11-21：「第二批，第三批继续做」。
// 四件事都在这里，全部是纯数据操作（不联网、不碰界面）：
//   ① 分值按题型一键套用 / 一键补齐差额
//   ② 移出的题能放回去（当次组卷内，由界面记着，这里只负责插回原位）
//   ③ 题型整组上移 / 下移
//   ④ 答题卡的三种样式在 layout.js，这里只负责选。

/** 题型 → 中文名（跟学科定义保持一致） */
export const SCORE_TYPE_LABEL = {
  choice: '选择题', multi: '多选题', judge: '判断题', fill: '填空题', solve: '解答题', other: '其它',
};

/** 出现次数最多的分值（同一题型里可能有人手改过一两道，按众数当"每题分值"更贴近本意） */
function commonScore(list) {
  const tally = new Map();
  for (const it of list) {
    const n = Number(it.score) || 0;
    tally.set(n, (tally.get(n) ?? 0) + 1);
  }
  let best = 0;
  let bestN = -1;
  for (const [score, count] of tally) {
    if (count > bestN || (count === bestN && score > best)) { best = score; bestN = count; }
  }
  return best;
}

/**
 * 按题型统计分值与题数（给「分值套用」那张表用）。
 * @returns {{rows:Array<{type:string,label:string,count:number,score:number,sum:number}>,
 *            total:number, declared:number, gap:number}}
 */
export async function scoreTable(paperId) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');

  const buckets = new Map();
  for (const it of paper.items ?? []) {
    const q = await data.get('question', it.questionId).catch(() => null);
    const type = q?.type || 'other';
    if (!buckets.has(type)) buckets.set(type, []);
    buckets.get(type).push(it);
  }

  const rows = [...buckets.entries()].map(([type, list]) => ({
    type,
    label: SCORE_TYPE_LABEL[type] ?? '其它',
    count: list.length,
    score: commonScore(list),
    sum: sumScore(list),
  }));
  const total = rows.reduce((n, r) => n + r.sum, 0);
  const declared = Number(paper.header?.totalScore) || 0;
  return { rows, total, declared, gap: declared - total };
}

/** 把某种题型的每题分值一次性改成 score（顺手同步已挂的评分规则，别留过期数据） */
export async function applyScoreByType(paperId, type, score) {
  const n = Number(score);
  if (!Number.isFinite(n) || n < 0) throw fail('E_VALIDATION', '分值要填一个不小于 0 的数');
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');

  const items = [];
  let touched = 0;
  for (const it of paper.items ?? []) {
    const q = await data.get('question', it.questionId).catch(() => null);
    if ((q?.type || 'other') !== type) { items.push(it); continue; }
    const scoring = it.scoring
      ? { ...it.scoring, points: n, creditPerBlank: Math.round((n / (it.scoring.blankCount || 1)) * 10) / 10 }
      : null;
    items.push({ ...it, score: n, ...(scoring ? { scoring } : {}) });
    touched += 1;
  }
  if (!touched) return { ok: false, touched: 0, total: sumScore(paper.items ?? []) };
  await updateItems(paperId, items);
  return { ok: true, touched, total: sumScore(items) };
}

/**
 * 一键补齐差额：把卷头满分与各题合计的差，加到最后一题（优先最后一题解答题）。
 * 超了不硬凑——直接告诉老师多了多少分，让他自己减。
 */
export async function fillScoreGap(paperId) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const declared = Number(paper.header?.totalScore) || 0;
  const items = (paper.items ?? []).slice();
  if (!items.length) throw fail('E_EMPTY', '这张卷子是空的，先加几道题');
  if (!declared) throw fail('E_VALIDATION', '卷头还没设满分，先在「卷头与排版」里填上满分');

  const total = sumScore(items);
  const gap = declared - total;
  if (gap === 0) return { ok: true, gap: 0, applied: 0, total, questionId: '' };
  if (gap < 0) throw fail('E_OVERFLOW', `各题合计 ${total} 分，已经超了 ${-gap} 分，先把多出来的减掉（不硬凑）`);

  let idx = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    const q = await data.get('question', items[i].questionId).catch(() => null);
    if (q?.type === 'solve') { idx = i; break; }
  }
  if (idx < 0) idx = items.length - 1;

  const target = items[idx];
  items[idx] = { ...target, score: (Number(target.score) || 0) + gap };
  await updateItems(paperId, items);
  return { ok: true, gap, applied: gap, total: sumScore(items), questionId: target.questionId };
}

/** 把移出的题插回原位（界面记着原索引；索引越界就放末尾） */
export async function insertItem(paperId, item, index = null) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  if (!item?.questionId) throw fail('E_VALIDATION', '这道题记不清是哪一道了');
  const items = (paper.items ?? []).slice();
  const at = Number.isFinite(Number(index))
    ? Math.max(0, Math.min(items.length, Number(index)))
    : items.length;
  items.splice(at, 0, item);
  await updateItems(paperId, items);
  return { ok: true, index: at, total: sumScore(items) };
}

/* ---------------- 卷面拖拽编排（2026-11-21） ---------------- */
//
// 界面上是「卷面 + 试题篮」两个框来回拖，落到数据层只有三件事：
//   ① 卷内挪位置（可能同时换到另一个题型组）→ moveItemTo
//   ② 从篮里加一道进来（位置/组名由落点决定）→ addQuestion
//   ③ 用篮里的一道换掉卷内某道（分值沿用被换的那道）→ replaceItemAt
// 三道都不销毁数据：移出只从卷子拿掉，题库不动；换下来的题由界面放回试题篮。

/** 卷内挪位置：index 是「先把这道题抽走、再插进剩下的数组」的位置 */
export async function moveItemTo(paperId, questionId, { index = null, group = '' } = {}) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const items = (paper.items ?? []).slice();
  const from = items.findIndex((it) => it.questionId === questionId);
  if (from < 0) throw fail('E_NOT_FOUND', '这道题不在这张卷子里');

  const [moved] = items.splice(from, 1);
  const next = group ? { ...moved, group } : moved;
  const at = Number.isFinite(Number(index))
    ? Math.max(0, Math.min(items.length, Number(index)))
    : items.length;
  items.splice(at, 0, next);
  await updateItems(paperId, items);
  return { ok: true, from, to: at };
}

/** 从试题篮加一道题：落点没给组名就沿用卷里同题型所在的组 */
export async function addQuestion(paperId, questionId, { index = null, group = '', score = null } = {}) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const q = await bank.get(questionId).catch(() => null);
  if (!q) throw fail('E_NOT_FOUND', '这道题在题库里找不到了');

  const items = (paper.items ?? []).slice();
  if (items.some((it) => it.questionId === questionId)) {
    throw fail('E_DUPLICATE', '这道题已经在这张卷子里了');
  }

  let g = group;
  if (!g) {
    // 卷里已有同题型的题 → 跟着它那一组走，别凭空多出一个组
    for (const it of items) {
      const oq = await data.get('question', it.questionId).catch(() => null);
      if ((oq?.type || 'other') === (q.type || 'other') && it.group) { g = it.group; break; }
    }
  }
  if (!g) g = q.type === 'solve' ? '二、解答题' : '一、客观题';

  const at = Number.isFinite(Number(index))
    ? Math.max(0, Math.min(items.length, Number(index)))
    : items.length;
  // 注意：Number(null)=0 —— 没传分值时要落到默认值，不能把题变成 0 分
  const given = score === null || score === undefined || score === '' ? NaN : Number(score);
  items.splice(at, 0, {
    questionId,
    order: at + 1,
    score: Number.isFinite(given) && given >= 0 ? given : (q.type === 'solve' ? 10 : 5),
    group: g,
    partNo: null,
  });
  await updateItems(paperId, items);
  return { ok: true, index: at, group: g, total: sumScore(items) };
}

/**
 * 用另一道题替换卷内某道（拖到卡片右侧「换这道」时用）。
 * 分值沿用被换下的那道；评分规则必须清掉——那是给旧题算的，留着会算错分。
 */
export async function replaceItemAt(paperId, targetQuestionId, newQuestionId) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const items = (paper.items ?? []).slice();
  const idx = items.findIndex((it) => it.questionId === targetQuestionId);
  if (idx < 0) throw fail('E_NOT_FOUND', '被换的这道题不在这张卷子里');
  if (items.some((it) => it.questionId === newQuestionId)) {
    throw fail('E_DUPLICATE', '这道题已经在这张卷子里了');
  }
  const nq = await bank.get(newQuestionId).catch(() => null);
  if (!nq) throw fail('E_NOT_FOUND', '换进来的题在题库里找不到了');

  const old = items[idx];
  items[idx] = {
    questionId: newQuestionId,
    order: idx + 1,
    score: Number(old.score ?? 5),
    group: old.group,
    partNo: null,
  };
  await updateItems(paperId, items);
  return { ok: true, index: idx, replaced: targetQuestionId, score: items[idx].score };
}

/** 题型整组上移/下移（「三、解答题」整组挪到「一、选择题」前面） */
export async function moveGroup(paperId, group, dir) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const items = (paper.items ?? []).slice();
  const order = [];
  for (const it of items) {
    const g = it.group || '试题';
    if (!order.includes(g)) order.push(g);
  }
  const i = order.indexOf(group);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return { ok: false, groups: order };

  const swapped = order.slice();
  [swapped[i], swapped[j]] = [swapped[j], swapped[i]];
  const buckets = new Map(swapped.map((g) => [g, []]));
  for (const it of items) buckets.get(it.group || '试题').push(it);
  await updateItems(paperId, swapped.flatMap((g) => buckets.get(g)));
  return { ok: true, groups: swapped };
}

export async function remove(paperId) {
  return data.remove('paper', paperId);
}

/* ---------------- 导出 ---------------- */

/** 导出 .docx：返回 { bytes, fileName, missing } */
export async function exportDocx(paperId, opts = {}) {
  const raw = await get(paperId);
  if (!raw) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const paper = effectivePaper(raw, opts);
  const questions = {};
  const missing = [];
  for (const item of paper.items ?? []) {
    // data.get 对"已删/看不到"的题返回 null（不是抛错）—— 两种都要算进 missing
    const q = await data.get('question', item.questionId).catch(() => null);
    if (!q) missing.push(item.questionId);
    else questions[item.questionId] = q;
  }
  // 材料题：把用到的材料一起取出来（导出时每篇只印一次）
  const materials = {};
  for (const item of paper.items ?? []) {
    const q = questions[item.questionId];
    if (!q?.materialId || materials[q.materialId]) continue;
    const m = await data.get('material', q.materialId).catch(() => null);
    if (m) materials[q.materialId] = m;
  }

  const bytes = buildDocx(paper, questions, materials);
  return { bytes, fileName: exportFileName(paper, { ...opts, format: 'docx' }), missing };
}


/* ---------------- 模板 ---------------- */

export async function applyTemplate(paperId, templateKey) {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');

  const rows = [];
  for (const it of paper.items ?? []) {
    const q = await bank.get(it.questionId).catch(() => null);
    if (q) rows.push(q);
  }
  const plan = applyPlan(rows, templateKey);
  await data.put('paper', { id: paperId, header: plan.header, items: plan.items });
  return { ok: true, count: plan.items.length, template: templateKey };
}

/* ---------------- 导出：网页 / 纯文本 ---------------- */


/** 单文件 HTML：双击就能看，公式转成可读文本（不依赖任何外部资源） */
export async function exportHtml(paperId, opts = {}) {
  const raw = await get(paperId);
  if (!raw) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const paper = effectivePaper(raw, opts);

  const rows = [];
  for (const it of paper.items ?? []) {
    const q = await bank.get(it.questionId).catch(() => null);
    if (q) rows.push({ q, it });
  }

  const groups = new Map();
  for (const { q, it } of rows) {
    const g = it.group || '试题';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push({ q, it });
  }

  const layout = normalizeLayout(paper.layout);
  let n = 0;
  const answerRows = [];
  const body = [...groups.entries()].map(([g, list]) => {
    const inner = list.map(({ q, it }) => {
      n += 1;
      const no = n;
      const optHtml = (q.options ?? []).map((o) => `<div class="opt">${xmlEsc(plainify(o))}</div>`).join('');
      const imgs = (q.images ?? []).map((src) => `<img src="${src}" alt="题图">`).join('');
      const ans = plainify(q.parts?.[0]?.answer ?? q.answer ?? '');
      const sol = plainify(q.parts?.[0]?.solution ?? q.solution ?? '');
      // 学生卷才把答案收到卷末；教师卷（inlineAnswers）就地印在题目后面，卷末不再重复
      if (!paper.inlineAnswers) answerRows.push({ no, ans, sol });
      const scoreTag = layout.showScoreBox ? `　<span class="score">(${it.score ?? 5} 分)</span>` : '';
      const blank = layout.answerSpace ? '<div class="blank"></div>'.repeat(layout.answerSpace) : '';
      const inline = paper.inlineAnswers
        ? `<div class="inline-ans">${ans || sol
          ? `${ans ? `<b>答：</b>${xmlEsc(ans)}` : ''}${sol ? `${ans ? '<br>' : ''}<b>解：</b>${xmlEsc(sol)}` : ''}`
          : '<b>答：</b>（未录答案）'}</div>`
        : '';
      // P1-4 原图卷：有原页裁图就只印原图（保真）；没原页凭证的题照旧印文字。
      const crop = typeof q.sourceCrop === 'string' && q.sourceCrop.startsWith('data:') ? q.sourceCrop : '';
      const originalOnly = paper.renderMode === 'original' && paper.renderText === false && crop;
      if (originalOnly) {
        return `<div class="q"><div class="stem">${no}.${scoreTag}</div><img class="source-crop" src="${crop}" alt="原卷题目"></div>`;
      }
      return `<div class="q"><div class="stem">${no}. ${xmlEsc(plainify(q.stem ?? ''))}${scoreTag}</div>${optHtml}${imgs}${crop ? `<img class="source-crop" src="${crop}" alt="原卷题目">` : ''}${blank}${inline}</div>`;
    }).join('\n');
    return `<h2>${xmlEsc(g)}</h2>\n${inner}`;
  }).join('\n');

  const h = normalizeHeader(paper.header);
  const title = [h.grade, h.className, h.examName].filter(Boolean).join(' ') || `${h.subject}试卷`;
  const meta = [
    h.duration ? `时间：${h.duration} 分钟` : '',
    h.totalScore ? `满分：${h.totalScore} 分` : '',
  ].filter(Boolean).join('　　');
  const headHtml = [
    h.school ? `<div class="exam-school">${xmlEsc(h.school)}</div>` : '',
    `<h1 class="exam-title">${xmlEsc(title)}</h1>`,
    meta ? `<div class="exam-meta">${xmlEsc(meta)}</div>` : '',
    h.byline ? `<div class="exam-byline">${xmlEsc(h.byline)}</div>` : '',
  ].filter(Boolean).join('\n  ');

  // 答案与解析：另起一页放卷末（用户定稿：不占题目位置）。教师卷已经在每题后印过，不再重复
  const answerPage = paper.withAnswers && !paper.inlineAnswers && answerRows.length
    ? `<div class="answer-page${paper.answersOnly ? ' only' : ''}"><h2>参考答案与解析</h2>${answerRows.map((r) => `<div class="answer-item"><b>${r.no}.</b> ${r.ans ? `答案：${xmlEsc(r.ans)}` : (r.sol ? '' : '答案：（未录答案）')}${r.sol ? `${r.ans ? '<br>' : ''}解：${xmlEsc(r.sol)}` : ''}</div>`).join('\n')}</div>`
    : '';

  const paperPage = paper.answersOnly ? '' : `<div class="page">
  ${headHtml}
  <div class="cols">
  ${body}
  </div>
</div>`;

  const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>${xmlEsc(paper.title ?? '试卷')}</title>
<style>${htmlStyle(layout)}${sealCss()}
.answer-page.only{break-before:auto;page-break-before:auto}
.answer-item{margin:6px 0;color:#333}
.inline-ans{margin:6px 0 12px;padding-left:10px;border-left:2px solid #c9d2e3;color:#333;font-size:0.94em}
</style></head><body>
${paper.answersOnly ? '' : sealMarkup(paper.header, 'paper')}
${paperPage}
${answerPage}
</body></html>`;

  return { text: html, fileName: exportFileName(paper, { ...opts, format: 'html' }) };
}

/** 试卷 + 答题卡合并成一个打印文件：先试卷，答题卡另起一页 */
export async function exportBundle(paperId, { style = 'table' } = {}) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const [paperHtml, sheetHtml] = await Promise.all([exportHtml(paperId), exportAnswerSheet(paperId, { style })]);
  const pick = (html) => ({
    style: [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n'),
    body: (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? ''),
  });
  const a = pick(paperHtml.text);
  const b = pick(sheetHtml.text);
  const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>${xmlEsc(paper.title ?? '试卷')} · 试卷+答题卡</title>
<style>${a.style}
${b.style}
.questionnaire-end{break-before:page;page-break-before:always;height:0}
</style></head>
<body>
${a.body}
<div class="questionnaire-end"></div>
${b.body}
</body></html>`;
  return { text: html, fileName: `${safeName(paper.title)}-试卷+答题卡.html` };
}

/** 纯文本：贴到别处（微信、邮件、别的系统）用 */
export async function exportText(paperId, opts = {}) {
  const raw = await get(paperId);
  if (!raw) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const paper = effectivePaper(raw, opts);

  const lines = [paper.title ?? '试卷', ''];
  let n = 0;
  let lastGroup = null;
  const tail = [];   // 学生卷：答案收在最后
  if (!paper.answersOnly) {
    for (const it of paper.items ?? []) {
      const q = await bank.get(it.questionId).catch(() => null);
      if (!q) continue;
      if ((it.group ?? '') !== lastGroup) { lastGroup = it.group ?? ''; lines.push('', lastGroup, ''); }
      n += 1;
      lines.push(`${n}. ${plainify(q.stem ?? '')}　(${it.score ?? 5} 分)`);
      for (const o of q.options ?? []) lines.push(`   ${plainify(o)}`);
      const ans = plainify(q.parts?.[0]?.answer ?? q.answer ?? '');
      const sol = plainify(q.parts?.[0]?.solution ?? q.solution ?? '');
      if (paper.inlineAnswers) {
        lines.push(`   答：${ans || '（未录答案）'}`);
        if (sol) lines.push(`   解：${sol}`);
      } else if (paper.withAnswers) {
        tail.push(`${n}. ${ans ? `答案：${ans}` : ''}${sol ? `${ans ? '　' : ''}解：${sol}` : (ans ? '' : '（未录答案）')}`);
      }
    }
    if (tail.length) lines.push('', '参考答案与解析', '', ...tail);
  } else {
    lines.push('参考答案与解析', '');
    for (const it of paper.items ?? []) {
      const q = await bank.get(it.questionId).catch(() => null);
      if (!q) continue;
      n += 1;
      const ans = plainify(q.parts?.[0]?.answer ?? q.answer ?? '');
      const sol = plainify(q.parts?.[0]?.solution ?? q.solution ?? '');
      lines.push(`${n}. ${ans ? `答：${ans}` : ''}${sol ? `${ans ? '　' : ''}解：${sol}` : '（未录答案）'}`);
    }
  }
  return { text: lines.join('\n'), fileName: exportFileName(paper, { ...opts, format: 'txt' }) };
}

/**
 * 上传一份卷子（Word），解析后**替换**当前卷的题目。
 * · 带答案的卷子：答案留在题库里，但可以把卷子设成"不印答案"→ 得到空白卷
 * · 解析出来的题会先入草稿再自动入库（来源记「上传卷」）
 */
export async function importIntoPaper(paperId, { fileName, bytes, keepAnswers = false }) {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');

  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');

  const importer = await import('../importer/index.js');
  const proof = await import('../proof/index.js');

  const imported = await importer.importFile(fileName, bytes);
  const batchId = imported.batchId;
  const drafts = (await proof.list({ status: 'pending', all: true })).filter((d) => d.batchId === batchId);

  const questionIds = [];
  for (const d of drafts) {
    try {
      const r = await proof.approve(d.id);
      if (r?.questionId) questionIds.push(r.questionId);
    } catch { /* 单条失败不拖垮整卷 */ }
  }

  const rows = [];
  for (const qid of questionIds) {
    const q = await bank.get(qid).catch(() => null);
    if (q) rows.push(q);
  }
  const order = { choice: 0, multi: 1, judge: 2, fill: 3, solve: 4 };
  rows.sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));

  const items = rows.map((q, i) => ({
    questionId: q.id,
    order: i + 1,
    score: q.type === 'solve' ? 10 : 5,
    group: q.type === 'solve' ? '三、解答题' : q.type === 'fill' ? '二、填空题' : '一、选择题',
    partNo: null,
  }));

  await data.put('paper', { id: paperId, items, withAnswers: keepAnswers });
  return { ok: true, count: items.length, batchId };
}

/**
 * 上传一份卷子（PDF/Word/图片），切题后**新建**一张「讲评卷」直接进讲评。
 * 与 importIntoPaper（替换已有卷）不同：这里不要求先有一张 paperId。
 * · 解析出来的题先入草稿、自动入库（来源记「上传卷」）
 * · 默认进入「空白卷讲解」；若该卷已有学生作答记录，老师在讲评页点「已做卷讲评」即可看到错误率
 * · preImported 仅测试用：直接给 { batchId } 跳过 OCR/解析
 */
export async function importToNewPaper({ fileName, bytes, title = '', subject = '', keepAnswers = false, preImported = null } = {}) {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');

  const importer = await import('../importer/index.js');
  const proof = await import('../proof/index.js');

  let batchId = preImported?.batchId ?? null;
  if (!batchId) {
    const imported = await importer.importFile(fileName, bytes, { subject: subject || 'auto' });
    batchId = imported.batchId;
  }
  if (!batchId) throw fail('E_EMPTY', '没切出题目，换一份试试，或在「录题」里手动校对');

  const drafts = (await proof.list({ status: 'pending', all: true })).filter((d) => d.batchId === batchId);

  const questionIds = [];
  for (const d of drafts) {
    try {
      const r = await proof.approve(d.id);
      if (r?.questionId) questionIds.push(r.questionId);
    } catch { /* 单条失败不拖垮整卷 */ }
  }
  if (!questionIds.length) throw fail('E_EMPTY', '切出来的题没通过校验，换一份或在「录题」里手动校对');

  const rows = [];
  for (const qid of questionIds) {
    const q = await bank.get(qid).catch(() => null);
    if (q) rows.push(q);
  }
  const order = { choice: 0, multi: 1, judge: 2, fill: 3, solve: 4 };
  rows.sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));

  const items = rows.map((q, i) => ({
    questionId: q.id,
    order: i + 1,
    score: q.type === 'solve' ? 10 : 5,
    group: q.type === 'solve' ? '三、解答题' : q.type === 'fill' ? '二、填空题' : '一、选择题',
    partNo: null,
  }));

  const baseName = String(fileName || '').replace(/\.[^.]+$/, '') || '讲评卷';
  const finalTitle = title?.trim() || `${baseName} · 讲评卷`;
  const { id: pid } = await create({ title: finalTitle, items, header: {}, origin: 'review-upload' });
  return { ok: true, paperId: pid, count: items.length, batchId };
}

/* ---------------- 卷名 ---------------- */

/** 详情顶栏就地改名：只改 title，题和归档索引都不动。 */
export async function renamePaper(paperId, title) {
  const t = String(title ?? '').trim();
  if (!t) throw fail('E_INVALID', '卷名不能为空');
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  await data.put('paper', { id: paperId, title: t });
  return { ok: true, title: t };
}

/* ---------------- 卷头 / 版式 ---------------- */

export async function setHeader(paperId, patch) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const next = { ...(paper.header ?? {}), ...(patch ?? {}) };
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'totalScore')) {
    // 填的满分跟合计不一样 = 老师明确设了目标分 → 之后改题不再自动改写
    next.totalScoreManual = Math.round(Number(patch.totalScore) || 0) !== sumScore(paper.items ?? []);
  }
  const header = normalizeHeader(next);
  await data.put('paper', { id: paperId, header });
  return { ok: true, header };
}

export async function setLayout(paperId, patch) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const layout = normalizeLayout({ ...(paper.layout ?? {}), ...(patch ?? {}) });
  await data.put('paper', { id: paperId, layout });
  return { ok: true, layout };
}

/* ---------------- 拖动排序（任意位置） ---------------- */

export async function reorderItem(paperId, questionId, toIndex) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const items = [...(paper.items ?? [])];
  const from = items.findIndex((it) => it.questionId === questionId);
  if (from < 0) throw fail('E_NOT_FOUND', '这道题不在这张卷子里');
  const to = Math.min(Math.max(0, Math.round(toIndex)), items.length - 1);
  if (from === to) return { ok: true, moved: 0 };
  const [moved] = items.splice(from, 1);
  items.splice(to, 0, moved);
  const items2 = items.map((it, i) => ({ ...it, order: i + 1 }));
  await data.put('paper', { id: paperId, items: items2 });
  return { ok: true, moved: 1, from, to };
}

/* ---------------- 一键换题 ---------------- */

/**
 * 换一道"同题型、尽量同知识点同难度"的题；已经在卷子里的不选。
 * 找不到就返回 null（前端提示"没有可换的题"）。
 */
export async function swapQuestion(paperId, questionId, opts = {}) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const items = paper.items ?? [];
  const idx = items.findIndex((it) => it.questionId === questionId);
  if (idx < 0) throw fail('E_NOT_FOUND', '这道题不在这张卷子里');

  const used = new Set(items.map((it) => it.questionId));
  const cur = await bank.get(questionId).catch(() => null);

  const { rows } = await bank.list({ limit: 500, type: opts.type ?? cur?.type ?? undefined });
  const candidates = rows.filter((q) => !used.has(q.id));
  const difficulty = opts.difficulty ?? cur?.difficulty;
  const conceptIds = new Set([...(cur?.conceptIds ?? []), ...(opts.conceptIds ?? [])]);

  const score = (q) => {
    let s = 0;
    if (q.difficulty && q.difficulty === difficulty) s += 5;
    const overlap = (q.conceptIds ?? []).filter((c) => conceptIds.has(c)).length;
    s += overlap * 3;
    if (q.type === cur?.type) s += 2;
    return s;
  };

  const best = candidates.map((q) => ({ q, s: score(q) })).sort((a, b) => b.s - a.s)[0];
  if (!best || best.s === 0) return null;

  const next = items.map((it, i) => (i === idx ? { ...it, questionId: best.q.id } : it));
  await data.put('paper', { id: paperId, items: next });
  return { ok: true, questionId: best.q.id, question: best.q };
}

/* ---------------- 双向细目表 ---------------- */

/** 知识点 × 难度 的题数与分值（一张卷子考得偏不偏，一眼看出来） */
export async function specSheet(paperId) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const concepts = await import('../concept/index.js');
  const all = await concepts.list().catch(() => []);
  const nameOf = new Map(all.map((c) => [c.id, c.name]));

  const rows = new Map();
  const byDifficulty = { easy: { n: 0, score: 0 }, medium: { n: 0, score: 0 }, hard: { n: 0, score: 0 } };
  let totalScore = 0;

  for (const it of paper.items ?? []) {
    const q = await bank.get(it.questionId).catch(() => null);
    if (!q) continue;
    const score = Number(it.score ?? 5);
    totalScore += score;
    const diff = q.difficulty ?? 'medium';
    if (byDifficulty[diff]) { byDifficulty[diff].n++; byDifficulty[diff].score += score; }

    const cids = (q.conceptIds ?? []).length ? q.conceptIds : ['__none__'];
    for (const cid of cids) {
      const key = `${cid}|${diff}`;
      const cur = rows.get(key) ?? { conceptId: cid, name: nameOf.get(cid) ?? '（未标知识点）', difficulty: diff, n: 0, score: 0 };
      cur.n++; cur.score += score;
      rows.set(key, cur);
    }
  }

  return {
    totalScore,
    byDifficulty,
    rows: [...rows.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)),
  };
}

/* ---------------- 版本存档 ---------------- */

export async function archive(paperId, note = '') {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const at = Date.now();
  const snap = {
    title: paper.title,
    header: paper.header ?? {},
    layout: paper.layout ?? {},
    items: paper.items ?? [],
    withAnswers: Boolean(paper.withAnswers),
  };
  await data.put('paperVersion', {
    id: `v-${at}`,
    paperId,
    at,
    note: String(note).slice(0, 60),
    totalScore: sumScore(snap.items),
    count: snap.items.length,
    snapshot: snap,
  });
  return { ok: true, id: `v-${at}`, at };
}

function sumScore(items) {
  return (items ?? []).reduce((s, it) => s + (Number(it.score) || 0), 0);
}

export async function listVersions(paperId) {
  const { rows } = await data.list('paperVersion', { where: { paperId }, limit: 200, order: 'at', desc: true });
  return rows;
}

export async function restoreVersion(paperId, versionId) {
  const v = await data.get('paperVersion', versionId);
  if (!v || v.paperId !== paperId) throw fail('E_NOT_FOUND', '找不到这个存档');
  await data.put('paper', { id: paperId, ...v.snapshot });
  return { ok: true };
}

/* ---------------- 答题卡 ---------------- */

export async function exportAnswerSheet(paperId, { style = 'table' } = {}) {
  const paper = await get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  const questions = {};
  for (const it of paper.items ?? []) {
    const q = await bank.get(it.questionId).catch(() => null);
    if (q) questions[it.questionId] = q;
  }
  const html = answerSheetHtml(paper, questions, { style });
  const label = ANSWER_SHEET_STYLES.find((s) => s.v === style)?.label ?? '';
  const tag = style && style !== 'table' && label ? `-${label}` : '';
  return { text: html, fileName: `${safeName(paper.title)}-答题卡${tag}.html`, style };
}

function safeName(s) {
  return String(s ?? '试卷').replace(/[\\/:*?"<>|]/g, '_');
}

/** 给界面预览用：把卷子的版式算成可直接用的数字（纸张毫米、字号、栏数…） */
export function previewLayout(raw) {
  const l = normalizeLayout(raw);
  return { ...l, page: pageSize(l) };
}
export function describe() {
  return { id, label, batch, implemented: true };
}

/**
 * 按知识点自动组卷。
 * · 传父级知识点时，调用方（或这里）要带上子孙 id
 * · 同一变式族只出一次
 * · seed 固定 → 结果可复现（老师"再抽一次"可以换 seed）
 */
export async function generateFromConcepts({
  title = '知识点组卷',
  conceptIds = [],
  count = 10,
  type = '',
  difficulty = '',
  grade = '',
  includeRetired = false,
  seed = null,
  score = null,
  subject = '',
  header = {},
} = {}) {
  const r = await bank.pickByConcepts({ conceptIds, count, type, difficulty, grade, includeRetired, seed, subject });
  if (!r.questions.length) throw fail('E_EMPTY', '这个知识点下还没有题');

  const items = r.questions.map((q, i) => ({
    questionId: q.id,
    order: i + 1,
    score: score ?? (q.type === 'solve' ? 10 : 5),
    group: q.type === 'solve' ? '二、解答题' : '一、客观题',
    partNo: null,
  }));

  const paper = await create({ title, header, items });
  return { ...paper, picked: items.length, poolSize: r.poolSize, short: r.short };
}