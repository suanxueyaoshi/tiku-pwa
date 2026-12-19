// AI 工作台 · 统一出口
// 十项能力的清单、共用上下文、以及一个「说一句话 → 该干什么」的调度器。
// 界面（screens/assistant/studio.js）只认这一个入口，逻辑改动不散落到 UI。
export * from './intent.js';
export * from './memory.js';
export * from './llm.js';
export * from './papers.js';
export * from './materials.js';
export * from './homework.js';
export * from './review.js';
export * from './grading.js';
export * from './deliver.js';
export * from './prep.js';

import * as concept from '../../concept/index.js';
import * as analytics from '../../analytics/index.js';
import { loadPool } from './papers.js';
import { detectAction, parsePlan, isRefinement, refinePlan, planPrompt, mergePlanFromAi } from './intent.js';
import { askJson } from './llm.js';

/** 十项能力：界面动作条、说明文案、测试断言共用这一份，不再各写一套。 */
export const CAPABILITIES = [
  { id: 'paper', tier: 1, label: '一句话出卷', hint: '说一句「高二数学 导数 20题 8选择4填空4解答 中等」，先给计划再成卷' },
  { id: 'swap', tier: 1, label: '换一题', hint: '卷子里哪题不合适，给 10 道同考点同难度的备选' },
  { id: 'parallel', tier: 1, label: '同款卷 / AB 卷', hint: '照一份旧卷出题目不重样的新卷，AB 卷还能整体提一档难度' },
  { id: 'material', tier: 1, label: '材料直接变题', hint: 'PDF / 图片 / 一段文字 → 题目草稿，进待校对' },
  { id: 'homework', tier: 2, label: '错题变作业', hint: '班级共性错题 → 基础版 / 提升版两套巩固卷' },
  { id: 'review', tier: 2, label: '讲评包', hint: '讲哪 3 个点、典型错因、讲评顺序、配变式题，能投屏' },
  { id: 'memory', tier: 2, label: '助理记事儿', hint: '记住年级 / 教材 / 班级，支持「再难一点」「换成填空题」' },
  { id: 'grading', tier: 3, label: '批改回流', hint: '批量录批改结果 → 汇总全班错因 → 直接喂给错题作业和讲评包' },
  { id: 'export', tier: 3, label: '能直接用', hint: 'Word、答题纸、答案解析分开、一键打印、发给学生' },
  { id: 'prep', tier: 3, label: '备课杂活', hint: '教案框架、课件页纲、随堂提问，一次出齐' },
];

export function capabilityOf(id) {
  return CAPABILITIES.find((x) => x.id === id) ?? null;
}

/** 一次把「知识点词表 / 题库池 / 学情」读齐，界面十个动作共用，避免每个按钮各读一遍全库。 */
export async function loadContext({ days = 30, withReport = true } = {}) {
  const [concepts, pool, report] = await Promise.all([
    concept.list().catch(() => []),
    loadPool().catch(() => []),
    withReport ? analytics.report({ days }).catch(() => null) : Promise.resolve(null),
  ]);
  return { concepts, pool, report };
}

/**
 * 说一句话 → 决定干什么（纯调度，不写库）。
 * 返回 { action, plan?, refine?, reason }；UI 拿到后再调对应的 create*。
 */
export async function route(text, { profile = {}, context = {}, hasPlan = false, useAi = true } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return { action: null, reason: '先说一句想干什么' };
  if (hasPlan && isRefinement(raw)) return { action: 'refine', reason: '接着改上一份计划' };
  const action = detectAction(raw);
  const concepts = context.concepts ?? [];
  const weak = context.report?.weakestConcepts ?? [];
  const rulePlan = parsePlan(raw, {
    profile,
    knownConcepts: concepts.map((c) => ({ id: c.id, name: c.name, subject: c.subject })),
    weakConcepts: weak.map((w) => ({ id: w.conceptId, name: w.name })),
  });
  let plan = rulePlan;
  let aiNote = '';
  if (action === 'paper' || (!action && /\d|[一二三四五六七八九十]/.test(raw))) {
    if (useAi) {
      const r = await askJson(planPrompt(raw, { conceptNames: concepts.map((c) => c.name) }), {}, { timeoutMs: 20000 });
      if (!r.demo) plan = mergePlanFromAi(rulePlan, r.value);
      else aiNote = r.error ?? '';
    }
    // 模型给回来的知识点名字，对回本地知识点 id（模型不许直接指定 id）
    const byName = new Map(concepts.map((c) => [String(c.name), String(c.id)]));
    const ids = plan.conceptNames.map((n) => byName.get(n)).filter(Boolean);
    plan.conceptIds = [...new Set([...plan.conceptIds, ...ids])];
    return { action: action ?? 'paper', plan, aiNote, reason: action ? '识别到明确动作' : '没说动作，按出卷处理' };
  }
  return { action: action ?? 'chat', plan, aiNote, reason: action ? '识别到明确动作' : '没匹配到动作，交给问助理' };
}

/** 追问改计划（给 UI 一行调用，不用关心 normalize） */
export function refine(text, plan) {
  return refinePlan(plan, text);
}

export function describe() {
  return { id: 'assistant-studio', label: 'AI 工作台', batch: 6, implemented: true, capabilities: CAPABILITIES.length };
}
