// 题库检索（智能助理 / 题库列表 / 盘点的统一检索通道）
// 架构与取舍见 docs/检索方案.md：
//   · 几十万题不能每次 getAll() 全表读；这里用 searchDoc 表的 terms multiEntry 倒排
//   · 召回一律 OR + BM25 + 覆盖度闸，宁多勿漏；查重另走 SimHash 分桶，两套阈值分开
//   · 索引文档只存轻量元数据，不存题图；搜索只回题号，详情由调用方按 id 批量取
//   · 老数据懒补、可一键重建；索引不进云同步
import * as data from '../data/index.js';
import { displaySubject } from '../subject/index.js';
import {
  SEARCH_V, normalize, tokenize, buildIndexDoc, bm25, hash32,
  extractFormulas, normalizeFormula, formulaTokens, numSkeleton, varSkeleton, simHash, hamming,
} from './text.js';

export const id = 'search';
export const label = '题库检索';
export const batch = 9;
export {
  SEARCH_V, normalize, tokenize, buildIndexDoc, bm25, hash32,
  extractFormulas, normalizeFormula, formulaTokens, numSkeleton, varSkeleton, simHash, hamming,
};

const CONCEPT_CACHE = new Map();
let rebuilding = null;
const PENDING_KEY = 'searchIndexPending';

async function readPendingItems() {
  const row = await data.get('settings', PENDING_KEY).catch(() => null);
  return Array.isArray(row?.items) ? row.items : [];
}

async function writePendingItems(items) {
  const clean = (items ?? []).filter((x) => x && x.questionId);
  const row = await data.get('settings', PENDING_KEY).catch(() => null);
  if (!clean.length && !row) return;
  await data.put('settings', { id: PENDING_KEY, items: clean, updatedAt: Date.now() });
}

/** 索引写入失败时先落一条待补记录；后续搜索/覆盖度检查会幂等重试，不能静默吞掉。 */
export async function queuePendingIndex(questionId, action = 'upsert', reason = '') {
  if (!questionId) return [];
  const items = await readPendingItems();
  const next = items.filter((x) => String(x.questionId) !== String(questionId));
  next.push({
    questionId: String(questionId),
    action: action === 'remove' ? 'remove' : 'upsert',
    reason: String(reason ?? '').slice(0, 300),
    at: Date.now(),
    attempts: 0,
  });
  await writePendingItems(next);
  return next;
}

export async function pendingIndexItems() {
  return readPendingItems();
}

async function clearPendingForId(questionId) {
  const items = await readPendingItems();
  if (!items.some((x) => String(x.questionId) === String(questionId))) return;
  await writePendingItems(items.filter((x) => String(x.questionId) !== String(questionId)));
}

async function indexQuestionNow(q) {
  if (!q?.id) return null;
  const doc = buildIndexDoc(q, { conceptNames: await conceptNamesOf(q.conceptIds ?? []) });
  doc.subjectDisplay = displaySubject(q.subject ?? '');
  // 恢复题目/重建索引时必须显式清掉旧墓碑，否则 data.put 会沿用 deleted:true。
  doc.deleted = false;
  doc.deletedAt = null;
  await data.put('searchDoc', doc);
  return doc;
}

async function removeIndexNow(questionId) {
  if (!questionId) return;
  await data.put('searchDoc', { id: String(questionId), deleted: true });
}

async function conceptNamesOf(ids = []) {
  const out = [];
  for (const cid of [...new Set(ids.map(String))]) {
    if (!CONCEPT_CACHE.has(cid)) {
      const c = await data.get('concept', cid).catch(() => null);
      CONCEPT_CACHE.set(cid, String(c?.name ?? ''));
    }
    const n = CONCEPT_CACHE.get(cid);
    if (n) out.push(n);
  }
  return out;
}

/* ---------------- 写入：增量维护 ---------------- */

/** 入库/改题时调用：写一条轻量索引文档（同一题目 id）；失败会记录待补再抛出，不静默丢索引。 */
export async function indexQuestion(q) {
  if (!q?.id) return null;
  try {
    const doc = await indexQuestionNow(q);
    await clearPendingForId(q.id).catch(() => {});
    return doc;
  } catch (error) {
    await queuePendingIndex(q.id, 'upsert', error?.message ?? String(error)).catch(() => {});
    throw error;
  }
}

