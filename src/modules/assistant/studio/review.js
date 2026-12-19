// AI 工作台 · ⑥ 讲评包：一键给出「讲哪几点、典型错因、讲评顺序、配变式题」，能投屏能打印
// 数据来自真实作答（或 ⑧ 批改回流），措辞本地模板打底，接了 AI 才让模型润色。
import * as analytics from '../../analytics/index.js';
import * as concept from '../../concept/index.js';
import { plainify } from '../../compose/latex-plain.js';
import { esc } from '../../../ui/util.js';
import { usable } from './papers.js';
import { collectWrong, wrongConcepts } from './homework.js';
import { askText } from './llm.js';

const plain = (s, n = 120) => String(plainify(String(s ?? '')) ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** 典型错因规则库：不装作读懂了学生的脑子，只给老师一个可改的起点。 */
export const REASON_RULES = [
  { when: /函数|导数|单调|极值|最值/, text: '定义域 / 取值范围先没圈，或者求导后没回代检验；建议先让学生复述「先定范围再算」。' },
  { when: /几何|三角|向量|立体/, text: '图形条件没转成代数关系，辅助线/建系那一步跳了；建议板书画图对照。' },
  { when: /概率|统计|排列|组合/, text: '「有放回 / 无放回」「有序 / 无序」混淆，样本空间没列全；建议先列树状图。' },
  { when: /数列|不等式|方程/, text: '通项/边界条件漏了，最后一步没验根；建议把 n=1 或端点单独代一遍。' },
  { when: /文言|阅读|作文|古诗|语文/, text: '题干设问没拆清，答题要点漏答一层；建议按「手法—内容—情感」三步给分点。' },
  { when: /时态|从句|词汇|完形|听力|英语/, text: '上下文时态 / 固定搭配没对齐；建议把空格前后各读一句再选。' },
];

export function reasonsFor(name = '', type = '') {
  const key = `${name} ${type}`;
  const hits = REASON_RULES.filter((r) => r.when.test(key)).map((r) => r.text);
  const base = [
    '先核对题目要求的是不是看清了（问「正确的是」还是「不正确的是」）。',
    '把关键一步写完整，跳步是这道题丢分最集中的地方。',
  ];
  return [...hits, ...base].slice(0, 3);
}

/** 从题库挑 2 道同知识点、不是原题的变式题（纯函数）。 */
export function variantsFor(conceptId, wrongIds, pool = [], { limit = 2 } = {}) {
  const used = new Set((wrongIds ?? []).map(String));
  const target = String(conceptId ?? '');
  return (Array.isArray(pool) ? pool : [])
    .filter((q) => usable(q) && !used.has(String(q.id)) && (q.conceptIds ?? []).some((c) => String(c) === target))
    .sort((a, b) => String(a.difficulty ?? '').localeCompare(String(b.difficulty ?? '')))
    .slice(0, limit)
    .map((q) => ({ id: q.id, stem: plain(q.stem), type: q.type ?? '', difficulty: q.difficulty ?? '' }));
}

/** ⑥ 生成讲评包（纯计算部分）：3 个最该讲的点 + 顺序 + 错因 + 变式题。 */
export function buildReviewPack({ report = {}, pool = [], concepts = [], limit = 3 } = {}) {
  const wrong = collectWrong(report, { threshold: 75, limit: 12 });
  const questionMap = {};
  for (const q of pool) if (q?.id) questionMap[String(q.id)] = q;
  const topicRows = wrongConcepts(wrong, questionMap, concepts, { limit });
  const topics = topicRows.map((t, i) => {
    const wrongIds = wrong.filter((w) => (questionMap[w.questionId]?.conceptIds ?? []).some((c) => String(c) === t.conceptId))
      .map((w) => w.questionId);
    const sample = questionMap[wrongIds[0]] ?? {};
    return {
      order: i + 1,
      conceptId: t.conceptId,
      name: t.name,
      wrong: t.wrong,
      rightRate: Math.round(t.rightRate ?? 0),
      examples: wrong.filter((w) => wrongIds.includes(w.questionId)).slice(0, 2)
        .map((w) => ({ id: w.questionId, stem: plain(w.stem, 90), wrong: w.wrong, rightRate: w.rightRate })),
      reasons: reasonsFor(t.name, sample.type),
      variants: variantsFor(t.conceptId, wrongIds, pool),
      minutes: t.wrong >= 5 ? 12 : 8,
    };
  });
  const overview = report?.overview ?? {};
  const notes = [];
  if (!topics.length) notes.push('还没有足够的错题数据：先做一次练习或把批改结果录进来，讲评包会自动排好顺序。');
  else notes.push('顺序按「错的人次」排，先讲全班最痛的点；变式题来自你自己的题库，答案以题库为准。');
  return {
    title: '课堂讲评包',
    at: Date.now(),
    overview: {
      attempts: overview.attempts ?? 0, wrong: overview.wrong ?? 0,
      avgRate: overview.avgRate ?? 0, students: overview.students ?? 0,
    },
    topics, wrongCount: wrong.length, notes,
    totalMinutes: topics.reduce((n, t) => n + t.minutes, 0),
  };
}

/** ⑥ 异步：拿学情 → 出包（可选 AI 润色错因，失败保留本地措辞）。 */
export async function createReviewPack({ report = null, pool = [], days = 30 } = {}) {
  const r = report ?? await analytics.report({ days });
  const nodes = await concept.list().catch(() => []);
  const pack = buildReviewPack({ report: r, pool, concepts: nodes });
  if (!pack.topics.length) return { ...pack, demo: true, demoNote: '本地规则版' };
  const messages = [
    { role: 'system', content: '你是备课组长，只输出中文纯文本，不要 Markdown 标题，不要编造数据。' },
    { role: 'user', content: `这节课要讲 ${pack.topics.map((t) => t.name).join('、')}。全班错得多的题：${pack.topics.flatMap((t) => t.examples.map((e) => e.stem)).slice(0, 4).join('；')}。
请用不超过 120 字，给老师一句「这节课先讲什么、最容易卡在哪」的提示。不要提到具体正确率数字。` },
  ];
  const localTip = `先讲 ${pack.topics[0]?.name ?? '最薄弱的点'}，用错得最多的那道题做示范，再放手让学生做变式题。`;
  const r2 = await askText(messages, localTip, { timeoutMs: 30000, task: 'reason' });
  return { ...pack, tip: r2.text, demo: r2.demo, demoNote: r2.error ?? '' };
}

/** 可投屏 / 可打印的一页 HTML（自带样式，不依赖外部资源，公式转纯文本不露源码）。 */
export function reviewPackHtml(pack) {
  const head = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(pack.title ?? '讲评包')}</title>
<style>body{font:16px/1.8 -apple-system,"Microsoft YaHei",sans-serif;max-width:820px;margin:24px auto;padding:0 18px;color:#101828}
h1{font-size:26px;margin:0 0 6px}h2{font-size:19px;margin:22px 0 8px;padding-bottom:5px;border-bottom:2px solid #3538cd}
.meta{color:#667085;font-size:13px;margin-bottom:18px}.topic{margin:14px 0;padding:12px 14px;border:1px solid #e4e7ec;border-radius:10px;break-inside:avoid}
.idx{display:inline-block;background:#3538cd;color:#fff;border-radius:99px;padding:1px 9px;margin-right:8px;font-size:14px}
li{margin:4px 0}.q{color:#475467;font-size:14px}.note{background:#f8fafc;padding:10px 12px;border-radius:8px;font-size:14px}
@media print{body{margin:0}.topic{box-shadow:none}}</style></head><body>`;
  const body = `<h1>${esc(pack.title ?? '课堂讲评包')}</h1>
<div class="meta">建议 ${esc(pack.totalMinutes ?? 0)} 分钟 ｜ 本班 ${esc(pack.overview?.students ?? 0)} 人 / ${esc(pack.overview?.attempts ?? 0)} 次练习 ｜ 共 ${esc(pack.wrongCount ?? 0)} 道共性错题</div>
${pack.tip ? `<div class="note"><b>一句话建议：</b>${esc(pack.tip)}</div>` : ''}
<h2>这节课讲什么</h2>
${(pack.topics ?? []).map((t) => `<div class="topic">
  <div><span class="idx">${t.order}</span><b>${esc(t.name)}</b> <span class="q">（错 ${esc(t.wrong)} 人次 · 约 ${esc(t.minutes)} 分钟）</span></div>
  <div class="q"><b>典型错题：</b>${t.examples.length ? t.examples.map((e) => esc(e.stem)).join('；') : '见学情看板'}</div>
  <div><b>典型错因</b><ul>${t.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>
  <div><b>配套变式题</b><ol>${t.variants.length ? t.variants.map((v) => `<li>${esc(v.stem)}</li>`).join('') : '<li class="q">题库里这个知识点还没有别的题，可从「材料变题」补两道。</li>'}</ol></div>
</div>`).join('') || '<p>暂无错题数据。</p>'}
<h2>讲评顺序</h2><ol>${(pack.topics ?? []).map((t) => `<li>${esc(t.name)}：先复述错因 → 板书示范 1 题 → 学生做变式 → 当堂核对</li>`).join('')}</ol>
<div class="note">${(pack.notes ?? []).map(esc).join(' ')}</div></body></html>`;
  return head + body;
}

/** 可复制进教案 / 发给同事的纯文本 */
export function reviewPackText(pack) {
  const lines = [`${pack.title ?? '课堂讲评包'}（建议 ${pack.totalMinutes ?? 0} 分钟）`];
  if (pack.tip) lines.push(`一句话建议：${pack.tip}`);
  for (const t of pack.topics ?? []) {
    lines.push('', `${t.order}. ${t.name}（错 ${t.wrong} 人次，约 ${t.minutes} 分钟）`);
    for (const r of t.reasons) lines.push(`   - 错因：${r}`);
    for (const v of t.variants) lines.push(`   - 变式：${v.stem}`);
  }
  lines.push('', ...(pack.notes ?? []));
  return lines.join('\n');
}
