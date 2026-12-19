// 题卡 JSON：整个系统的"通用交换格式"。
// 目的：任何工具（本页解析、外部脚本、别人做的技能包）都能产出这种 JSON，
// 拖进页面就能入库；反过来，题库也能导出成它，换工具不丢数据。
//
// 设计原则：
//   1. 纯 JSON，人也能看懂、能手改
//   2. 带 format + version，未来加字段不破坏旧文件
//   3. 图片直接内嵌 data URL（不依赖外部路径）
//   4. 有校验：缺题干 / 选项不够 / 公式没闭合 / 图片没挂 → 明确报出来

import { UNCLASSIFIED_SUBJECT } from '../subject/index.js';
import { humanError } from '../../ui/errors.js';
import { validateAnswer } from './answer-validate.js';
import { variantWarnings, normalizeVariants } from './variants.js';
import { audioWarnings, audioOf } from './audio.js';

export const CARD_FORMAT = 'tiku-card';
export const CARD_VERSION = 2;   // v2（2026-11-09）：语文材料组 materialGroups + 题 materialId/part（v1 读得懂 v2，不破坏）

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/**
 * 把题干/选项里的 [[IMG:n]] 占位符换成真图片。
 * @param {Array} questions 切题结果
 * @param {string[]} images 图片地址（data URL）
 */
export function attachImages(questions, images = []) {
  const marksOf = (s) => [...String(s ?? '').matchAll(/\[\[IMG:(\d+)\]\]/g)].map((m) => Number(m[1]));
  const strip = (s) => String(s ?? '').replace(/\[\[IMG:\d+\]\]/g, '').replace(/[ \t]{2,}/g, ' ').trim();
  return (questions ?? []).map((q) => {
    const idxs = [...marksOf(q.stem), ...(q.options ?? []).flatMap(marksOf)];
    const imgs = idxs.map((i) => images[i]).filter(Boolean);
    return {
      ...q,
      stem: strip(q.stem),
      options: (q.options ?? []).map(strip),
      images: imgs.map((src, i) => ({ src, alt: `题图${i + 1}` })),
    };
  });
}

/**
 * P1-④⑤⑦：题卡要能带着「答案变体 / 溯源 / 音频」进出，否则导出去再导回来就丢。
 * 只在题目显式带了这些字段时才写，保证 v1 老题卡形状一字不变。
 */
function portableFields(q) {
  const v = normalizeVariants(q);
  const out = {};
  if (Array.isArray(q.answers)) out.answers = v.answers;
  if (Array.isArray(q.explanations)) out.explanations = v.explanations;
  const audio = audioOf(q);
  if (audio) out.audio = audio;
  if (q.version !== undefined) out.version = q.version;
  if (Array.isArray(q.change_log)) out.change_log = q.change_log;
  if (q.source_file !== undefined) out.source_file = q.source_file;
  if (q.bbox !== undefined) out.bbox = q.bbox;
  return out;
}

/** 题目 → 题卡里的一项 */
function questionToCardItem(q) {
  const images = (q.images ?? []).map((src, i) => (typeof src === 'string'
    ? { src, alt: `题图${i + 1}` }
    : { src: src.src ?? src.dataUrl ?? '', alt: src.alt ?? `题图${i + 1}` }));
  const v = normalizeVariants(q);

  return {
    id: q.id ?? null,
    no: q.no ?? null,
    type: q.type ?? 'fill',
    stem: String(q.stem ?? ''),
    options: (q.options ?? []).map(String),
    answer: String(v.answer ?? ''),
    solution: String(v.solution ?? ''),
    difficulty: q.difficulty ?? 'medium',
    score: Number(q.score) || 5,
    tags: (q.tags ?? []).map(String),
    concepts: (q.conceptIds ?? []).map(String),
    grade: q.grade ?? '',
    source: q.source ?? '',
    subject: q.subject ?? '',
    subjectRaw: q.subjectRaw ?? '',
    images,
    tables: q.tables ?? [],
    // v2：语文材料组挂靠（materialId 在题卡里用组 id，入库时由调用方换成真实 id）
    materialId: q.materialId ?? null,
    materialRole: q.materialRole ?? null,
    blankNo: q.blankNo ?? null,
    part: q.part ?? '',
    group: q.group ?? '',
    ...portableFields(q),
  };
}

/** 材料组 → 题卡里的一项（v2） */
function materialToCardItem(g) {
  return {
    id: g.id,
    type: g.type ?? '',
    title: g.title ?? '',
    author: g.author ?? '',
    source: g.source ?? '',
    lead: g.lead ?? '',
    translation: g.translation ?? '',
    text: String(g.text ?? g.body ?? ''),
    tables: g.tables ?? [],
    images: g.images ?? [],
    questionNos: g.questionNos ?? [],
  };
}

