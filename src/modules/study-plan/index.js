// 今日计划：把「到期复习 + 未交作业 + 最弱知识点」排成今天能做完的清单。
// 设计：排序是纯函数（好测、可解释），取数在下面的薄壳。
// 规矩：每条都要写「为什么推荐」，老师能置顶/替换，学生能换一题；不做黑箱。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as concept from '../concept/index.js';
import * as bank from '../bank/index.js';
import * as review from '../drill/review.js';
import * as assignment from '../assignment/index.js';
import { buildGraph } from '../concept/graph.js';
import { masteryFromAttempts, masteryRate, masteryPct } from '../concept/mastery.js';

export const id = 'study-plan';
export const label = '今日计划';
export const batch = 8;

export const DEFAULTS = {
  timeBudgetMin: 20,       // 今天大概练多久
  minutesPerQuestion: 3,   // 一道题按几分钟估
  maxReview: 6,            // 到期复习最多几题
  maxWeakConcepts: 2,      // 最弱知识点最多补几个
  weakThreshold: 0.6,      // 低于这个掌握度才算「弱」
  minSamples: 5,           // 少于这么多题不硬推
};

const MIN_BUDGET = 5;
const MAX_BUDGET = 120;

const fmtDue = (ts) => {
  if (!ts) return '';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};

/**
 * 排今天的计划（纯函数）。
 * @param {object} input
 * @param {Array<{questionId:string,nextReviewAt?:number}>} input.due 到期待复习
 * @param {Array<{id:string,title:string,dueAt?:number,items?:Array}>} input.assignments 未交作业
 * @param {Map<string,object>} input.mastery 知识点掌握度（masteryFromAttempts 的结果）
 * @param {Map<string,string>} input.names 知识点 id → 名称
 * @param {number} input.now
 * @param {number} input.timeBudgetMin
 * @returns {{ok:boolean,totalMinutes:number,budgetMin:number,items:Array,hint:string}}
 */
