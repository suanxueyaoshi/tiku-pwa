// 讲评建议卡（智能助理 · 第 1 张卡）：讲评页一键生成
//   3 个易错点 + 2 个课堂提问 + 1 道同考点变式。
// 铁律（对应调研四条铁律第 3 条）：
//   - 模型只产「思路/提问/变式题干」，绝不采信它给的答案；
//   - 变式题答案留空，入库走 stage:'pending' 待校对，不直接变成可组卷的题；
//   - 没接 AI 也能用：退回本地规则版（demo 卡），不报错、不空白。
import * as ai from '../ai/index.js';
import { humanError } from '../../ui/errors.js';

export const MAX_PITFALLS = 3;
export const MAX_QUESTIONS = 2;

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) : t;
};

/**
 * 从讲评页当前这一题抽取建议卡需要的上下文（纯函数）。
 * 两种题都能吃：题库卷（有 stem/parts/conceptIds）和按图切的纯图卷（只有图）。
 */
export function buildAdviceContext({ question, item = null, concepts = [] } = {}) {
  const q = question ?? {};
  const stem = clip(q.stem, 900);
  const options = Array.isArray(q.options) ? q.options.map((o) => clip(o, 200)).filter(Boolean) : [];
  const partsAnswer = q.parts?.[0]?.answer ?? q.answer ?? '';
  const answer = clip(partsAnswer, 300);
  const solution = clip(q.parts?.[0]?.solution ?? q.solution ?? '', 600);
  const image = Array.isArray(q.images) && q.images.length ? String(q.images[0]) : (item?.image ? String(item.image) : '');
  const conceptNames = (Array.isArray(concepts) ? concepts : []).map((c) => clip(c, 40)).filter(Boolean);
  return {
    kind: q.kind === 'image' || (!stem && image) ? 'image' : 'text',
    stem, options, answer, solution,
    image: image && image.startsWith('data:image/') ? image : '',
    concepts: conceptNames,
    type: String(q.type || ''), subject: String(q.subject || ''),
    conceptIds: Array.isArray(q.conceptIds) ? q.conceptIds.slice() : [],
  };
}

/**
 * 组 prompt（纯函数）。只产 JSON：3 易错点 / 2 提问 / 1 变式题干。
 * 明确告诉模型：变式不要给答案 —— 答案一律走人工校对，这是防幻觉的闸门。
 */
export function buildPrompt(ctx = {}) {
  const lines = [
    '你是一位经验丰富的高中数学老师，正在给全班讲评一道题。',
    '请针对这道题产出一份「讲评建议」，只输出一个 JSON 对象，不要任何解释文字。',
    'JSON 格式：{"pitfalls":["...","...","..."],"questions":["...","..."],"variant":"..."}',
    `要求：pitfalls 恰好 ${MAX_PITFALLS} 条，每条一个学生最容易犯的具体错误（别写空话）；`,
    `questions 恰好 ${MAX_QUESTIONS} 条，是课堂上抛给学生的问题（能引导思路，不是反问句堆砌）；`,
    'variant 是一道同考点、同难度档的变式题完整题干（数字/情境要换，考点不变），不要给出答案和解析；',
    '数学式子用 LaTeX 并用 $ 包起来；中文；每条不超过 60 字。',
  ];
  const facts = [];
  if (ctx.concepts?.length) facts.push(`知识点：${ctx.concepts.join('、')}`);
  if (ctx.stem) facts.push(`题干：${ctx.stem}`);
  if (ctx.options?.length) facts.push(`选项：${ctx.options.join('  ')}`);
  if (ctx.answer) facts.push(`参考答案：${ctx.answer}`);
  if (ctx.solution) facts.push(`已有解析：${ctx.solution}`);
  if (ctx.kind === 'image' && !ctx.stem) {
    facts.push('（这道题是一张题目图片，没有文字版题干，请看图理解题意）');
  }
  const userText = [lines.join('\n'), '', facts.join('\n')].filter(Boolean).join('\n').trim();

  // 纯图卷：把题图一起发（服务端 /api/ai/chat 支持多模态 content）
  if (ctx.kind === 'image' && ctx.image) {
    return [{
      role: 'user',
      content: [
        { type: 'text', text: userText },
        { type: 'image_url', image_url: { url: ctx.image } },
      ],
    }];
  }
  return [{ role: 'user', content: userText }];
}