/** 删除题目时把索引标为已删（不物理删，避免覆盖度自检被反复触发）；失败记录待补再抛出。 */
export async function removeIndex(questionId) {
  if (!questionId) return;
  try {
    await removeIndexNow(questionId);
    await clearPendingForId(questionId).catch(() => {});
  } catch (error) {
    await queuePendingIndex(questionId, 'remove', error?.message ?? String(error)).catch(() => {});
    throw error;
  }
}

/** 幂等重试所有待补索引；返回修复数、剩余数以及失败明细（含题目 ID 与原因）。 */
export async function flushPendingIndex() {
  const items = await readPendingItems();
  if (!items.length) return { repaired: 0, remaining: 0, failed: [] };
  let repaired = 0;
  const remaining = [];
  const failed = [];
  for (const item of items) {
    try {
      if (item.action === 'remove') {
        await removeIndexNow(item.questionId);
      } else {
        const q = await data.get('question', item.questionId).catch(() => null);
        if (q && !q.deleted) await indexQuestionNow(q);
        else await removeIndexNow(item.questionId);
      }
      repaired += 1;
    } catch (error) {
      const next = {
        ...item,
        attempts: Number(item.attempts || 0) + 1,
        lastError: String(error?.message ?? error).slice(0, 300),
        lastAttemptAt: Date.now(),
      };
      remaining.push(next);
      failed.push(next);
    }
  }
  await writePendingItems(remaining).catch(() => {});
  return { repaired, remaining: remaining.length, failed };
}

/** 建索引文档（纯计算部分可交给 Worker，浏览器里不卡主线程） */
async function buildDocs(rows) {
  const ids = [...new Set(rows.flatMap((q) => (q.conceptIds ?? []).map(String)))];
  const nameById = {};
  for (const cid of ids) {
    if (!CONCEPT_CACHE.has(cid)) {
      const c = await data.get('concept', cid).catch(() => null);
      CONCEPT_CACHE.set(cid, String(c?.name ?? ''));
    }
    nameById[cid] = CONCEPT_CACHE.get(cid);
  }
  const jobs = rows.map((q) => ({ q, conceptNames: (q.conceptIds ?? []).map((c) => nameById[String(c)]).filter(Boolean) }));
  if (typeof Worker === 'undefined') return jobs.map((j) => buildIndexDoc(j.q, j));
  try {
    return await runWorker(jobs);
  } catch {
    return jobs.map((j) => buildIndexDoc(j.q, j));   // Worker 不可用时降级，绝不中断重建
  }
}

function runWorker(jobs) {
  return new Promise((resolve, reject) => {
    let w;
    try {
      w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    } catch (e) { reject(e); return; }
    const timer = setTimeout(() => { w.terminate(); reject(new Error('索引 Worker 超时')); }, 30000);
    w.onmessage = (e) => {
      clearTimeout(timer);
      w.terminate();
      if (e.data?.ok) resolve(e.data.docs);
      else reject(new Error(e.data?.error || '索引 Worker 失败'));
    };
    w.onerror = (e) => { clearTimeout(timer); w.terminate(); reject(new Error(e.message || '索引 Worker 出错')); };
    w.postMessage({ jobs });
  });
}

/** 覆盖度自检：先重试待补队列，再在题目数 > 索引数（旁路写入/导入/同步）时补齐。 */
export async function ensureCoverage() {
  if (rebuilding) return rebuilding;
  const flush = await flushPendingIndex().catch((error) => ({
    repaired: 0, remaining: -1, failed: [{ questionId: '', reason: String(error?.message ?? error) }],
  }));
  const [qn, sn] = await Promise.all([data.countRows('question'), data.countRows('searchDoc')]);
  if (qn === null || sn === null) return { ok: flush.remaining === 0, missing: 0, pending: flush.remaining, flush };
  if (qn > Math.max(0, sn)) {
    rebuilding = rebuildIndex().finally(() => { rebuilding = null; });
    return rebuilding;
  }
  if (flush.remaining !== 0) {
    return { ok: false, missing: 0, pending: flush.remaining, flush };
  }
  return { ok: true, missing: 0, pending: 0, flush };
}

