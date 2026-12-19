// 录入质量报告（第 0 批 · 把「感觉还行」变成六个数）
// ---------------------------------------------------------------------------
// 来源：docs/录入准确性优化方案-2026-11-21.md 第四节「配套：每份卷的质量报告」。
// 目标口径对齐行业交付：题数差 0、缺号 0、公式渲染成功率 ≥98%、图文绑定率 100%、
// 重复率 0、必选字段空值率 0。
//
// 设计取舍：
//   · 纯统计、不判对错、不拦入库——报告只负责把可疑的地方指出来，决定权在老师；
//   · 拿不到的数就说「—」，绝不用 0 或 100% 假装（比如本机没有 KaTeX 时公式渲染率未知）；
//   · 每一项都带 target，界面上一比就知道差在哪。
import { imageIndexes } from './markers.js';
import { auditLine } from '../parser/docx-audit.js';
import { coverageLine, sourceQuestionNos } from './text-coverage.js';
import { checkAttributionBatch } from '../proof/attribution.js';

export const TARGETS = {
  formulaRender: 98,   // 行业口径：公式 LaTeX 渲染成功率 ≥ 98%
  imageBind: 100,      // 读到的图都要挂到具体的题上
  duplicate: 0,
};

const pct = (n) => Math.round((Number(n) || 0) * 1000) / 10;

/**
 * 图文绑定：读到的图有多少真挂到了题上。
 * - 公式图不算（公式有自己的指标）；WMF/EMF 占位 SVG 也不算（浏览器显示不了，导入时已过滤）
 * - questions 必须是**还没剥掉 [[IMG:n]] 占位**的原始题，否则一个都数不到
 */
export function imageBinding(questions = [], images = []) {
  const real = new Set();
  (images ?? []).forEach((im, i) => {
    const isString = typeof im === 'string';
    const kind = isString ? '' : (im?.kind ?? '');
    const url = String(isString ? im : (im?.dataUrl ?? ''));
    if (kind === 'formula') return;
    if (url.startsWith('data:image/svg+xml')) return;
    // 空白间隔图：Word 里常有一个纯白小图当占位，base64 不到几百个字符。
    // 它本来就不该挂到题上，算进分母只会让绑定率永远上不去（实测山东卷就有一张）。
    if (url.length < 600) return;
    real.add(i);
  });
  const used = new Set();
  for (const q of questions ?? []) {
    for (const i of imageIndexes(q)) if (real.has(i)) used.add(i);
  }
  return { read: real.size, bound: used.size };
}

/** 缺号：1..max 里没出现的题号（拆分题 12-2 算 12 号） */
export function missingNumbers(questions = []) {
  const nos = (questions ?? [])
    .map((q) => Number(String(q?.no ?? '').match(/\d{1,3}/)?.[0]))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!nos.length) return [];
  const max = Math.max(...nos);
  const min = Math.min(...nos);
  // 只导了某一节（题号 11~13）时，别把 1~10 报成"缺号"——
  // 最小题号 ≥5 且前面一题都没有，就当作这是从中间开始的一节。
  const from = min >= 5 ? min : 1;
  const seen = new Set(nos);
  const out = [];
  for (let i = from; i <= max; i += 1) if (!seen.has(i)) out.push(i);
  return out;
}

/** 原文里大概有几个题号（"1." "2、" 这种行首编号）；只作参照，不当真值 */
export function countSourceNos(sourceText = '') {
  // 和切题用的 NUM_LINE 同一条约束：数字后面不能紧跟数字，否则正文里的 "0.25" 会被当成题号
  return (String(sourceText ?? '').match(/^\s*\d{1,3}\s*[.．、](?!\d)/gm) ?? []).length;
}

/** 空字段：答案 / 解析 / 知识点 各缺多少 */
export function emptyFields(questions = []) {
  const list = questions ?? [];
  const total = list.length || 1;
  const miss = { answer: 0, solution: 0, tags: 0 };
  for (const q of list) {
    if (!String(q?.answer ?? '').trim()) miss.answer += 1;
    if (!String(q?.solution ?? '').trim()) miss.solution += 1;
    if (!(q?.tags ?? []).length && !String(q?.knowledge ?? '').trim()) miss.tags += 1;
  }
  return {
    total: list.length,
    miss,
    rate: { answer: pct(miss.answer / total), solution: pct(miss.solution / total), tags: pct(miss.tags / total) },
  };
}

