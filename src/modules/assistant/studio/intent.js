// AI 工作台 · 意图解析（纯函数，没连模型也能用）
// 老师说的是大白话：「高二数学 导数 20题 8选择4填空4解答 中等」。
// 这里把它翻译成一张可编辑的「卷子计划」；有模型时再让模型补一层，失败一律退回规则版。
import { SUBJECT_IDS, subjectName } from '../../subject/index.js';

export const TYPES = [
  { id: 'choice', label: '选择题', words: ['选择', '单选', '客观题'] },
  { id: 'multi', label: '多选题', words: ['多选'] },
  { id: 'fill', label: '填空题', words: ['填空'] },
  { id: 'judge', label: '判断题', words: ['判断'] },
  { id: 'solve', label: '解答题', words: ['解答', '大题', '计算题', '证明题', '应用题'] },
];

export const DIFFICULTIES = [
  { id: 'easy', label: '基础', words: ['基础', '简单', '容易', '送分', '巩固'] },
  { id: 'medium', label: '中等', words: ['中等', '适中', '常规', '一般'] },
  { id: 'hard', label: '较难', words: ['较难', '难一点', '提高', '提升', '压轴', '拔高', '挑战'] },
];

/** 动作识别：更具体的排前面，避免「照旧卷再出一套」被当成普通出卷。 */
export const ACTIONS = [
  { id: 'parallel', label: '照旧卷出同款卷 / AB 卷', words: ['平行卷', '同款卷', '同款', 'ab卷', 'a/b', '再出一份', '照着这份', '照这份', '换个题目', '不重样'] },
  { id: 'swap', label: '换一题', words: ['换一题', '换题', '替换这道题', '备选', '同类题'] },
  { id: 'grading', label: '批改回流', words: ['批改', '阅卷', '录入成绩', '录分', '批完', '对错'] },
  { id: 'homework', label: '错题变作业', words: ['错题', '巩固', '订正', '易错', '补救', '课后作业'] },
  { id: 'review', label: '讲评包', words: ['讲评', '评讲', '讲卷', '怎么讲', '讲评课', '投屏'] },
  { id: 'export', label: '能直接用', words: ['导出', '打印', 'word', '答题纸', '答案单独', '答案解析分开', '发给学生', '下载'] },
  { id: 'prep', label: '备课杂活', words: ['教案', '课件', 'ppt', '页纲', '随堂提问', '备课', '教学设计'] },
  { id: 'material', label: '材料直接变题', words: ['材料', '这段', '这份文字', '粘贴', '截图', '图片变题', 'pdf', '导入题目'] },
  { id: 'paper', label: '一句话出卷', words: ['出卷', '组卷', '练习卷', '试卷', '出一份', '出一套', '命题', '来一套', '出几道', '挑几道'] },
];

const SUBJECT_WORDS = [
  { id: 'math', words: ['数学'] },
  { id: 'chinese', words: ['语文'] },
  { id: 'english', words: ['英语'] },
];
const TEXTBOOK_WORDS = ['人教版', '北师大版', '苏教版', '部编版', '统编版', '外研版', '译林版', '沪教版', '浙教版', '湘教版', '鲁教版', '教科版'];
const GRADE_WORDS = ['小学一年级', '小学二年级', '小学三年级', '小学四年级', '小学五年级', '小学六年级',
  '初一', '初二', '初三', '高一', '高二', '高三', '七年级', '八年级', '九年级'];

const has = (s, w) => String(s ?? '').toLowerCase().includes(w);
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** 中文数字 → 阿拉伯数字（只处理「一二三四五六七八九十」这种常见题数） */
export function cnNumber(s) {
  const map = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const t = String(s ?? '').trim();
  if (/^\d+$/.test(t)) return Number(t);
  if (t === '十') return 10;
  if (/^十[一二三四五六七八九]$/.test(t)) return 10 + map[t[1]];
  if (/^[二三四五六七八九]十$/.test(t)) return map[t[0]] * 10;
  if (/^[二三四五六七八九]十[一二三四五六七八九]$/.test(t)) return map[t[0]] * 10 + map[t[2]];
  if (t.length === 1 && map[t] !== undefined) return map[t];
  return null;
}

/** 找出这句话想干什么；返回 null 表示没识别到明确动作，交给调用方兜底。 */
export function detectAction(text) {
  // 去掉所有空白：「AB 卷」「A / B 卷」「a b 卷」都得认成同一个词
  const t = String(text ?? '').toLowerCase().replace(/\s+/g, '');
  for (const a of ACTIONS) if (a.words.some((w) => has(t, w))) return a.id;
  return null;
}