/** 全量重建（诊断页按钮 / 覆盖度自检用）：分批读、分批写，标掉已不存在题目的旧索引，不进启动流程 */
export async function rebuildIndex({ chunk = 400, onProgress = null } = {}) {
  CONCEPT_CACHE.clear();
  const questions = [];
  let offset = 0;
  for (;;) {
    const rows = await data.scan('question', { index: 'updatedAt', desc: true, offset, limit: chunk });
    if (!rows.length) break;
    questions.push(...rows);
    offset += rows.length;
    if (rows.length < chunk) break;
  }
  // 清掉已删除/已不存在的可见题目的残留索引，避免覆盖度计数正常但搜索结果指向旧题。
  const alive = new Set(questions.map((q) => String(q.id)));
  const docs = [];
  let docOffset = 0;
  for (;;) {
    const rows = await data.scan('searchDoc', { index: 'updatedAt', desc: true, offset: docOffset, limit: chunk });
    if (!rows.length) break;
    docs.push(...rows);
    docOffset += rows.length;
    if (rows.length < chunk) break;
  }
  for (const old of docs) {
    if (old && !old.deleted && !alive.has(String(old.id))) {
      await data.put('searchDoc', { id: old.id, deleted: true });
    }
  }
  let done = 0;
  for (let i = 0; i < questions.length; i += chunk) {
    const rows = questions.slice(i, i + chunk);
    const built = await buildDocs(rows);
    const byId = new Map(built.map((d) => [d.id, d]));
    for (const q of rows) {
      const d = byId.get(String(q.id));
      if (d) await data.put('searchDoc', { ...d, deleted: false, deletedAt: null });
    }
    done += rows.length;
    onProgress?.({ done });
  }
  await writePendingItems([]).catch(() => {});
  return { ok: true, total: done };
}

/* ---------------- 查询：四步漏斗 ---------------- */

/** 结构化粗筛（只做「等值/包含」字段，保证候选是结果的超集，最终过滤仍由调用方复核） */
export function matchesDocFilters(doc, f = {}) {
  if (!doc || doc.deleted) return false;
  if (!f.includeRetired && doc.stage === 'retired') return false;
  if (f.type && doc.type !== f.type) return false;
  if (f.difficulty && doc.difficulty !== f.difficulty) return false;
  if (f.grade && doc.grade !== f.grade) return false;
  if (f.source && doc.source !== f.source) return false;
  if (f.batchId && doc.batchId !== f.batchId) return false;
  if (f.tag && !(doc.tags ?? []).includes(f.tag)) return false;
  if (f.chapterPath && doc.chapterPath !== f.chapterPath && !String(doc.chapterPath).startsWith(f.chapterPath + ' / ')) return false;
  if (f.conceptId || (Array.isArray(f.conceptIds) && f.conceptIds.length)) {
    const wanted = Array.isArray(f.conceptIds) && f.conceptIds.length ? f.conceptIds : [f.conceptId];
    if (!(doc.conceptIds ?? []).some((c) => wanted.includes(c))) return false;
  }
  if (f.conceptSource) {
    const has = (doc.conceptIds ?? []).length > 0;
    if (f.conceptSource === 'none' && has) return false;
    if (f.conceptSource === 'auto' && doc.conceptSource !== 'auto') return false;
    if (f.conceptSource === 'verified' && doc.conceptSource !== 'verified') return false;
    if (f.conceptSource === 'manual' && (!has || doc.conceptSource)) return false;
  }
  // 学科、归属、可见性这几项**不做粗筛**（老数据可能没这些字段，粗筛会漏题），
  // 留给 bank.list 在题目全文上做最终过滤；这里只保证候选是结果的超集。
  return true;
}

/**
 * 候选索引文档（超集）。倒排查询本身已返回整行文档，**不再按 id 取第二遍**。
 * 中文高频字串（如「函数」）会把候选拉到接近全库：记录命中词数、按命中数截断，
 * 并对超高频词降权跳过（保留至少一个词，绝不返回空）。
 * 返回 null = 索引不可用/关键词无有效词，调用方应退回全量路径（保证零漏题）。
 */
