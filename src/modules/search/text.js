// 检索层 · 纯函数：规范化 / 分词 / 公式骨架 / SimHash
// 这里不 import 任何模块（尤其不 import bank），避免 bank ↔ search 循环依赖。
// 规则参考中文 BM25 实测：二字词 bigram 为主、单字仅用于单字查询；
// 召回一律 OR、覆盖度分母只算索引里真实存在的词（见 index.js）。
export const SEARCH_V = 2;

const STOP = new Set([
  '怎么', '如何', '什么', '给我', '帮我', '一下', '哪些', '可以', '请帮', '老师',
  '道题', '这题', '该题', '还有', '以及', '关于', '讲讲', '么讲', '么出', '想问',
  '请给', '几道', '那些', '这个', '那个', '能不能', '需不', '需要', '的题', '题目',
]);

/** 全半角 / 标点 / 常见 LaTeX 写法抹平（与 bank.normalize 口径一致，独立实现避免循环依赖） */
export function normalize(text) {
  return String(text ?? '')
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[²³]/g, (c) => (c === '²' ? '2' : '3'))
    .replace(/[\^$]/g, '')
    .replace(/\\left|\\right|\\,|\\;|\\!|\\quad|\\qquad/g, '')
    .replace(/\s+/g, '')
    .replace(/[，。；：、！？（）【】《》""''．,.;:!?()[\]{}"'`]/g, '')
    .toLowerCase();
}

/**
 * 分词（纯函数）：中文二字词窗口 + 三字词首，英文/数字连续串；
 * 单字只在「查询只有一个汉字」或 forIndex 时补（用于兜底，权重低）。
 * 查询侧过滤虚词 bigram；索引侧不过滤（题干里出现「怎么」也是有效字串）。
 */
export function tokenize(text, { forIndex = false } = {}) {
  const k = normalize(text);
  if (!k) return [];
  const out = [];
  for (const seg of k.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    if (seg.length === 1) { out.push(seg); continue; }
    for (let i = 0; i + 1 < seg.length; i += 1) {
      const t = seg.slice(i, i + 2);
      if (forIndex || !STOP.has(t)) out.push(t);
    }
    if (seg.length >= 3) out.push(seg.slice(0, 3));
    if (forIndex) for (const ch of seg) out.push(ch);   // 单字兜底，只进索引
  }
  for (const seg of k.match(/[a-z0-9+\-=]{2,}/g) ?? []) out.push(seg);
  return [...new Set(out)].slice(0, 400);
}

/** 抽公式：支持 $…$ / $$…$$ / \(…\) / \[…\] */
export function extractFormulas(text) {
  const src = String(text ?? '');
  const out = [];
  const re = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$/g;
  let m;
  while ((m = re.exec(src))) {
    const f = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (f) out.push(f);
  }
  return out;
}

/** 公式归一：等价写法收拢，方便「搜 x^2 找到 x^{2}」 */
export function normalizeFormula(f) {
  return String(f ?? '')
    .replace(/\\dfrac|\\tfrac/g, '\\frac')
    .replace(/\\geqslant|\\ge\b/g, '\\geq')
    .replace(/\\leqslant|\\le\b/g, '\\leq')
    .replace(/\\left|\\right|\\,|\\;|\\!|\\quad|\\qquad|\\displaystyle/g, '')
    .replace(/([a-zA-Z0-9])\^\{([^{}]+)\}/g, '$1^$2')
    .replace(/_\{([^{}]+)\}/g, '_$1')
    .replace(/\\cdot/g, '*')
    .replace(/\\times/g, '*')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** 数字骨架：把具体数字换成 # —— 换数字的变式题骨架相同，但不等于重复题 */
export function numSkeleton(text) {
  return normalize(text).replace(/\d+(\.\d+)?/g, '#');
}

/** 变量骨架：公式里单字母变量统一成 v，数字保留（与 numSkeleton 互补） */
export function varSkeleton(text) {
  return String(text ?? '').replace(/\b[a-zA-Z]\b/g, 'v').replace(/\s+/g, '').toLowerCase();
}

/** 子公式切分：把 x^2-4=0 拆成 x^2 / 4 / 0，搜一个片段也能召回整道题 */
export function formulaTokens(f) {
  return String(f ?? '')
    .split(/[+\-=*/()<>,\s|]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2);
}

/** FNV-1a 32 位，够用来做「公式集合」指纹 */
export function hash32(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * SimHash 64 位（纯函数）：bigram 加权位累加，返回十六进制串与 4 个 16 位桶。
 * 只作「查重分桶候选」的召回信号，绝不单独用来判重/删题。
 */
export function simHash(text) {
  const toks = tokenize(text, { forIndex: true });
  const bits = new Array(64).fill(0);
  for (const t of toks) {
    let h = 2166136261;
    for (let i = 0; i < t.length; i += 1) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    let v = BigInt(h);
    for (let b = 0; b < 64; b += 1) {
      bits[b] += (v & 1n) === 1n ? 1 : -1;
      v >>= 1n;
      if (v === 0n) v = BigInt(0x9e3779b97f4a7c15n);
    }
  }
  let out = 0n;
  for (let b = 0; b < 64; b += 1) if (bits[b] > 0) out |= (1n << BigInt(b));
  const hex = out.toString(16).padStart(16, '0');
  const buckets = [0, 1, 2, 3].map((i) => hex.slice(i * 4, i * 4 + 4));
  return { hex, buckets };
}

/** 汉明距离（两个 SimHash 十六进制串）：按半字节查表，比 BigInt 逐位快一个量级 */
const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
export function hamming(a, b) {
  const x = String(a ?? '').padStart(16, '0').slice(-16);
  const y = String(b ?? '').padStart(16, '0').slice(-16);
  let n = 0;
  for (let i = 0; i < 16; i += 1) n += POP[Number.parseInt(x[i], 16) ^ Number.parseInt(y[i], 16)];
  return n;
}

/** 字段权重：知识点名 3 / 标签 2 / 题干 1 / 答案解析 0.5（调研结论） */
export const FIELD_BOOST = { concepts: 3, tags: 2, stem: 1, answer: 0.5, solution: 0.5 };

/**
 * 由题目构造索引文档（纯函数）。
 * 索引文档刻意**不存题图 / 完整解析**，只有元数据 + 词频，体积远小于题目本体。
 */
export function buildIndexDoc(q = {}, { conceptNames = [] } = {}) {
  const stem = String(q.stem ?? '');
  const parts = Array.isArray(q.parts) ? q.parts : [];
  const answer = String(parts[0]?.answer ?? q.answer ?? '');
  const solution = String(parts[0]?.solution ?? q.solution ?? '');
  const tags = (q.tags ?? []).map(String);
  const concepts = (conceptNames ?? []).map(String);
  const fields = {
    stem: normalize(stem),
    tags: normalize(tags.join(',')),
    concepts: normalize(concepts.join(',')),
    answer: normalize(answer),
  };
  const tf = {};
  const add = (text, weight) => {
    for (const t of tokenize(text, { forIndex: true })) tf[t] = (tf[t] ?? 0) + weight;
  };
  add(stem, FIELD_BOOST.stem);
  add(tags.join(','), FIELD_BOOST.tags);
  add(concepts.join(','), FIELD_BOOST.concepts);
  add(answer, FIELD_BOOST.answer);
  add(solution, FIELD_BOOST.solution);
  const terms = Object.keys(tf);
  const formulas = extractFormulas(stem + '\n' + answer + '\n' + solution);
  const canonical = formulas.map(normalizeFormula);
  const sh = simHash(stem + '|' + (q.options ?? []).join('|'));
  return {
    id: String(q.id),
    v: SEARCH_V,
    terms,
    tf,
    docLen: terms.length,
    fields,
    subject: String(q.subject ?? ''),
    subjectRaw: String(q.subjectRaw ?? ''),
    type: String(q.type ?? ''),
    difficulty: String(q.difficulty ?? ''),
    grade: String(q.grade ?? ''),
    source: String(q.source ?? ''),
    batchId: String(q.batchId ?? ''),
    chapterPath: String(q.chapterPath ?? ''),
    conceptIds: (q.conceptIds ?? []).map(String),
    conceptSource: String(q.conceptSource ?? ''),
    visibility: String(q.visibility ?? ''),
    ownerId: String(q.ownerId ?? ''),
    stage: String(q.stage ?? 'active'),
    supersededBy: String(q.supersededBy ?? ''),
    createdAt: Number(q.createdAt ?? 0),
    tags,
    formulas: canonical,
    formulaTokens: [...new Set(canonical.flatMap(formulaTokens))],
    formulaHash: canonical.length ? hash32(canonical.slice().sort().join('|')) : '',
    numSkeleton: numSkeleton(stem),
    varSkeleton: varSkeleton(stem),
    simhash: sh.hex,
    buckets: sh.buckets,
    updatedAt: Number(q.updatedAt ?? Date.now()),
  };
}

/** BM25（纯函数）：k1=1.4 / b=0.72，idf 带 +1 平滑 */
export function bm25(tf, df, N, docLen, avgdl, { k1 = 1.4, b = 0.72 } = {}) {
  const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
  const denom = tf + k1 * (1 - b + b * (docLen / (avgdl || 1)));
  return idf * (tf * (k1 + 1)) / (denom || 1);
}
