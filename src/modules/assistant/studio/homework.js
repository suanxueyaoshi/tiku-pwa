// AI 工作台 · ⑤ 错题变作业：从班级共性错题出「基础版 / 提升版」两套巩固卷
// 数据只来自真实作答（analytics.report 或 ⑧ 批改回流的同形状汇总），不靠模型猜谁错了。
import * as compose from '../../compose/index.js';
import * as analytics from '../../analytics/index.js';
import * as concept from '../../concept/index.js';
import { usable, toItem } from './papers.js';

const DIFF_RANK = { easy: 0, medium: 1, hard: 2 };

/** 共性错题：至少错 1 次、正确率不高于 threshold（0~100），按错得多的排前面（纯函数）。 */
export function collectWrong(report, { threshold = 70, limit = 8 } = {}) {
  const rows = Array.isArray(report?.questions) ? report.questions : [];
  return rows
    .filter((r) => Number(r.wrong ?? 0) > 0 && Number(r.rightRate ?? 100) <= threshold)
    .sort((a, b) => (b.wrong ?? 0) - (a.wrong ?? 0) || (a.rightRate ?? 0) - (b.rightRate ?? 0))
    .slice(0, limit)
    .map((r) => ({
      questionId: String(r.questionId),
      stem: String(r.stem ?? ''),
      wrong: Number(r.wrong ?? 0),
      answered: Number(r.answered ?? 0),
      rightRate: Number(r.rightRate ?? 0),
    }));
}

/** 错题挂了哪些知识点，按「错的人次」聚合，取最需要补的几个（纯函数）。 */
export function wrongConcepts(wrongRows, questionMap = {}, concepts = [], { limit = 3 } = {}) {
  const counts = new Map();
  for (const w of wrongRows ?? []) {
    const q = questionMap[w.questionId];
    for (const cid of q?.conceptIds ?? []) {
      const cur = counts.get(String(cid)) ?? { conceptId: String(cid), wrong: 0, questions: 0 };
      cur.wrong += w.wrong;
      cur.questions += 1;
      counts.set(String(cid), cur);
    }
  }
  const nameOf = new Map((concepts ?? []).map((c) => [String(c.id), c.name]));
  return [...counts.values()]
    .map((x) => ({ ...x, name: nameOf.get(x.conceptId) ?? '（未标知识点）' }))
    .sort((a, b) => b.wrong - a.wrong || b.questions - a.questions)
    .slice(0, limit);
}

function pickSet(wrongRows, questionMap, pool, topics, { level, count }) {
  const rows = (Array.isArray(pool) ? pool : []).filter(usable);
  const used = new Set();
  const picked = [];
  const topicIds = new Set(topics.map((t) => t.conceptId));
  const originalIds = new Set(wrongRows.map((w) => w.questionId));
  const wantRank = level === 'advanced' ? 1 : 0;

  const scoreOf = (q) => {
    let s = 0;
    for (const c of q.conceptIds ?? []) if (topicIds.has(String(c))) s += 6;
    const d = DIFF_RANK[q.difficulty ?? 'medium'] ?? 1;
    s += level === 'advanced' ? (d >= 1 ? 4 : 0) : (d <= 1 ? 4 : 0);
    s -= Math.abs(d - wantRank);
    if (originalIds.has(String(q.id))) s -= 3;      // 优先给没做过的新题，原题最后兜底
    if (used.has(String(q.id))) s -= 100;
    return s;
  };

  const ranked = rows.slice().sort((a, b) => scoreOf(b) - scoreOf(a) || String(a.id).localeCompare(String(b.id)));
  for (const q of ranked) {
    if (picked.length >= count) break;
    // 只要跟「同知识点」或「同难度层」沾边就收；全不沾边的别硬塞进巩固卷
    if (scoreOf(q) < 3) continue;
    if (used.has(String(q.id))) continue;
    used.add(String(q.id));
    picked.push(q);
  }
  // 题库题不够，把原题放回去重做（巩固卷里重做错题本来就是合理动作）
  if (picked.length < count) {
    for (const w of wrongRows) {
      if (picked.length >= count) break;
      const q = questionMap[w.questionId] ?? rows.find((x) => String(x.id) === w.questionId);
      if (q && !used.has(String(q.id))) { used.add(String(q.id)); picked.push(q); }
    }
  }
  return picked;
}

/** 两套卷的挑题（纯函数）：基础版重做+同层新题，提升版换更难的变式。 */
export function buildHomeworkSets({ wrongRows = [], questionMap = {}, pool = [], concepts = [], count = 8 } = {}) {
  const topics = wrongConcepts(wrongRows, questionMap, concepts);
  const basic = pickSet(wrongRows, questionMap, pool, topics, { level: 'basic', count });
  const advanced = pickSet(wrongRows, questionMap, pool, topics, { level: 'advanced', count });
  const warnings = [];
  if (!wrongRows.length) warnings.push('还没有作答/批改数据：先录一次批改，或从「班级诊断」看有没有数据。');
  if (basic.length < count) warnings.push(`基础版只凑到 ${basic.length} 题：题库里同知识点的题不够，已用原题重做补齐。`);
  if (advanced.length < count) warnings.push(`提升版只凑到 ${advanced.length} 题：难题不够，已用现有题补齐。`);
  return { topics, basic, advanced, warnings };
}

/** ⑤ 异步：一次生成两张卷子，返回可直接跳组卷页的 id。 */
export async function createHomeworkPapers({ report = null, pool = [], count = 8, days = 30 } = {}) {
  const r = report ?? await analytics.report({ days });
  const nodes = await concept.list().catch(() => []);
  const wrong = collectWrong(r);
  const questionMap = {};
  for (const w of wrong) {
    const q = pool.find((x) => String(x.id) === w.questionId);
    if (q) questionMap[w.questionId] = q;
  }
  const sets = buildHomeworkSets({ wrongRows: wrong, questionMap, pool, concepts: nodes, count });
  const make = async (label, list) => {
    const items = list.map((q, i) => toItem(q, i));
    if (!items.length) return null;
    const title = `错题巩固 · ${label} · ${items.length} 题`;
    const { id } = await compose.create({ title, items, origin: 'ai-studio-homework', header: { examName: title } });
    return { id, title, count: items.length };
  };
  const basicPaper = await make('基础版', sets.basic);
  const advancedPaper = await make('提升版', sets.advanced);
  return { ...sets, wrong, basicPaper, advancedPaper };
}