export async function candidateDocs({ keyword = '', filters = {}, limit = 100000, maxCandidates = 2000 } = {}) {
  const coverage = await ensureCoverage();
  if (coverage && coverage.ok === false) {
    const error = new Error('搜索索引仍有未同步记录，请先重试索引重建');
    error.code = 'E_SEARCH_INDEX_PENDING';
    error.pending = coverage.pending;
    throw error;
  }
  const k = normalize(keyword);
  const terms = k ? tokenize(keyword) : [];
  if (!terms.length && !/[\\^_{}]/.test(String(keyword ?? ''))) return null;  // 无有效检索词（空关键词/纯标点）：退回全量路径，零漏题
  const sn = await data.countRows('searchDoc').catch(() => null);
  if (sn === 0 || sn === null) return null;            // 没索引就别假装快

  let docs;
  if (terms.length || /[\\^_{}]/.test(String(keyword ?? ''))) {
    // 索引读取失败不再悄悄当成空结果；交给调用方退回完整题库路径，避免漏题却看似正常。
    const perTerm = await Promise.all(terms.map((t) => data.byIndex('searchDoc', 'terms', t, limit)));
    // 高频词（命中超过全库 35%）在有多个词时跳过：BM25 的 idf 本来也会把它们压到近 0
    const highFreq = new Set();
    if (terms.length > 1 && sn > 20) {
      perTerm.forEach((list, i) => { if ((list?.length ?? 0) > sn * 0.35) highFreq.add(terms[i]); });
      if (highFreq.size === terms.length) highFreq.delete(terms[0]);   // 至少留一个词
    }
    const hits = new Map();
    perTerm.forEach((list, i) => {
      if (highFreq.has(terms[i])) return;
      for (const d of list ?? []) {
        if (!d?.id) continue;
        const rec = hits.get(d.id) ?? { doc: d, hits: 0 };
        rec.hits += 1;
        rec.doc = d;
        hits.set(d.id, rec);
      }
    });
    // 公式通道：搜 x^2 / \frac 时按规范化公式直接命中，换写法的题也能找到
    const fs = extractFormulas(keyword);
    if (!fs.length && /\\[a-z]+|\^|_/.test(String(keyword ?? ''))) fs.push(String(keyword));
    for (const f of fs) {
      const canon = normalizeFormula(f);
      if (!canon) continue;
      const extra = [
        ...(await data.byIndex('searchDoc', 'formulas', canon, limit)),
      ];
      // 子公式：搜 x^2 也能命中题干里的 x^{2}-4=0
      for (const tok of formulaTokens(canon)) {
        extra.push(...(await data.byIndex('searchDoc', 'formulaTokens', tok, limit)));
      }
      for (const d of extra) {
        if (!d?.id) continue;
        const rec = hits.get(d.id) ?? { doc: d, hits: 0 };
        rec.hits += 1;
        rec.doc = d;
        hits.set(d.id, rec);
      }
    }
    docs = [...hits.values()]
      .sort((a, b) => b.hits - a.hits || (b.doc.updatedAt ?? 0) - (a.doc.updatedAt ?? 0))
      .slice(0, Math.max(1, maxCandidates))
      .map((r) => r.doc);
  } else {
    docs = await data.scan('searchDoc', { index: 'updatedAt', desc: true, offset: 0, limit: Math.min(limit, maxCandidates) });
  }
  docs = docs.filter((d) => d && !d.deleted && d.v === SEARCH_V);
  docs = docs.filter((d) => matchesDocFilters(d, filters));
  return docs;
}

/** 候选题号（兼容调用方）；bank.list 传大 limit 时不截断，保证与老算法逐条一致 */
export async function candidateIds({ keyword = '', filters = {}, limit = 100000, maxCandidates = 100000 } = {}) {
  const docs = await candidateDocs({ keyword, filters, limit, maxCandidates });
  return docs === null ? null : docs.map((d) => d.id);
}