/**
 * 把一组题目打包成题卡。
 * @param {{title?:string, subject?:string, grade?:string, source?:string, questions:Array, materialGroups?:Array}} input
 */
export function toCard({ title = '', subject = '', grade = '', source = '', questions = [], materialGroups = [] } = {}) {
  return {
    format: CARD_FORMAT,
    version: CARD_VERSION,
    title,
    subject,
    grade,
    source,
    createdAt: new Date().toISOString(),
    generator: '提库 PWA',
    count: questions.length,
    questions: questions.map(questionToCardItem),
    materialGroups: (materialGroups ?? []).map(materialToCardItem),
  };
}

/* ---------------- 校验 ---------------- */

const TYPE_NAMES = { choice: '选择题', multi: '多选题', fill: '填空题', solve: '解答题', judge: '判断题', material: '材料题', other: '其它',
  short: '主观简答题', wenyan: '文言文阅读', modern: '现代文阅读', poem: '古诗鉴赏', dictation: '默写', essay: '作文',
  // P0-③：英语题型名此前完全缺失，校验提示里只能显示英文 id
  listening: '听力', cloze: '完形填空', reading: '阅读理解', seven: '七选五',
  grammar: '语法填空', dialogue: '补全对话', correction: '短文改错', writing: '书面表达' };

/** 英语题干里被误包成公式的英文句子（$Excuse me. ______$）。
 *  注意：英语正文常有美元符号 `$5`，只按「$ 成对且中间是英文句子」判定，不误伤。 */
