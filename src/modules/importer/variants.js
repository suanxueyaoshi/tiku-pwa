// P1-⑤ · 一空多答案 / 多解析（答案变体）
// ---------------------------------------------------------------------------
// 行业约定：一空多答案用 `|` 或 `；` 分隔（轻速云 / 气球鱼导入规范），
//   多份解析要标主备。以前题卡只有一个 answer / solution 字符串，
//   备选写法只能硬塞进同一个字符串里，判分时靠 acceptedAnswers() 猜。
//
// 这里给出显式结构：answers[] / explanations[]，每项
//   { value, primary, source, note }；主答案恰好一个。
//
// 兼容性硬规矩：
//   · answer / solution 单值字段永远保留，且恒等于「主答案」，
//     老代码（判分、导出、校对、检索）完全不用改就能继续跑。
//   · 只有题卡显式带了 answers[] / explanations[] 才生成变体；
//     `A|B` 不会被动改写，只提供 splitAccepted() 给判分/显示用。
//   · 冲突只提示，绝不拒绝入库。
// ---------------------------------------------------------------------------
import { esc } from '../../ui/util.js';

const str = (v) => String(v ?? '');

function toEntries(list, fallback) {
  const raw = Array.isArray(list) ? list : [];
  const entries = raw.map((item) => {
    if (item && typeof item === 'object') {
      const value = str(item.value ?? item.answer ?? item.text).trim();
      if (!value) return null;
      return {
        value,
        primary: !!item.primary,
        source: str(item.source ?? 'import').trim() || 'import',
        note: str(item.note ?? '').trim(),
      };
    }
    const value = str(item).trim();
    if (!value) return null;
    return { value, primary: false, source: 'import', note: '' };
  }).filter(Boolean);
  if (!entries.length) {
    const value = str(fallback).trim();
    return value ? [{ value, primary: true, source: 'legacy', note: '' }] : [];
  }
  // 主答案恰好一个：调用方没标就认第一个；标多了保留第一个，其余降级为备选
  let primaryAt = entries.findIndex((x) => x.primary);
  if (primaryAt < 0) primaryAt = 0;
  return entries.map((x, i) => ({ ...x, primary: i === primaryAt }));
}

/** 规范化某题的变体，返回四个字段（不改入参） */
export function normalizeVariants(q = {}) {
  const answers = toEntries(q.answers, q.answer);
  const explanations = toEntries(q.explanations, q.solution);
  return {
    answers,
    explanations,
    answer: answers.find((x) => x.primary)?.value ?? str(q.answer),
    solution: explanations.find((x) => x.primary)?.value ?? str(q.solution),
  };
}

/** 主答案 / 主解析；没建变体的老题直接回退单值字段 */
export function primaryAnswer(q = {}) {
  return normalizeVariants(q).answer;
}

/** 判分可用的一空多答案写法（主答案在前，去重，不改原字符串） */
export function acceptedFromVariants(q = {}) {
  const v = normalizeVariants(q);
  const out = [];
  for (const a of v.answers) {
    // 两套口径都要认：变体/导入用 |｜，编辑器 answersFromEditor 用「或/或者」。
    // 「或者」排在「或」前面，避免把「或者」拆出个「者」。
    for (const piece of a.value.split(/或者|或|[|｜]/).map((x) => x.trim()).filter(Boolean)) {
      if (!out.includes(piece)) out.push(piece);
    }
  }
  return out;
}

/** 把整题补上变体字段；只在显式带变体时才写，避免改变老草稿形状 */
export function withVariants(q = {}) {
  if (!Array.isArray(q.answers) && !Array.isArray(q.explanations)) return { ...q };
  const { answers, explanations, answer, solution } = normalizeVariants(q);
  return { ...q, answers, explanations, answer, solution };
}

/** 切换主备（不改入参） */
export function setPrimary(q = {}, field = 'answers', index = 0) {
  const key = field === 'explanations' ? 'explanations' : 'answers';
  const v = normalizeVariants(q);
  const list = v[key];
  if (!list.length || index < 0 || index >= list.length) return { ...q };
  const next = list.map((x, i) => ({ ...x, primary: i === index }));
  return {
    ...q,
    [key]: next,
    answer: key === 'answers' ? next[index].value : v.answer,
    solution: key === 'explanations' ? next[index].value : v.solution,
  };
}

/** 题卡体检：只提示，不拦截 */
export function variantWarnings(q = {}) {
  if (!Array.isArray(q.answers) && !Array.isArray(q.explanations)) return [];
  const v = normalizeVariants(q);
  const out = [];
  const pa = v.answers.filter((x) => x.primary).length;
  const pe = v.explanations.filter((x) => x.primary).length;
  if (pa !== 1) out.push(`答案变体标了 ${pa} 个主答案（应恰好 1 个）`);
  if (pe !== 1) out.push(`解析变体标了 ${pe} 个主解析（应恰好 1 个）`);
  if (str(q.answer).trim() && v.answers.length && str(q.answer).trim() !== v.answer) {
    out.push(`单值答案「${str(q.answer).slice(0, 20)}」和主答案「${v.answer.slice(0, 20)}」不一致，已按主答案为准`);
  }
  return out;
}

/** 校对页/预览：备选答案与备选解析的小卡片（没有变体时返回空串） */
export function variantHtml(q = {}) {
  const v = normalizeVariants(q);
  const altA = v.answers.filter((x) => !x.primary);
  const altE = v.explanations.filter((x) => !x.primary);
  if (!altA.length && !altE.length) return '';
  const rows = [];
  if (altA.length) rows.push(`<b>备选答案</b>：${esc(altA.map((x) => x.value).join(' / ').slice(0, 160))}`);
  if (altE.length) rows.push(`<b>其它解析</b>：${esc(altE.map((x) => x.value).join(' / ').slice(0, 160))}`);
  return `<div style="margin-top:8px;color:var(--ink-2);font-size:var(--f-sm);border-left:3px solid var(--brand);padding-left:8px">${rows.join('<br>')}</div>`;
}