/**
 * 解析模型输出（纯函数，容错）：剥 ```json 围栏、抓第一个 { 到最后一个 }、
 * 逐字段裁剪 + 补空；字段全缺才抛 E_BAD_JSON（绝不静默返回纯文本当建议）。
 */
export function parseAdvice(raw = '') {
  let text = String(raw ?? '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const lo = text.indexOf('{');
  const hi = text.lastIndexOf('}');
  if (lo >= 0 && hi > lo) text = text.slice(lo, hi + 1);
  let j = null;
  try { j = JSON.parse(text); } catch {
    const e = new Error('模型返回的不是合法 JSON');
    e.code = 'E_BAD_JSON';
    throw e;
  }
  const strArr = (v, max) => (Array.isArray(v) ? v : [])
    .map((x) => clip(x, 160))
    .filter(Boolean)
    .slice(0, max);
  const card = {
    pitfalls: strArr(j.pitfalls, MAX_PITFALLS),
    questions: strArr(j.questions ?? j.prompts, MAX_QUESTIONS),
    variant: clip(j.variant ?? j.variantStem, 500),
  };
  if (!card.pitfalls.length && !card.questions.length && !card.variant) {
    const e = new Error('建议卡里一条可用内容都没有');
    e.code = 'E_BAD_JSON';
    throw e;
  }
  return card;
}

/**
 * 没接 AI 时的本地规则版（demo 卡）：让学生看得到这张卡长什么样，
 * 也提示去哪里接 AI。内容来自已有解析/知识点，不够 3/2 时用固定模板补齐。
 */
export function localAdvice(ctx = {}) {
  const fromSolution = (ctx.solution || '')
    .split(/[。；;.\n]/)
    .map((s) => clip(s, 60)).filter((s) => s.length >= 6);
  const pitfalls = fromSolution.slice(0, MAX_PITFALLS);
  const pad = ['读题时先圈出条件里的数量关系，别漏隐含条件（如取值范围、定义域）',
    '算完代回原题检验一遍，很多错误出在最后一步的代入',
    '书写步骤按「设—列—解—验—答」走，跳步最容易丢分'];
  for (const p of pad) { if (pitfalls.length >= MAX_PITFALLS) break; if (!pitfalls.includes(p)) pitfalls.push(p); }

  const topic = ctx.concepts?.[0] || '这道题';
  const questions = [`这道题的关键一步是什么？先让学生说，再讲`,
    `${topic}还有哪类常见考法？留一个开放问题下课思考`];

  return {
    pitfalls: pitfalls.slice(0, MAX_PITFALLS),
    questions,
    variant: '',
    demo: true,
    demoNote: '这是本地规则版的演示卡片（没连 AI）。连接后点「重新生成」，内容会针对这道题定制。',
  };
}

/**
 * 取建议卡：接了 AI 走模型，没接/失败退演示卡。
 * 失败时把 explainFailure 的「下一步怎么做」一并带出去，别只甩一句「模型不可用」。
 */
export async function getAdvice(ctx = {}) {
  const messages = buildPrompt(ctx);
  if (!ai.isReady()) return localAdvice(ctx);
  try {
    const r = await ai.chatText(messages, { timeoutMs: 120000, task: 'advice' });
    const card = parseAdvice(r.content);
    return { ...card, model: r.model || '', demo: false };
  } catch (err) {
    if (err?.code === 'E_BAD_JSON') throw err;   // 模型真返回了但格式坏：如实报，别拿演示卡糊弄
    const e = new Error(humanError(err, 'AI 这一步没成功'));
    e.code = err?.code || 'E_AI_FAILED';
    e.fallback = localAdvice(ctx);
    throw e;
  }
}

/** 卡片 → 一段可复制/可写进提示的纯文本（只拼勾选的条目） */
export function adviceCardText(card = {}, picked = {}) {
  const lines = [];
  if (picked.pitfalls) for (const p of card.pitfalls ?? []) lines.push('【易错点】' + p);
  if (picked.questions) for (const q of card.questions ?? []) lines.push('【课堂提问】' + q);
  if (picked.variant && card.variant) lines.push('【变式题】' + card.variant + '（答案待人工补）');
  return lines.join('\n');
}
