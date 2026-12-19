// AI 助理（本地规则版）：班级诊断、讲题；不需要模型也能用。
import * as analytics from '../analytics/index.js';
import * as data from '../data/index.js';
import * as concept from '../concept/index.js';

export const id = 'assistant';
export const label = 'AI 助理';
export const batch = 6;

export async function classInsight() {
  const r = await analytics.report({ days: 30 });
  const weak = r.weakestConcepts ?? [];
  const lines = [];
  lines.push(`最近 30 天：${r.overview.attempts} 次练习，${r.overview.answers} 个作答，正确率 ${r.overview.avgRate}%。`);
  if (r.overview.wrong) lines.push(`错题 ${r.overview.wrong} 个，待人工判 ${r.overview.manual} 个。`);
  if (weak.length) lines.push(`最薄弱：${weak.slice(0, 3).map((c) => `${c.name ?? c.conceptId} ${Math.round((c.rate ?? 0) * 100)}%`).join('、')}。`);
  else lines.push('还没有足够的知识点作答数据。');
  if (r.hardest?.length) lines.push(`错得最多的题：${r.hardest.slice(0, 3).map((q) => `${q.stem?.slice(0, 18) ?? q.questionId}（${q.wrong} 错）`).join('；')}。`);
  return { text: lines.join('\n'), report: r, weak };
}

export async function explain(questionId) {
  const q = await data.get('question', questionId);
  if (!q) throw new Error('找不到这道题');
  const nodes = await concept.list().catch(() => []);
  const names = (q.conceptIds ?? []).map((id) => nodes.find((n) => n.id === id)?.name ?? id);
  return {
    stem: q.stem,
    options: q.options ?? [],
    answer: q.parts?.[0]?.answer ?? q.answer ?? '',
    solution: q.parts?.[0]?.solution ?? q.solution ?? '',
    concepts: names,
  };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
