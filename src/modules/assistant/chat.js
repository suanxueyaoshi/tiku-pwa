// 对话式助理（智能助理 · 第 3 张卡）：先在你自己的题库里做关键词召回，
// 再把相关题编号一起喂给模型，回答里用 [题N] 标出处，界面把出处挂成可点开的题。
//
// 调研铁律对上了两条：
//   ①「长在工作流里」—— 不另开聊天页，就放在 AI 助理页，点出处直接看原题；
//   ②「答案会幻觉」—— 数值答案只能原样引用题库答案，要算新数就写「待人工核对」。
// 没连 AI 也能用：本地演示回答同样带出处（localReply），不会空白、不会报错。
// 检索先走现成的 searchSnapshot 关键词召回（纯函数、零依赖），向量检索后置。
import * as bank from '../bank/index.js';
import * as ai from '../ai/index.js';
import { humanError } from '../../ui/errors.js';

export const DEFAULT_REFS = 4;
const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) : t;
};

// 问句里的虚词不该参与召回（「怎么讲」「给我」会把一堆不相干的题捞上来）
const STOP = new Set([
  '怎么', '如何', '什么', '给我', '帮我', '一下', '哪些', '可以', '请帮', '老师',
  '道题', '这题', '该题', '还有', '以及', '关于', '讲讲', '么讲', '么出', '想问',
  '一下', '请给', '几道', '那些', '这个', '那个', '能不能', '需不', '需要',
]);

/**
 * 关键词切分（纯函数）：中文按 2 字窗口 + 3 字窗口，英文/数字按连续串；
 * 去掉问句虚词。归一化复用 bank.normalize（全半角、标点、LaTeX 写法都抹平）。
 */
export function tokenize(query = '') {
  const k = bank.normalize(query);
  if (!k) return [];
  const out = [];
  for (const seg of k.match(/[\u4e00-\u9fa5]{2,}/g) ?? []) {
    for (let i = 0; i + 1 < seg.length; i += 1) {
      const t = seg.slice(i, i + 2);
      if (!STOP.has(t)) out.push(t);
    }
    if (seg.length >= 3) out.push(seg.slice(0, 3));
  }
  for (const seg of k.match(/[a-z0-9+\-=]{2,}/g) ?? []) out.push(seg);
  return [...new Set(out)].slice(0, 24);
}

/**
 * 题库召回（纯函数）：题干/标签命中关键词打分，命中整句加权最高。
 * 只读不写；没有/版本旧的检索快照现场算一次（跟 bank.list 的兜底口径一致）。
 * 返回 refs：[{ n, id, stem, tags, type, answer, score }]，n 就是回答里的 [题N]。
 */
export function retrieveQuestions(pool = [], query = '', { limit = DEFAULT_REFS } = {}) {
  const tokens = tokenize(query);
  const whole = bank.normalize(query);
  const want = Math.max(1, Math.min(10, Number(limit) || DEFAULT_REFS));
  if (!Array.isArray(pool) || !tokens.length && whole.length < 2) return [];
  const scored = [];
  for (const q of pool) {
    if (!q?.id || q.deleted || (q.stage ?? 'active') === 'retired') continue;
    const s = q.search?.v === bank.SEARCH_V ? q.search : bank.searchSnapshot(q);
    let score = 0;
    if (whole.length >= 2 && s.stem.includes(whole)) score += 6;
    for (const t of tokens) {
      if (s.stem.includes(t)) score += 2;
      if (s.tags.includes(t)) score += 3;
    }
    if (score <= 0) continue;
    scored.push({ q, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.q.updatedAt ?? 0) - (a.q.updatedAt ?? 0));
  return scored.slice(0, want).map(({ q, score }, i) => ({
    n: i + 1,
    id: q.id,
    stem: clip(q.stem, 160),
    tags: (q.tags ?? []).map((t) => clip(t, 30)).filter(Boolean).slice(0, 4),
    type: String(q.type ?? ''),
    answer: clip(q.parts?.[0]?.answer ?? q.answer ?? '', 80),
    score,
  }));
}

const TYPE_LABEL = { solve: '解答题', fill: '填空题', choice: '选择题', multi: '多选题', judge: '判断题' };

/**
 * 组消息（纯函数）：把召回题编号摆进上下文，明确要求 [题N] 出处与防幻觉。
 * history 只带最近几轮、每轮裁短，避免模型上下文无限涨。
 */
export function buildChatPrompt({ query = '', refs = [], history = [] } = {}) {
  const lines = [
    '你是数学老师的备课助理，只帮老师备课：讲评思路、易错点、找题建议、变式方向。',
  ];
  if (refs.length) {
    lines.push('下面是老师自己的题库里与问题最相关的题（[题N] 是出处标记，回答里必须照着标）：');
    for (const r of refs) {
      lines.push(`[题${r.n}]（${TYPE_LABEL[r.type] ?? '题目'}）题干：${r.stem}`
        + (r.tags?.length ? `｜标签：${r.tags.join('、')}` : '')
        + (r.answer ? `｜题库答案：${r.answer}` : ''));
    }
  } else {
    lines.push('这次在你题库里没有检索到相关题：可以给通用的备课建议，但要先明说「你题库里暂时没有相关题」，不许假装引用。');
  }
  lines.push(
    '回答要求：',
    '① 凡是用到某道题，就在那句话里标 [题N]；没有依据的内容不编出处。',
    '② 数学最终数值答案只能原样引用上面的「题库答案」；要算新数值就写「待人工核对」，绝不自己编。',
    '③ 中文、条理清楚、不超过 250 字；不聊与备课无关的话题。',
    '',
    `老师的问题：${clip(query, 200)}`,
  );
  const msgs = (Array.isArray(history) ? history : []).slice(-4).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: clip(m.content, 300),
  }));
  msgs.push({ role: 'user', content: lines.join('\n') });
  return msgs;
}