/** 有上一份计划时，这些词属于「接着改」而不是「重新出一份」。 */
export function isRefinement(text) {
  const t = String(text ?? '');
  return /(再|又|接着|继续|改成|换成|换成|变成|多加|再加|减|少来|少一点|多一点|难一点|简单点|照这个|照这份|按这个|重来|重新抽)/.test(t)
    && /(难|易|简单|题|道|份|套|科|型|知识|换|加|减|少|多|重来|重抽)/.test(t);
}

/**
 * 从一句话里抽出卷子计划的骨架（纯函数）。
 * knownConcepts: [{id,name,subject}]，用来把「导数」这种词对回知识点 id。
 */
export function parsePlan(text, { profile = {}, knownConcepts = [], weakConcepts = [] } = {}) {
  const raw = String(text ?? '');
  const lower = raw.toLowerCase();
  const plan = {
    title: '',
    subject: String(profile.subject ?? 'math'),
    grade: String(profile.grade ?? ''),
    textbook: String(profile.textbook ?? ''),
    className: String(profile.className ?? ''),
    count: 12,
    difficulty: 'medium',
    breakdown: [],
    conceptIds: [],
    conceptNames: [],
    keywords: [],
    source: 'rule',
  };

  for (const s of SUBJECT_WORDS) {
    if (s.words.some((w) => has(raw, w))) { plan.subject = s.id; break; }
  }
  for (const g of GRADE_WORDS) if (has(raw, g)) { plan.grade = g; break; }
  if (!plan.grade) {
    const m = /(\d|[一二三四五六七八九])\s*年级/.exec(raw);
    if (m) plan.grade = `${m[1]}年级`;
  }
  for (const b of TEXTBOOK_WORDS) if (has(raw, b)) { plan.textbook = b; break; }
  const cls = /([^\s，,。]{1,8}班)/.exec(raw);
  if (cls) plan.className = cls[1];
  for (const d of DIFFICULTIES) {
    if (d.words.some((w) => has(lower, w))) { plan.difficulty = d.id; break; }
  }

  // 题型配比：整句只按一种语序解析。混着解析会把「选择题 6 道 填空题 4 道」里的
  // "6 道 填空" 误读成 6 道填空题（实测踩过），所以先数两种语序各命中几次再二选一。
  const wordToType = new Map();
  for (const t of TYPES) for (const w of t.words) wordToType.set(w, t.id);
  const alt = [...wordToType.keys()].sort((a, b) => b.length - a.length).join('|');
  const num = '(\\d+|[一二三四五六七八九十]+)';
  const reAfter = new RegExp(`${num}\\s*(?:道|题)?\\s*(${alt})(?:题)?`, 'g');
  const reBefore = new RegExp(`(${alt})(?:题)?\\s*${num}\\s*(?:道|题)?`, 'g');
  const afterHits = [...raw.matchAll(reAfter)];
  const beforeHits = [...raw.matchAll(reBefore)];
  const useBefore = beforeHits.length > afterHits.length;
  const put = (type, n) => {
    if (!type || !n || n < 1 || n > 100) return;
    const hit = plan.breakdown.find((x) => x.type === type);
    if (hit) hit.count = Math.max(hit.count, n);
    else plan.breakdown.push({ type, count: n });
  };
  if (useBefore) for (const m of beforeHits) put(wordToType.get(m[1]), cnNumber(m[2]));
  else for (const m of afterHits) put(wordToType.get(m[2]), cnNumber(m[1]));
  const mixStart = (useBefore ? beforeHits : afterHits)
    .reduce((n, m) => Math.min(n, m.index ?? Infinity), Infinity);

  // 总题数：优先「共 N 题」；其次是出现在配比之前的独立总量（「20题 8选择4填空…」）；
  // 都没有就用配比之和（「选择题 6 道 填空题 4 道」应是 10 题，别读成 6 题）。
  const breakdownSum = plan.breakdown.reduce((n, x) => n + x.count, 0);
  const explicit = /(?:共|一共|总共|合计)\s*(\d{1,3})\s*(?:道|题)/.exec(raw);
  const anyTotal = /(\d{1,3})\s*(?:道|题|个题)/.exec(raw);
  if (explicit) plan.count = Number(explicit[1]);
  else if (anyTotal && (anyTotal.index ?? 0) < mixStart) plan.count = Number(anyTotal[1]);
  else if (breakdownSum) plan.count = breakdownSum;
  else if (anyTotal) plan.count = Number(anyTotal[1]);
  else {
    const bare = /(?:出|来|要|给)\s*(\d{1,3})\s*(?:道|题)/.exec(raw);
    if (bare) plan.count = Number(bare[1]);
  }
  plan.count = Math.max(1, Math.min(60, Math.round(plan.count)));

  // 知识点：拿词表里的名字去原文里找；没命中就把「关于 X」「复习 X」里的 X 当关键词
  for (const c of knownConcepts ?? []) {
    if (c.name && c.name.length >= 2 && has(raw, c.name) && !plan.conceptIds.includes(String(c.id))) {
      plan.conceptIds.push(String(c.id));
      plan.conceptNames.push(c.name);
      if (c.subject && SUBJECT_IDS.includes(c.subject)) plan.subject = c.subject;
    }
  }
  const about = /(?:关于|复习|围绕|专题讲)\s*([\u4e00-\u9fa5A-Za-z]{2,12}?)(?:\s|$|，|,|的|这|那|出|来|组|挑)/.exec(raw);
  if (about && !plan.conceptNames.includes(about[1])) plan.keywords.push(about[1]);
  if (!plan.conceptIds.length && (weakConcepts ?? []).length && !about) {
    for (const w of weakConcepts.slice(0, 2)) {
      if (w?.id != null) { plan.conceptIds.push(String(w.id)); plan.conceptNames.push(String(w.name ?? w.id)); }
    }
  }

  return normalizePlan(plan);
}