function pollutedEnglishMath(text) {
  const s = String(text ?? '');
  for (const m of s.matchAll(/\$([^$\n]{4,80})\$/g)) {
    const inner = m[1];
    // 有 LaTeX 命令或真正的数学结构（^ = {} \frac）→ 真公式，不算污染。
    // 注意不要因为 `______` 里的下划线就放过：那是英语填空横线，不是下标。
    if (/\\[a-zA-Z]|[=^]|[{]|[≤≥≠]/.test(inner)) continue;
    const words = inner.match(/[A-Za-z]{2,}/g) ?? [];
    // ≥2 个英文词、至少一个有实义长度、且带自然句读 = 一句英文被误包成公式。
    // "x + y" 这类短变量表达式不满足（词太短、无句读），不会误报。
    if (words.length >= 2 && words.some((w) => w.length >= 3) && /[.,?!;:]/.test(inner)) return inner;
  }
  return '';
}

/**
 * 校验题卡，返回 { ok, errors, warnings }
 * errors 会拦住入库；warnings 只提醒。
 */
export function validateCard(card) {
  const errors = [];
  const warnings = [];

  if (!card || typeof card !== 'object') return { ok: false, errors: ['不是有效的 JSON 对象'], warnings };
  if (card.format !== CARD_FORMAT) errors.push(`不是提库题卡（format 应该是 ${CARD_FORMAT}）`);
  if (Number(card.version) > CARD_VERSION) warnings.push(`题卡版本 ${card.version} 比本程序新（${CARD_VERSION}），可能有字段读不懂`);

  const list = Array.isArray(card.questions) ? card.questions : null;
  if (!list) return { ok: false, errors: [...errors, '缺少 questions 数组'], warnings };
  if (!list.length) errors.push('题卡里没有题目');

  const seenNo = new Set();
  list.forEach((q, i) => {
    const at = `第 ${i + 1} 题${q.no ? `（原题号 ${q.no}）` : ''}`;
    const stem = String(q.stem ?? '').trim();
    if (!stem) errors.push(`${at}：题干是空的`);

    const isChoice = q.type === 'choice' || q.type === 'multi';
    const opts = Array.isArray(q.options) ? q.options.filter((x) => String(x ?? '').trim()) : [];
    if (isChoice && opts.length < 2) errors.push(`${at}：选择题至少要 2 个选项（现在 ${opts.length} 个）`);
    if (!isChoice && opts.length) warnings.push(`${at}：不是选择题却有选项，题型可能需要改`);

    // 公式没闭合（$ 单数）最容易把整题显示坏
    const text = [stem, ...opts, String(q.answer ?? ''), String(q.solution ?? '')].join(' ');
    const dollars = (text.match(/\$/g) ?? []).length;
    if (dollars % 2 === 1) warnings.push(`${at}：公式的 $ 没配对（有 ${dollars} 个）`);

    // 图片占位符残留
    if (/\[\[(IMG|TBL):\d+\]\]/.test(text)) errors.push(`${at}：题干里还有占位符（图片没挂上）`);

    // 题号重复
    if (q.no != null && String(q.no).trim()) {
      const key = String(q.no).trim();
      if (seenNo.has(key)) warnings.push(`${at}：题号 ${key} 重复了`);
      seenNo.add(key);
    }

    // 答案
    if (!String(q.answer ?? '').trim()) warnings.push(`${at}：没有答案`);

    // P1-⑤：一空多答案 / 多解析的主备冲突，只提示不拦截
    for (const w of variantWarnings(q)) warnings.push(`${at}：${w}`);

    // P0-⑥：按题型/学科的答案格式校验（纯规则、只提示不拦截）。
    // 与 proof/audit.js 用同一套规则，避免导入题卡和校对页两套口径。
    const fmt = validateAnswer({
      stem, options: opts, answer: q.answer, solution: q.solution,
      subject: q.subject ?? '', type: q.type ?? '',
    });
    for (const issue of fmt.issues) warnings.push(`${at}：${humanError(issue.message)}`);

    // ---------- 语文专属校验（2026-11-09 标准 G） ----------
    if (q.subject === 'chinese') {
      // 数学化污染：语文题干里出现 $ → 必坏（R8 之前的老数据会这样）
      if (/\$/.test(stem)) errors.push(`${at}：语文题里有 $（数学化污染），入库前要先清掉`);
      // 阅读理解必须有材料
      if (['modern', 'wenyan', 'poem'].includes(q.type) && !q.materialId) {
        warnings.push(`${at}：${TYPE_NAMES[q.type] ?? q.type}没挂材料（materialId 空），材料可能丢了`);
      }
      // 默写：空数 = 答案条数
      if (q.type === 'dictation') {
        const blanks = (stem.match(/[（(]\s*\d+\s*[）)]/g) ?? []).length;
        const ansLines = String(q.answer ?? '').split('\n').filter((x) => x.trim()).length;
        if (blanks && ansLines && blanks !== ansLines) warnings.push(`${at}：默写空数 ${blanks} ≠ 答案条数 ${ansLines}`);
      }
    }

    // ---------- 英语专属校验（P0-③，2026-11-14） ----------
    // 以前只有语文分支，英语题的 $ 污染、篇章没挂材料、写作没解析全都漏检。
    if (q.subject === 'english') {
      const polluted = pollutedEnglishMath(text);
      if (polluted) {
        warnings.push(`${at}：英语句子被误当成公式包进了 $…$（「${polluted.slice(0, 24)}…」），渲染会变乱码`);
      }
      // 阅读/完形/七选五/补全对话/语法填空都该挂共享材料
      if (['reading', 'cloze', 'seven', 'dialogue', 'grammar'].includes(q.type) && !q.materialId) {
        warnings.push(`${at}：${TYPE_NAMES[q.type] ?? q.type}没挂材料（materialId 空），篇章可能丢了`);
      }
      // 行业质检规范：写作答案可以为「略」，但解析必填（范文/写作思路）
      if (q.type === 'writing' && !String(q.solution ?? '').trim()) {
        warnings.push(`${at}：书面表达没有解析/范文，按质检规范解析必填`);
      }
      // 语法填空/短文改错的答案不该是单个 A–H 字母（应为词或短语）
      if (['grammar', 'correction'].includes(q.type) && /^[A-Ha-h]$/.test(String(q.answer ?? '').trim())) {
        warnings.push(`${at}：${TYPE_NAMES[q.type] ?? q.type}的答案是单个字母，可能是把选择题答案填错了`);
      }
      // P1-⑦：听力题没挂音频 / 链接不合法，只提示不拦截
      for (const w of audioWarnings(q)) warnings.push(`${at}：${w}`);
    }
    // 老题卡题目上可能没写 subject，用题卡级学科再兜一次（去重）
    if (!q.subject && card.subject) {
      for (const w of audioWarnings({ ...q, subject: card.subject })) {
        if (!warnings.some((x) => x.endsWith(w))) warnings.push(`${at}：${w}`);
      }
    }
  });

  // v2：材料组引用核对
  const matIds = new Set((card.materialGroups ?? []).map((g) => g.id));
  for (const q of list) {
    if (q.materialId && card.materialGroups && !matIds.has(q.materialId)) {
      warnings.push(`第 ${q.no ?? '?'} 题：引用了不存在的材料组 ${q.materialId}`);
    }
  }
  for (const g of card.materialGroups ?? []) {
    if (!String(g.text ?? '').trim() && !(g.tables ?? []).length) warnings.push(`材料组 ${g.id}（${g.title || '无标题'}）正文是空的`);
  }

  return { ok: errors.length === 0, errors, warnings };
}

/* ---------------- 读进题库 ---------------- */

/** 题卡 → 可以直接 addDrafts 的题目数组 */
export function fromCard(card) {
  return fromCardFull(card).questions;
}

/**
 * v2：题卡 → { questions, materialGroups }。
 * 语文题卡的题目挂 materialId（组 id），调用方走 attachMaterialGroups 落库换真实 id。
 * v1 老题卡没有 materialGroups，返回空数组，行为与旧版完全一致。
 */
export function fromCardFull(card) {
  const v = validateCard(card);
  if (!v.ok) throw fail('E_CARD_INVALID', v.errors.slice(0, 3).join('；'));
  const questions = card.questions.map((q) => ({
    no: q.no ?? null,
    group: q.group ?? '',
    type: q.type ?? 'fill',
    stem: String(q.stem ?? ''),
    options: (q.options ?? []).map(String),
    answer: String(normalizeVariants(q).answer ?? ''),
    solution: String(normalizeVariants(q).solution ?? ''),
    difficulty: q.difficulty ?? 'medium',
    score: Number(q.score) || 5,
    tags: (q.tags ?? []).map(String),
    conceptIds: (q.concepts ?? []).map(String),
    grade: q.grade ?? '',
    source: q.source ?? '',
    // P0：题卡级科目以前在这里被丢掉；逐题有值优先，否则回落到整卡科目
    subject: q.subject || card.subject || UNCLASSIFIED_SUBJECT,
    subjectRaw: q.subjectRaw ?? '',
    images: (q.images ?? []).map((x) => (typeof x === 'string' ? x : x.src)).filter(Boolean),
    tables: q.tables ?? [],
    // v2：语文材料组挂靠
    materialId: q.materialId ?? null,
    materialRole: q.materialRole ?? null,
    blankNo: q.blankNo ?? null,
    part: q.part ?? '',
    // P1-④⑤⑦：题卡里带的答案变体 / 溯源 / 音频要能原样读回题库
    ...portableFields(q),
  }));
  const materialGroups = (card.materialGroups ?? []).map((g) => ({
    id: g.id,
    type: g.type ?? 'modern',
    title: g.title ?? '',
    author: g.author ?? '',
    source: g.source ?? '',
    lead: g.lead ?? '',
    translation: g.translation ?? '',
    text: String(g.text ?? ''),
    tables: g.tables ?? [],
    images: g.images ?? [],
    questionNos: g.questionNos ?? [],
  }));
  return { questions, materialGroups };
}

/**
 * 合并两份题卡：按 id 去重（没有 id 的按"题干+选项"指纹去重）。
 * @param {object} base
 * @param {object} incoming
 * @param {'merge'|'replace'} mode
 */
export function mergeCards(base, incoming, mode = 'merge') {
  if (mode === 'replace') return incoming;
  const keyOf = (q) => (q.id ? `id:${q.id}` : `fp:${String(q.stem ?? '').trim().slice(0, 60)}|${(q.options ?? []).length}`);
  const map = new Map();
  for (const q of base?.questions ?? []) map.set(keyOf(q), q);
  let added = 0;
  let skipped = 0;
  for (const q of incoming?.questions ?? []) {
    const k = keyOf(q);
    if (map.has(k)) { skipped++; continue; }
    map.set(k, q);
    added++;
  }
  const questions = [...map.values()];
  return {
    ...base,
    ...incoming,
    questions,
    count: questions.length,
    mergedAt: new Date().toISOString(),
    mergeStats: { added, skipped },
  };
}

/** 题卡摘要（给界面显示用） */
export function cardSummary(card) {
  const list = card?.questions ?? [];
  const byType = {};
  for (const q of list) byType[q.type ?? 'fill'] = (byType[q.type ?? 'fill'] ?? 0) + 1;
  const withAnswer = list.filter((q) => String(q.answer ?? '').trim()).length;
  const withImage = list.filter((q) => (q.images ?? []).length).length;
  return {
    title: card?.title ?? '',
    count: list.length,
    withAnswer,
    withImage,
    byType: Object.entries(byType).map(([k, n]) => `${TYPE_NAMES[k] ?? k} ${n}`).join(' · '),
  };
}

export function describe() {
  return { id: 'card', label: '题卡 JSON', implemented: true };
}