export function buildPlan({
  due = [],
  assignments = [],
  mastery = new Map(),
  names = new Map(),
  now = Date.now(),
  timeBudgetMin = DEFAULTS.timeBudgetMin,
  minutesPerQuestion = DEFAULTS.minutesPerQuestion,
  maxReview = DEFAULTS.maxReview,
  maxWeakConcepts = DEFAULTS.maxWeakConcepts,
  weakThreshold = DEFAULTS.weakThreshold,
  minSamples = DEFAULTS.minSamples,
} = {}) {
  const budget = Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, Number(timeBudgetMin) || DEFAULTS.timeBudgetMin));
  const perQ = Math.max(1, Number(minutesPerQuestion) || DEFAULTS.minutesPerQuestion);

  const items = [];

  // 1. 作业优先：老师布置的、还没交的。作业不按预算裁掉，做不完也该先看到。
  const pending = (Array.isArray(assignments) ? assignments : [])
    .filter((a) => a && !a.closed)
    .sort((a, b) => {
      const da = Number(a.dueAt ?? 0) || Number.MAX_SAFE_INTEGER;
      const db = Number(b.dueAt ?? 0) || Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  pending.slice(0, 3).forEach((a, i) => {
    const n = Array.isArray(a.items) ? a.items.length : Number(a.count) || 0;
    const minutes = Math.max(5, Math.min(40, (n || 5) * perQ));
    items.push({
      kind: 'assignment',
      priority: 100 - i,
      assignmentId: a.id,
      title: `作业：${a.title || '老师布置的作业'}`,
      reason: a.dueAt ? `截止 ${fmtDue(a.dueAt)}，先做完` : '老师布置了作业，先做完',
      minutes,
      questionIds: [],
      count: n,
    });
  });

  // 2. 到期复习：FSRS 说到点了，先看一遍最省力。
  const dueList = (Array.isArray(due) ? due : []).filter((x) => x && x.questionId);
  if (dueList.length) {
    const n = Math.max(1, Math.min(dueList.length, maxReview, Math.max(1, Math.floor(budget / perQ))));
    items.push({
      kind: 'review',
      priority: 80,
      title: `到期复习 ${n} 题`,
      reason: `这 ${n} 道题到了该再看一遍的时候（按遗忘曲线排的）${n < dueList.length ? `，先挑 ${n} 题` : ''}，先复习再刷新题`,
      minutes: n * perQ,
      questionIds: dueList.slice(0, n).map((x) => x.questionId),
      count: n,
    });
  }

  // 3. 最弱知识点：样本够、掌握度低，才补。样本不足的不硬推。
  const weak = [...(mastery instanceof Map ? mastery.entries() : [])]
    .filter(([, r]) => r && (Number(r.samples) || 0) >= Math.max(1, Number(minSamples) || DEFAULTS.minSamples))
    .filter(([, r]) => {
      const rate = masteryRate(r);
      return typeof rate === 'number' && rate < Number(weakThreshold || DEFAULTS.weakThreshold);
    })
    .sort((a, b) => masteryRate(a[1]) - masteryRate(b[1]))
    .slice(0, Math.max(1, Number(maxWeakConcepts) || DEFAULTS.maxWeakConcepts));

  for (const [cid, r] of weak) {
    const rate = masteryRate(r);
    const n = Math.max(2, Math.min(5, Math.max(1, Math.floor((budget - items.reduce((s, x) => s + x.minutes, 0)) / perQ))));
    items.push({
      kind: 'weak',
      priority: 60,
      conceptId: cid,
      title: `补弱：${names.get?.(cid) || cid}`,
      reason: `这个知识点最近答对 ${masteryPct(rate)}%（${r.samples} 题），是当前最薄弱的之一`,
      minutes: n * perQ,
      questionIds: [],
      count: n,
    });
  }

  // 按优先级排；最后按时间预算裁。作业永远保留，其余能裁就裁。
  items.sort((a, b) => b.priority - a.priority);
  const out = [];
  let used = 0;
  for (const it of items) {
    if (it.kind === 'assignment') {
      out.push(it);
      used += it.minutes;
      continue;
    }
    const remain = budget - used;
    const can = Math.floor(remain / perQ);
    if (can < 1) continue;
    if (it.count > can) {
      const n = can;
      out.push({
        ...it,
        count: n,
        minutes: n * perQ,
        questionIds: (it.questionIds ?? []).slice(0, n),
        reason: `${it.reason}（按今天的 ${budget} 分钟只排了 ${n} 题）`,
      });
      used += n * perQ;
    } else {
      out.push(it);
      used += it.minutes;
    }
  }

  const hasAnySample = [...(mastery instanceof Map ? mastery.values() : [])]
    .some((r) => (Number(r?.samples) || 0) > 0);

  let hint = '今天的量按 ' + budget + ' 分钟排的，做不完可以明天接着来。';
  if (!out.length) {
    hint = hasAnySample
      ? '今天没有到期复习，也没有够样本的薄弱点。想练就从「刷题」自己挑。'
      : '还没有作答记录。先做 10 道摸底题，系统才知道从哪开始。';
  } else if (!hasAnySample) {
    hint = '先按老师布置的做；做得越多，计划越贴你。';
  }

  return { ok: true, totalMinutes: used, budgetMin: budget, items: out, hint };
}

/**
 * 取数薄壳：给某个学生排今天的计划，并把薄弱知识点的题抽出来。
 * @param {{timeBudgetMin?:number}} opts
 */
export async function planForStudent({ timeBudgetMin = DEFAULTS.timeBudgetMin } = {}) {
  const s = await auth.session();
  if (!s || s.role !== 'student') return { ok: false, reason: 'not_student', items: [], hint: '' };

  const { rows } = await data.list('attempt', { limit: 500 }).catch(() => ({ rows: [] }));
  const mine = (rows ?? []).filter((a) => a.ownerId === s.user.id || a.studentId === s.user.id || a.studentName === s.user.name);

  let graph = { nodes: [], byId: new Map() };
  let mastery = new Map();
  try {
    const g = await concept.graph();
    graph = buildGraph(g.nodes ?? [], g.edges ?? []);
    // 学生自己的掌握度：没过期的旧记录也算，但权重按时间衰减
    mastery = masteryFromAttempts(mine, graph, { now: Date.now() });
  } catch { /* 没有知识点也能排作业和复习 */ }

  const names = new Map((graph.nodes ?? []).map((n) => [n.id, n.name]));
  const due = await review.dueQuestions(12).catch(() => []);
  const allAssignments = await assignment.listForStudent().catch(() => []);
  const submitted = new Set(
    mine.filter((a) => a.assignmentId && a.finishedAt).map((a) => a.assignmentId),
  );
  const pendingAssignments = (allAssignments ?? []).filter((a) => !submitted.has(a.id));

  const plan = buildPlan({
    due, assignments: pendingAssignments, mastery, names, now: Date.now(), timeBudgetMin,
  });

  // 薄弱知识点抽题：只抽这个知识点的，抽不到就如实说
  for (const item of plan.items) {
    if (item.kind !== 'weak' || !item.conceptId) continue;
    try {
      const picked = await bank.pickByConcepts({ conceptIds: [item.conceptId], count: item.count || 5 });
      item.questionIds = (picked?.questions ?? []).map((q) => q.id);
      if (!item.questionIds.length) item.reason += '（题库里这个知识点的题还不够，先做别的）';
      else item.count = item.questionIds.length;
    } catch { item.questionIds = []; }
  }

  plan.attempts = mine.length;
  return plan;
}

export function describe() {
  return { id, label, batch: 8, implemented: true };
}