/** 补齐配比、生成标题；所有计划（规则 / 模型 / 手改）都过这一道，保证下游拿到的形状一致。 */
export function normalizePlan(plan = {}) {
  const count = Math.max(1, Math.min(60, Math.round(Number(plan.count) || 12)));
  const breakdown = (Array.isArray(plan.breakdown) ? plan.breakdown : [])
    .filter((x) => x && TYPES.some((t) => t.id === x.type) && Number(x.count) > 0)
    .map((x) => ({ type: x.type, count: Math.max(1, Math.round(Number(x.count) || 1)) }));
  let used = breakdown.reduce((n, x) => n + x.count, 0);
  if (!breakdown.length) {
    // 默认配比：选择 : 填空 : 解答 ≈ 5 : 3 : 2
    const choice = Math.max(1, Math.round(count * 0.5));
    const fill = Math.max(1, Math.round(count * 0.3));
    const solve = Math.max(1, count - choice - fill);
    breakdown.push({ type: 'choice', count: choice }, { type: 'fill', count: fill }, { type: 'solve', count: solve });
    used = choice + fill + solve;
  }
  if (used < count) breakdown[breakdown.length - 1].count += count - used;
  used = breakdown.reduce((n, x) => n + x.count, 0);
  const out = {
    title: clip(plan.title, 60) || '',
    subject: SUBJECT_IDS.includes(plan.subject) ? plan.subject : 'math',
    grade: clip(plan.grade, 20),
    textbook: clip(plan.textbook, 20),
    className: clip(plan.className, 20),
    difficulty: DIFFICULTIES.some((d) => d.id === plan.difficulty) ? plan.difficulty : 'medium',
    count,
    breakdown,
    conceptIds: [...new Set((plan.conceptIds ?? []).map(String).filter(Boolean))],
    conceptNames: (plan.conceptNames ?? []).map((x) => clip(x, 30)).filter(Boolean),
    keywords: (plan.keywords ?? []).map((x) => clip(x, 30)).filter(Boolean),
    source: plan.source === 'ai' ? 'ai' : 'rule',
  };
  const bits = [out.grade, subjectName(out.subject), out.conceptNames[0] || out.keywords[0] || '', `${out.count} 题`].filter(Boolean);
  if (!out.title) out.title = `AI 练习卷 · ${bits.join(' ')}`;
  return out;
}

/**
 * 追问改计划（纯函数）：「再难一点」「换成填空题」「多加 2 道」「减 3 题」「换成英语」。
 * 返回 { plan, changed: [说明] }，改不动也不报错，如实列出没生效的。
 */
