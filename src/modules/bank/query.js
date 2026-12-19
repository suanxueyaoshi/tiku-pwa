// 题库检索的纯函数层：一个搜索框吃五种输入、常用筛选的序列化。
// 不碰 DOM / 存储 / 数据层，方便单测；带「自然语言像一份卷子」的识别，交给 studio/intent 复用。
import { normalize } from '../search/index.js';
import { EXAM_TYPE_LABEL } from './exam-meta.js';

const PLAN_WORD = /(高[一二三]|初[一二三]|年级|数学|语文|英语|选择题|填空题|解答题|中等|较难|出卷|练习卷|难度|\d+\s*(?:道|题))/;
const TAG_PREFIX = /^(?:标签|tag)\s*[:：]\s*|^#/i;
const CONCEPT_PREFIX = /^(?:知识点|考点|点)\s*[:：]\s*|^@/;

/** 像不像「高二数学 导数 20 题 8 选择」这类整句需求 */
export function looksLikePlan(text) {
  const s = String(text ?? '').trim();
  if (s.length < 6) return false;
  return PLAN_WORD.test(s) && /[\u4e00-\u9fa5]/.test(s);
}

/**
 * 把搜索框里的一句话翻译成筛选条件。
 * 五种输入：题干关键词 / 公式片段 / 题号 / 知识点名（或 @知识点:） / 标签（或 #）。
 * @param {Array<{id:string,name:string}>} concepts 现有知识点，用来把名字换成 id
 */
export function parseSmartQuery(raw, concepts = []) {
  const text = String(raw ?? '').trim();
  const out = { keyword: '', tag: '', conceptIds: [], questionNo: '', formula: '', intent: 'plain', hint: '' };
  if (!text) return out;
  if (looksLikePlan(text)) {
    out.intent = 'plan';
    out.hint = '这句话像是在说一份卷子：可以按条件筛，也可以去组卷页就地出卷';
    return out;
  }
  if (TAG_PREFIX.test(text)) {
    out.tag = text.replace(TAG_PREFIX, '').trim();
    out.intent = 'tag';
    out.hint = out.tag ? `按标签「${out.tag}」找` : '';
    return out;
  }
  if (CONCEPT_PREFIX.test(text)) {
    const kw = text.replace(CONCEPT_PREFIX, '').trim();
    const hit = matchConcepts(kw, concepts);
    out.conceptIds = hit.map((c) => c.id);
    out.intent = 'concept';
    out.hint = hit.length ? `按知识点「${hit.map((c) => c.name).join('、')}」找` : `没找到叫「${kw}」的知识点，按关键词找`;
    out.keyword = hit.length ? '' : kw;
    return out;
  }
  if (/^\d{1,3}$/.test(text)) {
    out.questionNo = text;
    out.intent = 'number';
    out.hint = `按题号「${text}」找`;
    return out;
  }
  if (text.includes('\\') || /\$[^$]+\$/.test(text)) {
    out.formula = text;
    out.keyword = text;
    out.intent = 'formula';
    out.hint = '按公式片段找（题干里的 LaTeX 会原样比对）';
    return out;
  }
  const hit = text.length <= 12 ? matchConcepts(text, concepts) : [];
  if (hit.length) {
    out.conceptIds = hit.map((c) => c.id);
    out.intent = 'concept';
    out.hint = `按知识点「${hit.map((c) => c.name).join('、')}」找`;
    return out;
  }
  out.keyword = text;
  return out;
}

function matchConcepts(kw, concepts) {
  const k = normalize(kw);
  if (!k) return [];
  return (Array.isArray(concepts) ? concepts : [])
    .filter((c) => normalize(c?.name ?? '').includes(k))
    .slice(0, 3);
}

/** 把 AI 工作台的卷子计划映射成题库筛选条件（不写第二套语义解析） */
export function planToFilters(plan = {}) {
  const out = {};
  if (plan.subject && plan.subject !== 'all') out.subject = plan.subject;
  if (plan.grade) out.grade = plan.grade;
  if (plan.difficulty) out.difficulty = plan.difficulty;
  if (Array.isArray(plan.conceptIds) && plan.conceptIds.length) {
    out.conceptIds = plan.conceptIds.slice(0, 3);
    out.conceptMode = 'any';
  }
  const types = [...new Set((plan.breakdown ?? []).map((x) => x.type).filter(Boolean))];
  if (types.length) out.types = types;
  return out;
}

const LABELS = {
  keyword: '搜索', tag: '标签', grade: '年级', source: '来源', batchId: '批次',
  conceptSource: '知识点来源', chapterPath: '章节', conceptId: '知识点',
  difficulty: '难度', type: '题型', questionNo: '题号',
  year: '年份', examType: '考试类型', region: '地区',
};

/** 筛选条上要显示哪些 chips（旧单值字段 + 新多选字段） */
export function describeFilters(q = {}, extras = {}, names = {}) {
  const chips = [];
  for (const [k, label] of Object.entries(LABELS)) {
    const v = String(q?.[k] ?? '').trim();
    if (!v) continue;
    let text = v;
    if (k === 'conceptId') text = names.concepts?.[v] ?? '知识点';
    if (k === 'chapterPath') text = String(v).split(' / ').pop();
    if (k === 'examType') text = EXAM_TYPE_LABEL[v] ?? v;
    chips.push({ key: k, text: `${label}：${text}` });
  }
  if (extras.conceptIds?.length) {
    chips.push({ key: 'conceptIds', text: `知识点：${extras.conceptIds.map((id) => names.concepts?.[id] ?? '已选').join(extras.conceptMode === 'all' ? ' 且 ' : ' 或 ')}` });
  }
  for (const [key, label, dict] of [['types', '题型', names.types], ['difficulties', '难度', names.diffs], ['sources', '来源', null]]) {
    const arr = extras[key] ?? [];
    if (arr.length) chips.push({ key, text: `${label}：${arr.map((v) => dict?.[v] ?? v).join('、')}` });
  }
  if (q?.includeRetired) chips.push({ key: 'includeRetired', text: '含已停用' });
  return chips;
}

export function filterCount(q = {}, extras = {}) {
  return describeFilters(q, extras).length;
}

/** 常用筛选：只存纯数据，读的时候一律校验形状，坏数据不进 state */
export const SAVED_LIMIT = 12;

export function parseSaved(raw) {
  try {
    const list = JSON.parse(String(raw ?? '[]'));
    if (!Array.isArray(list)) return [];
    return list.filter((x) => x && typeof x.name === 'string' && x.q && typeof x.q === 'object' && !Array.isArray(x.q))
      .slice(0, SAVED_LIMIT)
      .map((x) => ({
        name: x.name.slice(0, 24),
        q: { ...x.q },
        extras: x.extras && typeof x.extras === 'object' && !Array.isArray(x.extras) ? { ...x.extras } : {},
        pinned: Boolean(x.pinned),
      }));
  } catch {
    return [];
  }
}

export function addSaved(list, name, q, extras = {}) {
  const clean = String(name ?? '').trim().slice(0, 24);
  if (!clean) return list;
  const next = (Array.isArray(list) ? list : []).filter((x) => x.name !== clean);
  next.unshift({ name: clean, q: { ...q }, extras: JSON.parse(JSON.stringify(extras)), pinned: false });
  return next.slice(0, SAVED_LIMIT);
}