function levelOf(v, { ok, warn }) {
  if (v >= ok) return 'ok';
  if (v >= warn) return 'warn';
  return 'bad';
}

/**
 * 六指标报告。
 * @param {object} o
 * @param {Array}  o.questions          最终要入库的草稿（题干/答案等已定型）
 * @param {string} o.sourceText         原文（用来数「原文大概几个题号」）
 * @param {Array}  o.rawQuestions       还没剥占位符的原始题（用来算图文绑定），缺省用 questions
 * @param {Array}  o.images             解析出来的图片列表
 * @param {number} o.duplicatesRemoved  去重时删掉的重复题数
 * @param {object} o.math               verifyQuestions() 的结果（可能为 null）
 * @param {object} o.objectAudit        docx 对象对账（auditDocxObjects）；PDF/文字导入没有，传 null
 * @param {object} o.coverage           text-coverage.js 的 uncoveredText() 结果
 * @param {string[]} o.sourceLines      切题用的原文行数组。传了就用「题目区真实题号」算题数差
 *                                     （解析区的 25. 26. 不再虚报），不传退回旧的行首计数口径
 * @returns {{level:string,rows:Array,numbers:object}}
 */
export function buildQualityReport({
  questions = [],
  sourceText = '',
  rawQuestions = null,
  images = [],
  duplicatesRemoved = 0,
  math = null,
  objectAudit = null,
  coverage = null,
  sourceLines = null,
} = {}) {
  const list = questions ?? [];
  const count = list.length;
  const missing = missingNumbers(list);
  const imgs = imageBinding(rawQuestions ?? list, images);
  const empty = emptyFields(list);
  const dupRate = count + duplicatesRemoved > 0 ? pct(duplicatesRemoved / (count + duplicatesRemoved)) : 0;

  // 题数差：优先用「题目区真实题号」——解析区的 "25." "26." 不再算进原文题号。
  // 真实题号来自 sourceQuestionNos（和文字覆盖共用解析区判定）；没传 lines 才退回旧的数行首。
  const src = Array.isArray(sourceLines) && sourceLines.length
    ? sourceQuestionNos(sourceLines)
    : { numbers: [], checked: false };
  const realCounting = src.checked;
  const sourceNos = realCounting ? src.numbers.length : countSourceNos(sourceText);
  // 真实缺题：原文题目区有这个题号、但一道都没切出来
  const cutNos = new Set(list.flatMap((q) => {
    const m = String(q?.no ?? '').match(/(\d{1,3})/);
    return m ? [Number(m[1])] : [];
  }));
  const neverCut = realCounting ? src.numbers.filter((n) => !cutNos.has(n)) : [];

  const rows = [];

  // 旧口径：count-sourceNos 有数行首的噪声，用 3% 容差吸收。
  // 真实口径：题目区题号 − 已切题号是精确对账，缺一个也算缺（只是缺 1~2 道先提醒，不判死）。
  const gapTolerance = Math.max(1, Math.round(sourceNos * 0.03));
  const countGap = sourceNos ? count - sourceNos : 0;
  const gapLevel = !sourceNos ? 'na'
    : realCounting
      ? (neverCut.length === 0 ? 'ok' : (neverCut.length <= 2 ? 'warn' : 'bad'))
      : (Math.abs(countGap) <= gapTolerance ? 'ok' : (Math.abs(countGap) <= gapTolerance * 3 ? 'warn' : 'bad'));

  const countText = realCounting
    ? `切出 ${count} 题 · 原文题目区 ${sourceNos} 道题号`
    : (sourceNos ? `切出 ${count} 题 · 原文约 ${sourceNos} 个题号` : `切出 ${count} 题`);
  const countHint = !sourceNos ? '原文没有行首题号，无法比对'
    : realCounting
      ? (neverCut.length
        ? `有 ${neverCut.length} 道题号在题目区出现、却一道都没切开（${neverCut.slice(0, 8).join('、')}${neverCut.length > 8 ? '…' : ''}）`
        : '题目区的题号都切出来了')
      : (gapLevel === 'ok' ? '和原文基本对齐' : `比原文${countGap > 0 ? '多' : '少'} ${Math.abs(countGap)} 题`);

  rows.push({
    key: 'count',
    label: '题数',
    value: `${count}`,
    text: countText,
    hint: countHint,
    level: gapLevel,
  });

  rows.push({
    key: 'missing',
    label: '缺号',
    value: `${missing.length}`,
    text: missing.length ? `缺 ${missing.slice(0, 8).join('、')}${missing.length > 8 ? '…' : ''}` : '1 到最大题号都在',
    hint: missing.length ? '可能有题没切开，或被并进了上一题' : '',
    level: missing.length === 0 ? 'ok' : (missing.length <= 2 ? 'warn' : 'bad'),
  });

  const m = math && math.checked ? math : null;
  rows.push({
    key: 'formula',
    label: '公式渲染',
    value: m ? (m.total ? `${m.rate}%` : '—') : '未校验',
    text: m
      ? (m.total ? `${m.ok}/${m.total} 条能渲染出来` : '这套题里没有公式')
      : ((math?.total ?? 0) ? `${math.total} 条公式，本机没有 KaTeX` : '没有公式'),
    hint: m && m.total ? `目标 ≥${TARGETS.formulaRender}%` : '',
    level: !m ? 'na' : (!m.total ? 'na' : levelOf(m.rate, { ok: TARGETS.formulaRender, warn: 90 })),
  });

  rows.push({
    key: 'image',
    label: '图文绑定',
    value: imgs.read ? `${imgs.read ? pct(imgs.bound / imgs.read) : 0}%` : '—',
    text: imgs.read ? `${imgs.bound}/${imgs.read} 张图挂到了题上` : '这份材料没有配图',
    hint: imgs.read && imgs.bound < imgs.read ? '没挂上的图在校对页看不到，需要回原卷补' : '',
    level: !imgs.read ? 'na' : levelOf(pct(imgs.bound / imgs.read), { ok: TARGETS.imageBind, warn: 90 }),
  });

  rows.push({
    key: 'duplicate',
    label: '重复题',
    value: `${dupRate}%`,
    text: duplicatesRemoved ? `导入时去掉 ${duplicatesRemoved} 道重复题` : '没有重复题',
    hint: duplicatesRemoved ? '同一题被切了两次，已只留第一条' : '',
    level: duplicatesRemoved === 0 ? 'ok' : (dupRate <= 5 ? 'warn' : 'bad'),
  });

  const emptyWorst = Math.max(empty.rate.answer, empty.rate.solution, empty.rate.tags);
  rows.push({
    key: 'empty',
    label: '空缺字段',
    value: `${emptyWorst}%`,
    text: `答案 ${empty.rate.answer}% · 解析 ${empty.rate.solution}% · 知识点 ${empty.rate.tags}%`,
    hint: empty.rate.answer > 0 ? `${empty.miss.answer} 题没答案，必须补` : '',
    level: empty.rate.answer > 0 ? 'bad' : (empty.rate.solution > 25 || empty.rate.tags > 50 ? 'warn' : 'ok'),
  });

  // ── 以下两项是「纵深校验」：上面六项看的是**已经读出来的东西**对不对，
  //    这两项看的是**原文里的东西有没有根本没读出来**。只有 Word 能查对象覆盖，
  //    PDF 没有「嵌入对象」这个概念，显示「—」。
  const oa = objectAudit;
  const lost = oa ? (oa.total ?? 0) - (oa.bound ?? 0) : 0;
  rows.push({
    key: 'objects',
    label: '对象覆盖',
    value: oa && oa.total ? `${oa.bound}/${oa.total}` : '—',
    text: !oa ? '不适用（PDF/文字导入没有嵌入对象）'
      : (oa.total ? `文档里 ${oa.total} 个图/公式对象，${oa.bound} 个进了题` : '这份材料没有图片和公式对象'),
    hint: lost > 0 ? auditLine(oa) : '',
    level: !oa || !oa.total ? 'na' : (lost === 0 ? 'ok' : (lost <= 1 ? 'warn' : 'bad')),
  });

  // 归属一致：题号 + 原文切片指纹 + 解析标记三因子，抓「答案/解析串到别题」。
  // 只在题号硬证据不符时报；没原文切片的草稿不进分母（na，不编 100%）。
  const attr = checkAttributionBatch(list);
  rows.push({
    key: 'attribution',
    label: '归属一致',
    value: attr.checked ? `${attr.issues.length}` : '—',
    text: !attr.checked ? '没有原文切片，无法比对归属'
      : (attr.issues.length
        ? `${attr.issues.length} 题的原文题号与草稿题号对不上`
        : `${attr.checked} 题的原文题号与草稿一致`),
    hint: attr.issues.length ? `第 ${attr.issues.slice(0, 8).map((x) => x.no).join('、')}${attr.issues.length > 8 ? '…' : ''} 题可能串到了别题的解析` : '',
    level: !attr.checked ? 'na' : (attr.issues.length === 0 ? 'ok' : (attr.issues.length <= 2 ? 'warn' : 'bad')),
  });

  const cov = coverage;
  rows.push({
    key: 'coverage',
    label: '漏读文字',
    value: cov?.checked ? `${cov.uncovered?.length ?? 0}` : '—',
    text: !cov?.checked ? '没有行数据，无法核对'
      : (cov.uncovered?.length ? `原文 ${cov.total} 行，${cov.covered} 行进了题` : `原文 ${cov.total} 行全部进了题`),
    hint: cov?.uncovered?.length ? coverageLine(cov) : '',
    level: !cov?.checked ? 'na' : (!cov.uncovered?.length ? 'ok' : (cov.uncovered.length <= 2 ? 'warn' : 'bad')),
  });

  const order = ['bad', 'warn', 'ok', 'na'];
  const level = order[Math.min(...rows.map((r) => order.indexOf(r.level)))];

  return {
    level,
    rows,
    numbers: {
      count,
      sourceNos,
      countGap,
      countBasis: realCounting ? 'source-lines' : 'row-nos',
      neverCut,
      missing,
      formula: { checked: Boolean(m), total: m?.total ?? math?.total ?? 0, ok: m?.ok ?? 0, rate: m?.rate ?? null },
      images: { ...imgs, rate: imgs.read ? pct(imgs.bound / imgs.read) : null },
      duplicate: { removed: duplicatesRemoved, rate: dupRate },
      empty,
      objects: oa ? { total: oa.total, bound: oa.bound, lost, unclaimed: oa.unclaimed ?? [], orphans: oa.orphans ?? [] } : null,
      attribution: attr.checked ? { checked: attr.checked, issues: attr.issues } : null,
      coverage: cov?.checked ? { total: cov.total, covered: cov.covered, uncovered: cov.uncovered ?? [] } : null,
    },
  };
}

/** 报告里最该说的一两句（给 warnings / toast 用；没问题就返回空数组） */
export function reportWarnings(report) {
  const out = [];
  if (!report) return out;
  const n = report.numbers;
  if (n.formula.checked && n.formula.total && n.formula.rate < TARGETS.formulaRender) {
    out.push(`有 ${n.formula.total - n.formula.ok} 处公式渲染不出来（校对页会标出具体题）`);
  }
  if (n.images.read && n.images.bound < n.images.read) {
    out.push(`有 ${n.images.read - n.images.bound} 张图没挂到题上`);
  }
  if (n.objects && n.objects.lost > 0) {
    out.push(`有 ${n.objects.lost} 个图/公式对象压根没进题（校对页看不到，要回原卷补）`);
  }
  if (n.coverage?.uncovered?.length) {
    out.push(`有 ${n.coverage.uncovered.length} 行原文没进任何题，可能有题没切开`);
  }
  if (n.attribution?.issues?.length) {
    out.push(`有 ${n.attribution.issues.length} 题的原文题号和草稿题号对不上，解析可能串到了别题（校对页会标出）`);
  }
  return out;
}