export function refinePlan(plan, text) {
  const base = normalizePlan(plan);
  const raw = String(text ?? '');
  const lower = raw.toLowerCase();
  const next = { ...base, breakdown: base.breakdown.map((x) => ({ ...x })) };
  const changed = [];

  if (/(难一点|难点|提高难度|拔高|压轴|再难)/.test(raw)) {
    const order = ['easy', 'medium', 'hard'];
    const i = order.indexOf(next.difficulty);
    next.difficulty = order[Math.min(2, i + 1)];
    changed.push(`难度调到${DIFFICULTIES.find((d) => d.id === next.difficulty)?.label ?? next.difficulty}`);
  } else if (/(简单点|容易点|基础一点|降低难度|再简单)/.test(raw)) {
    const order = ['easy', 'medium', 'hard'];
    const i = order.indexOf(next.difficulty);
    next.difficulty = order[Math.max(0, i - 1)];
    changed.push(`难度调到${DIFFICULTIES.find((d) => d.id === next.difficulty)?.label ?? next.difficulty}`);
  }
  for (const s of SUBJECT_WORDS) {
    if (s.words.some((w) => has(raw, w)) && /换成|改成|变成|要/.test(raw) && next.subject !== s.id) {
      next.subject = s.id; changed.push(`科目换成${subjectName(s.id)}`); break;
    }
  }
  const toType = /(?:换成|改成|变成|都要|全用)\s*(选择|多选|填空|判断|解答)/.exec(raw);
  if (toType) {
    const t = TYPES.find((x) => x.words.some((w) => toType[1].includes(w)));
    if (t) { next.breakdown = [{ type: t.id, count: next.count }]; changed.push(`题型全换成${t.label}`); }
  }
  const add = /(?:多加|再加|增加|加)\s*(\d{1,2})\s*(?:道|题)/.exec(raw);
  const sub = /(?:减|少|去掉)\s*(\d{1,2})\s*(?:道|题)/.exec(raw);
  if (add) { next.count = Math.min(60, next.count + Number(add[1])); changed.push(`加到 ${next.count} 题`); }
  else if (sub) { next.count = Math.max(1, next.count - Number(sub[1])); changed.push(`减到 ${next.count} 题`); }
  if (/(重来|重新抽|换一批|再来一套)/.test(lower)) { next.seed = Date.now(); changed.push('换一批题'); }
  if (add || sub || toType) {
    const sum = next.breakdown.reduce((n, x) => n + x.count, 0);
    if (sum && next.breakdown.length) next.breakdown[next.breakdown.length - 1].count += next.count - sum;
  }
  const out = normalizePlan(next);
  out.title = base.title;
  if (next.seed) out.seed = next.seed;
  return { plan: out, changed: changed.length ? changed : ['没听出要改什么，计划保持原样'] };
}

/** 计划 → 人话摘要（界面上给老师确认用） */
export function describePlan(plan) {
  const p = normalizePlan(plan);
  const mix = p.breakdown.map((x) => `${TYPES.find((t) => t.id === x.type)?.label ?? x.type} ${x.count}`).join(' / ');
  const diff = DIFFICULTIES.find((d) => d.id === p.difficulty)?.label ?? p.difficulty;
  return [p.grade && `${p.grade} `, subjectName(p.subject), p.textbook && ` · ${p.textbook}`,
    p.className && ` · ${p.className}`, '\n', p.conceptNames.length ? `知识点：${p.conceptNames.join('、')}` : `关键词：${p.keywords.join('、') || '不限'}`,
    '\n', `${p.count} 题 · ${mix} · ${diff}`].filter(Boolean).join('');
}

/** 让模型补一层的 prompt（只用来补知识点/关键词，不让它替老师定题数） */
export function planPrompt(text, { conceptNames = [] } = {}) {
  return [
    { role: 'system', content: '你是备课助理。只输出 JSON，不要解释文字。' },
    { role: 'user', content: `把老师的这句话解析成出卷参数。只输出 JSON 对象，形状：
{"subject":"math|chinese|english","grade":"年级或空串","conceptNames":["知识点"],"keywords":["关键词"],"difficulty":"easy|medium|hard"}
规则：subject 只能是 math/chinese/english；conceptNames 只能从给定知识点里选，没有就留空数组；不要输出题数、题型、答案。
已知知识点：${conceptNames.slice(0, 60).join('、') || '（无）'}
老师的话：${clip(text, 200)}` },
  ];
}

/** 把模型返回的 JSON 合进规则版计划：题数与配比始终以规则版为准，模型只补语义字段。 */
export function mergePlanFromAi(base, aiJson) {
  const out = normalizePlan(base);
  if (!aiJson || typeof aiJson !== 'object') return out;
  if (SUBJECT_IDS.includes(aiJson.subject)) out.subject = aiJson.subject;
  if (aiJson.grade) out.grade = clip(aiJson.grade, 20);
  if (DIFFICULTIES.some((d) => d.id === aiJson.difficulty)) out.difficulty = aiJson.difficulty;
  if (Array.isArray(aiJson.conceptNames)) out.conceptNames = aiJson.conceptNames.map((x) => clip(x, 30)).filter(Boolean).slice(0, 8);
  if (Array.isArray(aiJson.keywords)) out.keywords = aiJson.keywords.map((x) => clip(x, 30)).filter(Boolean).slice(0, 8);
  out.source = 'ai';
  out.title = normalizePlan({ ...out, title: '' }).title;
  return out;
}
