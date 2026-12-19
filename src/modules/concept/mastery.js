// 学生掌握度：从作答记录（attempt）算出每个知识点的答对率。
// 纯函数；knowledge 页面只负责取数和着色。
import { ancestors } from './graph.js';

const DAY = 24 * 60 * 60 * 1000;

/**
 * 难度权重：难题做对更有说服力，易题做错更该警惕；待判不计。
 * 只影响「加权掌握度」，不改原始对错计数，旧页面和旧测试照旧。
 */
function difficultyWeight(difficulty, correct) {
  const d = String(difficulty || 'medium').toLowerCase();
  if (correct === true) return d === 'hard' ? 1.15 : d === 'easy' ? 0.9 : 1;
  if (correct === false) return d === 'easy' ? 1.15 : d === 'hard' ? 0.9 : 1;
  return 0;
}

/**
 * @param {Array} attempts 作答记录；answers[].conceptIds 优先，旧记录回退 questionMap
 * @param {object} graph buildGraph 的结果
 * @param {{questionMap?: object, now?: number, halfLifeDays?: number, minSamples?: number}} opts
 *   · halfLifeDays：记忆半衰期，30 天前的作答权重减半；没有时间戳的老数据按 1 算
 *   · minSamples：少于这么多道题就标 lowSample，界面显示「样本不足」，不硬推
 * @returns {Map<string,{answered,right,wrong,manual,rate,weightedRate,samples,lowSample,lastAt}>}
 */
export function masteryFromAttempts(attempts = [], graph, { questionMap = {}, now = Date.now(), halfLifeDays = 30, minSamples = 5 } = {}) {
  const out = new Map();
  for (const n of graph?.nodes ?? []) out.set(n.id, {
    answered: 0, right: 0, wrong: 0, manual: 0, rate: null,
    weightedRight: 0, weightedTotal: 0, weight: 0, samples: 0, lowSample: false, lastAt: 0,
    students: new Set(),
  });

  for (const a of attempts ?? []) {
    const who = a.ownerId ?? a.studentName ?? '';
    for (const ans of a.answers ?? []) {
      const cids = Array.isArray(ans.conceptIds) && ans.conceptIds.length
        ? ans.conceptIds
        : (questionMap[ans.questionId]?.conceptIds ?? []);
      if (!cids.length) continue;

      // 一个作答可能同时命中"子知识点"和它的祖先：用集合去重，避免一道题算两遍
      const affected = new Set();
      for (const cid of cids) {
        if (!graph?.byId?.has(cid)) continue;
        affected.add(cid);
        for (const anc of ancestors(graph, cid)) affected.add(anc);
      }
      if (!affected.size) continue;

      // 时间衰减：越久以前的作答越不作数；老数据没有时间戳就按 1 算，不误伤
      const ts = Number(ans.at ?? a.finishedAt ?? a.createdAt ?? a.updatedAt ?? 0) || 0;
      const ageDays = ts ? Math.max(0, (now - ts) / DAY) : 0;
      const halfLife = Math.max(1, Number(halfLifeDays) || 30);
      const recency = ts ? Math.pow(0.5, ageDays / halfLife) : 1;
      const qDiff = questionMap[ans.questionId]?.difficulty ?? ans.difficulty ?? '';
      const weight = recency * (difficultyWeight(qDiff, ans.correct) || 1);

      const key = `${a.id ?? ''}:${ans.questionId ?? ''}`;
      for (const id of affected) {
        const rec = out.get(id);
        if (!rec || rec.seen?.has(key)) continue;
        if (!rec.seen) rec.seen = new Set();
        rec.seen.add(key);
        rec.answered++;
        if (who) rec.students.add(who);
        if (ans.correct === true) {
          rec.right++;
          rec.weightedRight += weight;
          rec.weightedTotal += weight;
        } else if (ans.correct === false) {
          rec.wrong++;
          rec.weightedTotal += weight;
        } else {
          rec.manual++;
        }
        if (ts > rec.lastAt) rec.lastAt = ts;
      }
    }
  }

  for (const rec of out.values()) {
    const judged = rec.answered - rec.manual;
    rec.rate = judged > 0 ? Math.round((rec.right / judged) * 1000) / 1000 : null;
    rec.samples = rec.right + rec.wrong;
    rec.weightedRate = rec.weightedTotal > 0
      ? Math.round((rec.weightedRight / rec.weightedTotal) * 1000) / 1000
      : null;
    rec.lowSample = rec.samples > 0 && rec.samples < Math.max(1, Number(minSamples) || 5);
    rec.studentCount = rec.students.size;
    delete rec.seen;
    delete rec.students;
    delete rec.weightedRight;
    delete rec.weightedTotal;
    delete rec.weight;
  }
  return out;
}

/** 只留这个班成员的作答（ownerId 优先，老数据回退 studentName） */
export function attemptsOfMembers(attempts = [], members = []) {
  const ids = new Set((members ?? []).map((m) => m.studentId).filter(Boolean));
  const names = new Set((members ?? []).map((m) => m.name).filter(Boolean));
  return (attempts ?? []).filter((a) => ids.has(a.ownerId) || names.has(a.studentName));
}

/** 0~1 → 百分比整数（null 返回 null） */
export function masteryPct(rate) {
  return typeof rate === 'number' ? Math.round(rate * 100) : null;
}

/** 绿 / 黄 / 红 / 灰 */
export function masteryColor(rate) {
  if (typeof rate !== 'number') return '#98a2b3';
  if (rate >= 0.8) return '#16a34a';
  if (rate >= 0.5) return '#d97706';
  return '#dc2626';
}

/** 优先用加权掌握度（时间衰减+难度）；没有就退回原始答对率 */
export function masteryRate(rec) {
  if (!rec) return null;
  if (typeof rec.weightedRate === 'number') return rec.weightedRate;
  return typeof rec.rate === 'number' ? rec.rate : null;
}

export function masteryText(rec) {
  const rate = masteryRate(rec);
  if (rate == null) return '还没练过';
  const pct = masteryPct(rate);
  const low = rec.lowSample === true ? ' · 样本不足' : '';
  return `${pct}%（答 ${rec.answered} 题${rec.manual ? `，待判 ${rec.manual}` : ''}${low}）`;
}

/** 给 recommend() 用的 { conceptId: 0~1 } */
export function masteryMapToRates(mastery) {
  const out = {};
  for (const [id, rec] of mastery ?? []) {
    const rate = masteryRate(rec);
    if (rate != null) out[id] = rate;
  }
  return out;
}