/**
 * 打分排序（纯函数）：BM25 + 字段权重已在 tf 里、覆盖度加成、整句命中加成。
 * 覆盖度分母只算「索引里真实存在的词」，跨词伪 bigram 不拉低分数（中文实测结论）。
 */
export function scoreDocs(docs, keyword, { k1 = 1.4, b = 0.72 } = {}) {
  const k = normalize(keyword);
  const terms = tokenize(keyword);
  const N = Math.max(1, docs.length);
  const avgdl = docs.reduce((s, d) => s + (d.docLen ?? 1), 0) / N;
  const df = new Map(terms.map((t) => [t, 0]));
  for (const d of docs) for (const t of terms) if ((d.tf ?? {})[t] > 0) df.set(t, df.get(t) + 1);
  const existing = terms.filter((t) => (df.get(t) ?? 0) > 0);
  const denom = Math.max(1, existing.length);
  const out = [];
  for (const d of docs) {
    let score = 0;
    let hits = 0;
    for (const t of terms) {
      const tf = (d.tf ?? {})[t] ?? 0;
      if (!tf) continue;
      hits += 1;
      score += bm25(tf, df.get(t) ?? 0, N, d.docLen ?? 1, avgdl, { k1, b });
    }
    const coverage = hits / denom;
    score *= 1 + 0.35 * Math.max(0, hits - 1);       // 命中词覆盖度加成
    if (k && (d.fields?.stem?.includes(k) || d.fields?.tags?.includes(k))) score += 2;  // 整句命中加权
    // 公式/数字骨架命中：换数字的变式题排在前面，但绝不因此判成「重复」
    if (k && d.numSkeleton && d.numSkeleton === numSkeleton(k)) score += 1.5;
    out.push({ id: d.id, score, coverage, doc: d });
  }
  out.sort((a, b) => b.score - a.score || (b.doc.updatedAt ?? 0) - (a.doc.updatedAt ?? 0));
  return out;
}

/**
 * 结果折叠（纯函数）：同一 SimHash 簇（汉明 ≤ 3）且数字骨架相同的题只留分数最高的，
 * 把被折叠的数量挂在 dropped 上。只影响展示，不改数据、不删题。
 */
export function foldDuplicates(ranked = [], { maxDistance = 3 } = {}) {
  const kept = [];
  let dropped = 0;
  for (const r of ranked) {
    const hit = kept.find((k) => k.doc?.simhash && r.doc?.simhash
      && hamming(k.doc.simhash, r.doc.simhash) <= maxDistance
      && k.doc.numSkeleton === r.doc.numSkeleton);
    if (hit) { dropped += 1; hit.folded = (hit.folded ?? 0) + 1; }
    else kept.push({ ...r });
  }
  return { rows: kept, dropped };
}

/** 完整检索：返回题号 + 分数 + 总数；调用方按 ids 批量取详情 */
export async function search({ keyword = '', filters = {}, limit = 50, offset = 0, maxCandidates = 2000 } = {}) {
  const docs = await candidateDocs({ keyword, filters, maxCandidates });
  if (docs === null) return { ids: null, scores: [], total: 0, degraded: true };
  if (!normalize(keyword)) {
    return { ids: docs.slice(offset, offset + limit).map((d) => d.id), scores: [], total: docs.length, degraded: false };
  }
  const ranked = scoreDocs(docs, keyword);
  const folded = foldDuplicates(ranked);
  return {
    ids: folded.rows.slice(offset, offset + limit).map((r) => r.id),
    scores: folded.rows.slice(offset, offset + limit),
    total: folded.rows.length,
    dropped: folded.dropped,
    degraded: false,
  };
}

/** 全部索引文档（游标扫描，仅轻量元数据）：盘点/统计替代 getAll(question) */
export async function allDocs({ limit = 100000 } = {}) {
  await ensureCoverage().catch(() => null);
  const docs = await data.scan('searchDoc', { index: 'updatedAt', desc: true, offset: 0, limit });
  return docs.filter((d) => d && !d.deleted && d.v === SEARCH_V);
}

export function describe() { return { id, label, batch, implemented: true, version: SEARCH_V }; }
