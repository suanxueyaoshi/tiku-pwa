// AI 工作台 · ⑩ 备课杂活：教案框架、课件页纲、随堂提问
// 本地模板打底（没连 AI 也完整可用），随堂提问优先从自己的题库挑，模型只负责把话写顺。
import { plainify } from '../../compose/latex-plain.js';
import { usable } from './papers.js';
import { askText } from './llm.js';
import { subjectName } from '../../subject/index.js';
import { esc } from '../../../ui/util.js';

const clip = (s, n = 80) => String(plainify(String(s ?? '')) ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** 教案框架（纯函数）：一节 45 分钟的课，按「目标—重点—流程—作业」给可改的骨架。 */
export function lessonPlan({ topic = '', grade = '', subject = 'math', minutes = 45, wrongConcepts = [] } = {}) {
  const t = String(topic || wrongConcepts[0] || '本单元复习').trim();
  const focus = wrongConcepts.length ? wrongConcepts.slice(0, 2).join('、') : t;
  const seg = (n) => Math.max(3, Math.round(minutes * n));
  return {
    title: `${grade ? grade + ' ' : ''}${subjectName(subject)}《${t}》教案`,
    objectives: [
      `能说清「${t}」的关键条件与常见设问`,
      `独立完成 2~3 道基础题，并讲出每一步的依据`,
      `能识别本节最典型的 1~2 个易错点（${focus}）`,
    ],
    keyPoints: [t, ...wrongConcepts.slice(0, 2)].filter(Boolean).slice(0, 3),
    hardPoints: [`从条件到解题方法的转化（${focus}）`, '书写规范：关键步骤不跳步'],
    steps: [
      { name: '热身', minutes: seg(0.12), text: '用 2 道旧题唤醒前置知识，让学生先说思路再对答案。' },
      { name: '新知 / 重点突破', minutes: seg(0.3), text: `围绕「${focus}」讲 1 道典型题，边讲边把条件圈出来。` },
      { name: '当堂练', minutes: seg(0.3), text: '做随堂提问里挑出的题，先独立后同桌互讲。' },
      { name: '讲评与小结', minutes: seg(0.18), text: `回收典型错因（见讲评包），把「${t}」的解题步骤板书成一句话。` },
      { name: '作业', minutes: seg(0.1), text: '布置「错题变作业」生成的基础版；学有余力做提升版。' },
    ],
    homework: '错题巩固（基础版必做 / 提升版选做）',
    board: [t, '关键条件 → 方法 → 检验', '易错点：' + focus],
  };
}

/** 课件页纲（纯函数）：一页一件事，页数按课时长度收敛。 */
export function slideOutline({ topic = '', minutes = 45, wrongConcepts = [] } = {}) {
  const t = String(topic || '本单元复习').trim();
  const base = [
    { n: 1, title: `课题：${t}`, bullets: ['这节课要解决什么', '先看下上次的错题'] },
    { n: 2, title: '先热身', bullets: ['2 道旧题，先想 1 分钟', '请一位同学说思路'] },
    { n: 3, title: '关键一步', bullets: ['把题目条件圈出来', '从条件到方法的转化'] },
    { n: 4, title: '典型例题（板书）', bullets: ['完整写一遍步骤', '标出最容易卡住的一步'] },
    { n: 5, title: '易错点对照', bullets: wrongConcepts.length ? wrongConcepts.slice(0, 2) : ['看清设问', '别跳步', '算完要检验'] },
    { n: 6, title: '当堂练', bullets: ['独立做 2 题', '同桌互讲'] },
    { n: 7, title: '小结与作业', bullets: ['一句话回顾方法', '基础版必做 / 提升版选做'] },
  ];
  return minutes <= 30 ? base.filter((x) => x.n !== 2 && x.n !== 6).map((x, i) => ({ ...x, n: i + 1 })) : base;
}

/** 随堂提问：从自己题库挑 3 道 + 3 个不带答案的口头问题（纯函数）。 */
export function warmupQuestions({ topic = '', pool = [], conceptIds = [] } = {}) {
  const key = String(topic ?? '').trim();
  const want = new Set((conceptIds ?? []).map(String));
  const rows = (Array.isArray(pool) ? pool : []).filter(usable);
  const scoreOf = (q) => {
    let s = 0;
    if (key && String(q.stem ?? '').includes(key)) s += 6;
    for (const c of q.conceptIds ?? []) if (want.has(String(c))) s += 4;
    if ((q.difficulty ?? '') === 'easy') s += 2;
    return s;
  };
  const picked = rows.slice().sort((a, b) => scoreOf(b) - scoreOf(a)).filter((q) => scoreOf(q) > 0).slice(0, 3)
    .map((q) => ({ id: q.id, stem: clip(q.stem, 110), type: q.type ?? '' }));
  const t = key || '这个概念';
  const oral = [
    `做「${t}」这道题，第一步你会先看什么？为什么？`,
    `如果把题目里的一个条件换掉，解法还成立吗？`,
    `这道题最容易错在哪一步？谁能给同桌提个醒？`,
  ];
  return { picked, oral, fromBank: picked.length };
}

/** ⑩ 异步：三样一起出，接了 AI 就让模型补一句「教学重点提示」，失败用本地模板。 */
export async function createPrepPack(opts = {}) {
  const plan = lessonPlan(opts);
  const slides = slideOutline(opts);
  const warmup = warmupQuestions(opts);
  const localTip = `这节课先讲清「${plan.keyPoints[0]}」的条件怎么读，再用一道典型题把步骤写完整。`;
  const messages = [
    { role: 'system', content: '你是备课组长，只输出中文纯文本，不超过 100 字，不要 Markdown 标题，不要编造数据。' },
    { role: 'user', content: `给「${plan.title}」写一句教学重点提示：这节课老师最容易讲漏、学生最容易卡住的是什么？` },
  ];
  const r = await askText(messages, localTip, { timeoutMs: 30000, task: 'content' });
  return {
    title: plan.title, plan, slides, warmup, tip: r.text,
    demo: r.demo, demoNote: r.error ?? '',
  };
}

export function prepPackText(pack) {
  const lines = [pack.title, '', `教学重点提示：${pack.tip}`, '', '一、教学目标'];
  for (const x of pack.plan.objectives) lines.push('  · ' + x);
  lines.push('', '二、重点与难点', '  重点：' + pack.plan.keyPoints.join('、'), '  难点：' + pack.plan.hardPoints.join('；'));
  lines.push('', '三、教学流程');
  for (const s of pack.plan.steps) lines.push(`  ${s.name}（${s.minutes} 分钟）：${s.text}`);
  lines.push('', '四、课件页纲');
  for (const s of pack.slides) lines.push(`  第 ${s.n} 页 ${s.title}：${s.bullets.join('；')}`);
  lines.push('', '五、随堂提问');
  for (const q of pack.warmup.picked) lines.push(`  [题库题] ${q.stem}`);
  for (const q of pack.warmup.oral) lines.push(`  [口头] ${q}`);
  lines.push('', '六、作业：' + pack.plan.homework, '板书：' + pack.plan.board.join(' / '));
  return lines.join('\n');
}

export function prepPackHtml(pack) {
  const head = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(pack.title)}</title>
<style>body{font:15px/1.8 -apple-system,"Microsoft YaHei",sans-serif;max-width:820px;margin:24px auto;padding:0 18px;color:#101828}
h1{font-size:24px}h2{font-size:18px;border-bottom:2px solid #3538cd;padding-bottom:5px;margin-top:22px}
.tip{background:#f8fafc;padding:10px 12px;border-radius:8px}table{width:100%;border-collapse:collapse;margin:8px 0}
td,th{border:1px solid #e4e7ec;padding:6px 9px;text-align:left}@media print{body{margin:0}}</style></head><body>`;
  const body = `<h1>${esc(pack.title)}</h1><div class="tip"><b>教学重点提示：</b>${esc(pack.tip)}</div>
<h2>教学目标 / 重难点</h2><ul>${pack.plan.objectives.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
<p><b>重点：</b>${esc(pack.plan.keyPoints.join('、'))}<br><b>难点：</b>${esc(pack.plan.hardPoints.join('；'))}</p>
<h2>教学流程</h2><table><tr><th>环节</th><th>时间</th><th>做什么</th></tr>
${pack.plan.steps.map((s) => `<tr><td>${esc(s.name)}</td><td>${s.minutes} 分钟</td><td>${esc(s.text)}</td></tr>`).join('')}</table>
<h2>课件页纲</h2><ol>${pack.slides.map((s) => `<li><b>${esc(s.title)}</b>：${esc(s.bullets.join('；'))}</li>`).join('')}</ol>
<h2>随堂提问</h2><ul>${pack.warmup.picked.map((q) => `<li>[题库题] ${esc(q.stem)}</li>`).join('')}${pack.warmup.oral.map((q) => `<li>[口头] ${esc(q)}</li>`).join('')}</ul>
<h2>板书与作业</h2><p>${esc(pack.plan.board.join(' / '))}<br><b>作业：</b>${esc(pack.plan.homework)}</p></body></html>`;
  return head + body;
}