/** 没连 AI 时的本地演示回答（纯函数）：照样带 [题N] 出处，点得开 */
export function localReply({ query = '', refs = [] } = {}) {
  const topic = clip(query, 40);
  if (!refs.length) {
    return `你题库里暂时没有找到和「${topic}」相关的题。\n（这是本地演示回答：没连 AI。可以先导入几道相关题，或点上面「按薄弱知识点找题」看看现有题。）`;
  }
  const list = refs.map((r) => `[题${r.n}] ${r.stem}`).join('\n');
  const follow = refs.length > 1
    ? `建议：先讲 [题1] 的思路，再让学生对比 [题2] 的条件变化；模型接通后会针对这几题给出具体讲评建议。`
    : `建议：先从 [题1] 的已知条件入手；模型接通后会给出针对这道题的具体讲评建议。`;
  return `按你问的「${topic}」，你题库里最相关的是这 ${refs.length} 道题：\n${list}\n${follow}\n（这是本地演示回答：没连 AI。）`;
}

/**
 * 取一轮回答：没连 AI 退演示；模型失败也退演示并把错误带出去（聊天不中断）。
 * 不吞错：error 字段让界面如实说明为什么变成演示。
 * modelId 是「本次模型」（会话级）：传了就一定用它，服务端不会静默换成别的；
 * 不传则先看设置页「助理对话」这个用途配的模型，再回落全局默认。
 */
export async function getChatReply({ query = '', refs = [], history = [], modelId = '' } = {}) {
  if (!ai.isReady()) return { text: localReply({ query, refs }), demo: true };
  try {
    const r = await ai.chatText(buildChatPrompt({ query, refs, history }), {
      timeoutMs: 120000,
      task: 'assistant',
      ...(modelId ? { modelId } : {}),
    });
    const text = String(r.content ?? '').trim();
    if (!text) throw Object.assign(new Error('模型这次没回内容'), { code: 'E_EMPTY' });
    return { text, model: r.model || '', purpose: r.purpose || '', demo: false };
  } catch (err) {
    return { text: localReply({ query, refs }), demo: true, error: humanError(err, 'AI 这一步没成功') };
  }
}

/**
 * 从回答里摘出处（纯函数）：只认 [题N] 且 N 必须落在本次 refs 里，
 * 越界的编号直接丢掉——模型瞎编的第 9 题不能变成可点的引用。
 */
export function citationsOf(text = '', refs = []) {
  const out = [];
  const seen = new Set();
  for (const m of String(text ?? '').matchAll(/\[题(\d+)\]/g)) {
    const n = Number(m[1]);
    if (seen.has(n)) continue;
    const r = (Array.isArray(refs) ? refs : []).find((x) => (x.n ?? x.index) === n);
    if (r) { seen.add(n); out.push(r); }
  }
  return out;
}
