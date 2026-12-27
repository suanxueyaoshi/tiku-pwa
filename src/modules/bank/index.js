// 题库 bank · 批 2
// 合同：contracts/ 待人话版；核心：增删改查 + 筛选 + 查重（三档、只提示不拦）+ 提交共享库
import * as data from '../data/index.js';
import { displaySubject, tagSubject, isSubjectId, UNCLASSIFIED_SUBJECT, ALL_SUBJECTS } from '../subject/index.js';
import * as auth from '../auth/index.js';
import * as search from '../search/index.js';
import { buildProvenance } from '../importer/provenance.js';
import { scoreDiagramHint } from '../diagram/index.js';

export const id = 'bank';
export const label = '题库';
export const batch = 2;

const DEFAULT_DEDUPE = { duplicate: 95, similar: 80, related: 60, enabled: true, blockExact: false };

function fail(code, message, extra = {}) {
  const e = new Error(message);
  e.code = code;
  Object.assign(e, extra);
  return e;
}

/** 合并多份编号清单，去重且保持顺序（恢复以完整清单为准，不看已保存的 steps） */
function uniqueIds(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    for (const id of list ?? []) {
      const k = String(id);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

/* ---------------- 归一化与相似度 ---------------- */

/** 抹平"看起来不同、其实一样"的差异：全半角、空白、标点、公式符号、上标 */
export function normalize(text) {
  return String(text ?? '')
    // 全角 ASCII（！～～ 区间）→ 半角
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    // 上标数字 → 普通数字，去掉 ^ 与 $
    .replace(/[²³]/g, (c) => (c === '²' ? '2' : '3'))
    .replace(/[\^$]/g, '')
    // LaTeX 里不影响意思的写法
    .replace(/\\left|\\right|\\,|\\;|\\!|\\quad|\\qquad/g, '')
    // 空白与标点
    .replace(/\s+/g, '')
    .replace(/[，。；：、！？（）【】《》""''．,.;:!?()[\]{}"'`]/g, '')
    .toLowerCase();
}

/* ---------------- 检索快照 ---------------- */

/**
 * 入库时把筛选要用到的归一化结果算好，跟着题目一起存。
 * 以前 list() 每翻一页都要对每道题现场 normalize 题干和标签，题过万会明显卡；
 * 现在只读这个快照。老数据（或 normalize 规则升级后）没有/版本不对就现场算一次，结果完全一致。
 */
export const SEARCH_V = 1;

export function searchSnapshot(q) {
  return {
    v: SEARCH_V,
    stem: normalize(q?.stem ?? ''),
    tags: normalize((q?.tags ?? []).join(',')),
    subject: displaySubject(q?.subject),
  };
}

/** 取这题的检索快照；没有或版本旧就现场算（不写库，纯兜底） */
function snapshotOf(row) {
  const s = row?.search;
  return s && s.v === SEARCH_V ? s : searchSnapshot(row);
}

/**
 * 科目按钮上的题量：按当前筛选口径（除科目外）一次分桶统计。
 * 复用 list 的整套过滤，不另写一套口径；不排序、不额外访问数据库。
 * ids 传入时再收窄（收藏 / 最近视图），保证按钮数字与列表一致。
 *
 * 2026-11-21：题目进出试题篮后，题库页按「一处显示」口径展示。
 * counts 仍保留原来的全量口径（兼容其它调用方），另外返回：
 *   visible —— 题库页能看到的题（不在篮里的）
 *   cart    —— 同一批筛选条件下在篮里的题
 * 两者相加恒等于 counts，所以顶部总数不随拖拽变化。
 */
export async function subjectCounts(q = {}, ids = null) {
  const { rows } = await list({ ...q, subject: ALL_SUBJECTS, sort: '', limit: 100000, offset: 0 });
  const inCart = new Set(await cart());
  const counts = { all: rows.length, math: 0, chinese: 0, english: 0, unclassified: 0 };
  const visible = { all: 0, math: 0, chinese: 0, english: 0, unclassified: 0 };
  const cartCounts = { all: 0, math: 0, chinese: 0, english: 0, unclassified: 0 };
  for (const r of rows) {
    if (ids && !ids.has(r.id)) continue;
    const s = snapshotOf(r).subject;
    const bucket = inCart.has(r.id) ? cartCounts : visible;
    if (Object.prototype.hasOwnProperty.call(counts, s)) {
      counts[s]++;
      bucket[s]++;
      bucket.all++;
    }
  }
  if (ids) {
    counts.all = counts.math + counts.chinese + counts.english + counts.unclassified;
    visible.all = visible.math + visible.chinese + visible.english + visible.unclassified;
    cartCounts.all = cartCounts.math + cartCounts.chinese + cartCounts.english + cartCounts.unclassified;
  }
  return { ...counts, visible, cart: cartCounts };
}

/**
 * 给历史上绕过 bank.save() 直接写库的题补快照（导入数据包、共享、云同步下来的都算）。
 * 只加 search 字段，不动题干/答案；会 rev+1 并触发一次同步，按需手动跑，不要放进启动流程。
 */
export async function backfillSearchSnapshots({ limit = 5000 } = {}) {
  const { rows } = await data.list('question', { limit });
  let updated = 0;
  for (const r of rows) {
    if (r.search?.v === SEARCH_V) continue;
    await data.put('question', { id: r.id, search: searchSnapshot(r) });
    updated += 1;
  }
  return { scanned: rows.length, updated };
}

function bigrams(s) {
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  if (s.length === 1) set.add(s);
  return set;
}

/** Dice 相似度（0~100）。就是旧版 diceSim 那套，不需要 AI、不花钱 */
export function dice(a, b) {
  const x = bigrams(normalize(a));
  const y = bigrams(normalize(b));
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const g of x) if (y.has(g)) inter++;
  return Math.round((2 * inter) / (x.size + y.size) * 100);
}

/* ---------------- 查重 ---------------- */

/** 只有题干+选项的去重键（打分用，保持既有阈值语义） */
function stemKey(q) {
  return `${q?.stem ?? ''}|${(q?.options ?? []).join('|')}`;
}

/**
 * P1：查重键纳入学科。同一道「1+1」在数学和语文里不该算重复。
 * 注意这是**比对键**，不是写入字段；subject 用严格归一化，老数据按显示层兜底。
 */
export function dedupeKey(q) {
  return `${displaySubject(q?.subject)}|${stemKey(q)}`;
}

/**
 * 跨学科不比对（docs/03）。只有两边都是「明确的已注册科目」且不同才排除；
 * 空值、未分类、原判定值都算"还不知道是哪科"，仍参与比对（查重宁可多提示）。
 */
export function sameSubject(a, b) {
  const known = (v) => isSubjectId(v) && v !== UNCLASSIFIED_SUBJECT;
  const sa = a?.subject; const sb = b?.subject;
  if (!known(sa) || !known(sb)) return true;
  return sa === sb;
}

export async function dedupeSettings() {
  const row = await data.get('settings', 'dedupe').catch(() => null);
  return { ...DEFAULT_DEDUPE, ...(row?.value ?? {}) };
}

/**
 * 三档判定：≥95 完全重复 / 80~95 高度相似 / 60~80 疑似同源。
 * 只提示，不拦（除非把 blockExact 打开）。
 */
/**
 * 查重候选必须完整：分页读取当前用户能看到的全部题目；读不完整就明确报错，
 * 绝不把「只查了前 5000 道」包装成完整查重结果。
 */
async function allQuestionsForDedupe() {
  const out = [];
  const chunk = 5000;
  let offset = 0;
  let total = null;
  try {
    for (;;) {
      const page = await data.list('question', { limit: chunk, offset, order: 'updatedAt', desc: false });
      total = Number(page.total) || 0;
      out.push(...(page.rows ?? []));
      if (!page.rows?.length) break;
      offset += page.rows.length;
      if (out.length >= total) break;
      if (out.length > 1000000) break;
    }
  } catch (error) {
    throw fail('E_DEDUPE_INCOMPLETE', `读取完整题库时失败，无法完成查重：${error?.message ?? error}`, { cause: error });
  }
  if (total === null || out.length < total) {
    throw fail('E_DEDUPE_INCOMPLETE', `题库共 ${total ?? '未知'} 道题，本次只完整读取 ${out.length} 道，无法完成查重`);
  }
  return out;
}

export async function similarityCheck(draft, { limit = 3 } = {}) {
  const cfg = await dedupeSettings();
  if (!cfg.enabled) return { enabled: false, level: 'none', matches: [], complete: true };

  const mine = stemKey(draft);
  // 大题库：先用 SimHash 四段分桶取候选，避免每次入库都全表两两比（O(N) → O(桶)）。
  // 索引不可用 / 待补 / 桶被截断 / 桶里没候选时，退回完整分页读取题库；
  // 读取不完整必须抛出 E_DEDUPE_INCOMPLETE，不能只有前 5000 道还报完整。
  let candidates = null;
  let mode = 'index';
  let indexFallback = false;
  try {
    const coverage = await search.ensureCoverage();
    if (coverage && coverage.ok === false) throw new Error('搜索索引仍有待补记录');
    const sh = search.simHash(mine);
    const lists = await Promise.all(sh.buckets.map((b) => data.byIndex('searchDoc', 'buckets', b, 100000)));
    if (lists.some((list) => (list?.length ?? 0) >= 100000)) throw new Error('查重分桶结果被截断');
    const ids = new Set();
    for (const list of lists) for (const d of list ?? []) if (d?.id && !d.deleted) ids.add(String(d.id));
    candidates = ids.size ? await data.getMany('question', [...ids]) : [];
  } catch {
    candidates = null;
    indexFallback = true;
  }
  if (!candidates || !candidates.length) {
    candidates = await allQuestionsForDedupe();
    mode = indexFallback ? 'full-fallback' : 'full';
  }

  const scored = candidates
    .filter((q) => q && q.id !== draft.id && !q.deleted && sameSubject(draft, q))
    .map((q) => ({ q, score: dice(mine, stemKey(q)) }))
    .filter((x) => x.score >= cfg.related)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => ({ id: x.q.id, stem: x.q.stem, score: x.score }));

  const top = scored[0]?.score ?? 0;
  const level = top >= cfg.duplicate ? 'duplicate' : top >= cfg.similar ? 'similar' : top >= cfg.related ? 'related' : 'none';
  return { enabled: true, level, matches: scored, settings: cfg, complete: true, mode, scanned: candidates.length };
}

/** 公共题库内部去重：两两比较，返回重复对（最多 80 对，最多扫 300 道，避免卡死） */
export async function publicDuplicates({ threshold = 80, limit = 80, maxRows = 300 } = {}) {
  const { rows } = await data.list('question', { limit: 5000 });
  const pub = rows
    .filter((q) => q.visibility === 'school' && !q.supersededBy)
    .slice(0, maxRows)
    .map((q) => ({ q, key: dedupeKey(q) }));
  const pairs = [];
  for (let i = 0; i < pub.length; i++) {
    for (let j = i + 1; j < pub.length; j++) {
      const score = dice(pub[i].key, pub[j].key);
      if (score >= threshold) {
        pairs.push({
          score,
          a: { id: pub[i].q.id, no: pub[i].q.no ?? '', stem: pub[i].q.stem ?? '', ownerId: pub[i].q.ownerId ?? '' },
          b: { id: pub[j].q.id, no: pub[j].q.no ?? '', stem: pub[j].q.stem ?? '', ownerId: pub[j].q.ownerId ?? '' },
        });
      }
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  return { pairs: pairs.slice(0, limit), scanned: pub.length, maxRows };
}

/** 我的题库内部去重：只比较当前登录老师自己的题 */
export async function myDuplicates({ threshold = 80, limit = 80, maxRows = 500 } = {}) {
  const me = await auth.session();
  if (!me) return { pairs: [], scanned: 0 };
  const { rows } = await data.list('question', { limit: 5000 });
  const own = rows
    .filter((q) => q.ownerId === me.user.id && (q.stage ?? 'active') !== 'retired')
    .slice(0, maxRows)
    .map((q) => ({ q, key: dedupeKey(q) }));
  const pairs = [];
  for (let i = 0; i < own.length; i++) {
    for (let j = i + 1; j < own.length; j++) {
      const score = dice(own[i].key, own[j].key);
      if (score >= threshold) {
        pairs.push({
          score,
          a: { id: own[i].q.id, no: own[i].q.no ?? '', stem: own[i].q.stem ?? '', ownerId: own[i].q.ownerId ?? '' },
          b: { id: own[j].q.id, no: own[j].q.no ?? '', stem: own[j].q.stem ?? '', ownerId: own[j].q.ownerId ?? '' },
        });
      }
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  return { pairs: pairs.slice(0, limit), scanned: own.length };
}

/* ---------------- 读写 ---------------- */

/**
 * 真题判定（真题归档视图用）。
 * 坑：source 是分裂的——手工录入存枚举「真题」，OCR 导入却存「2025·全国Ⅱ卷」这类自由文本，
 * 且模拟/质检卷也可能带年份。所以不能只认字面「真题」，以新标签 examType 为主判据：
 *   ① 标了春考/夏考 → 一定是真题；
 *   ② source 字面「真题」 → 是真题；
 *   ③ source 带卷别/年份样式，但不含模拟/质检等泄题词 → 视为真题。
 */
export function isRealExamQuestion(r = {}) {
  if ((r.examType ?? '').trim()) return true;
  const src = String(r.source ?? '').trim();
  if (src === '真题') return true;
  if (!src) return false;
  // 明确是模拟/练习性质的，哪怕带年份也不算真题
  if (/(模拟|质检|调研|诊断|期末|期中|联考|适应性|预测|冲刺|押题)/.test(src)) return false;
  // 高考卷样式：年份·XX卷 / 全国甲卷 / 北京卷 / 新课标Ⅰ卷…
  return /((20\d{2})\s*[·•.\-]?)?(全国|北京|上海|天津|浙江|江苏|山东|广东|湖南|湖北|河北|福建|辽宁|重庆|四川|陕西|河南|安徽|江西|新课标|课标)/.test(src) && /卷/.test(src);
}

export async function list(q = {}) {
  const {
    keyword, difficulty, tag, type, limit = 200, offset = 0, onlyMine = false, conceptSource = '',
    grade, source, batchId, subject, includeRetired = false, conceptId = null, conceptIds = null, scope = 'all',
    chapterPath = '', types = null, difficulties = null, sources = null, conceptMode = 'any', questionNo = '',
    year = '', examType = '', region = '',
    // 题库页「一处显示」视图：默认关闭，别的页面口径不变。
    // 打开时在篮里的题不返回给列表，但仍用 cartTotal 报出「同一批筛选下在篮里几题」。
    excludeCart = false,
    sort = 'relevance',
  } = q;
  const arr = (v) => (Array.isArray(v) ? v.filter(Boolean).map(String) : (v ? [String(v)] : []));
  const inList = (value, multi, single) => {
    const m = arr(multi);
    if (m.length) return m.includes(String(value ?? ''));
    return single ? String(value ?? '') === String(single) : true;
  };
  const me = await auth.session();
  // 大题库：先由检索层用倒排/游标给出候选题号，再按 id 批量取题目全文。
  // ids === null 表示索引不可用（或关键词无有效词），退回全量读 —— 宁可慢也不漏题。
  const ids = await search.candidateIds({ keyword, filters: q, limit: 100000 }).catch(() => null);
  const rows = ids === null
    ? (await data.list('question', { limit: 100000 })).rows
    : await data.getMany('question', ids);
  const total = (await data.countRows('question').catch(() => null)) ?? rows.length;
  let out = rows;

  if (onlyMine) out = out.filter((r) => r.ownerId === me?.user?.id);
  if (scope === 'mine') out = out.filter((r) => r.ownerId === me?.user?.id);
  if (scope === 'shared') out = out.filter((r) => r.visibility === 'school');
  if (scope === 'real') out = out.filter(isRealExamQuestion);
  if (!q.includeSuperseded) out = out.filter((r) => !r.supersededBy);
  if (difficulty) out = out.filter((r) => r.difficulty === difficulty);
  if (arr(difficulties).length) out = out.filter((r) => inList(r.difficulty, difficulties));
  if (type) out = out.filter((r) => r.type === type);
  if (arr(types).length) out = out.filter((r) => inList(r.type, types));
  if (tag) out = out.filter((r) => (r.tags ?? []).includes(tag));
  if (arr(sources).length) out = out.filter((r) => inList(r.source, sources));
  if (conceptSource) {
    out = out.filter((r) => {
      const has = (r.conceptIds ?? []).length > 0;
      if (conceptSource === 'none') return !has;
      if (conceptSource === 'auto') return r.conceptSource === 'auto';
      if (conceptSource === 'verified') return r.conceptSource === 'verified';
      if (conceptSource === 'manual') return has && !r.conceptSource;
      return true;
    });
  }
  if (grade) out = out.filter((r) => (r.grade ?? '') === grade);
  if (source) out = out.filter((r) => (r.source ?? '') === source);
  // 真题三标签：等值过滤，与 grade/source 同一口径
  if (year) out = out.filter((r) => String(r.year ?? '') === String(year));
  if (examType) out = out.filter((r) => String(r.examType ?? '') === String(examType));
  if (region) out = out.filter((r) => String(r.region ?? '') === String(region));
  if (batchId) out = out.filter((r) => (r.batchId ?? '') === batchId);
  // P1：'all' / 不传 = 全部科目；也支持传数组一次看几科。
  // 老数据没有 subject 时按显示层兜底，绝不写回数据库。
  if (subject && subject !== ALL_SUBJECTS) {
    const wanted = (Array.isArray(subject) ? subject : [subject]).map(displaySubject);
    out = out.filter((r) => wanted.includes(snapshotOf(r).subject));
  }
  if (chapterPath) {
    const p = String(chapterPath);
    out = out.filter((r) => {
      const cur = String(r.chapterPath ?? '');
      return cur === p || cur.startsWith(p + ' / ');
    });
  }
  if (conceptId) {
    const wanted = Array.isArray(conceptIds) && conceptIds.length ? conceptIds : [conceptId];
    out = out.filter((r) => (r.conceptIds ?? []).some((c) => wanted.includes(c)));
  } else if (arr(conceptIds).length) {
    // 新首页的多选：支持「任一命中 / 全部命中」，不依赖旧的单个下拉
    const wanted = arr(conceptIds);
    out = out.filter((r) => {
      const have = new Set((r.conceptIds ?? []).map(String));
      return conceptMode === 'all' ? wanted.every((id) => have.has(id)) : wanted.some((id) => have.has(id));
    });
  }
  if (questionNo) {
    const n = String(questionNo).replace(/\D/g, '');
    const re = new RegExp(`^\\s*${n}\\s*[.．、）)]`);
    out = out.filter((r) => re.test(String(r.stem ?? '')) || String(r.no ?? '') === n);
  }
  // 默认不把"已停用"的题摆到选题区（旧卷子仍然引用得到）
  if (!includeRetired) out = out.filter((r) => (r.stage ?? 'active') !== 'retired');
  if (keyword) {
    const k = normalize(keyword);
    out = out.filter((r) => {
      const s = snapshotOf(r);
      return s.stem.includes(k) || s.tags.includes(k);
    });
  }

  // 排序（2026-11-15）：默认按相关度。检索层的 BM25 scoreDocs 早就写好了，
  // 以前题库页只用 candidateIds 召回 id、不排序，结果按存储顺序摆。
  // 这里拿 search() 的排序结果做「名次表」，在所有 AND 过滤完成后再排，
  // 既接上现成能力，又不会把学科/可见性过滤绕过去。
  if (sort === 'relevance' && keyword) {
    const rank = new Map();
    const ranked = await search.search({ keyword, filters: q, limit: 100000 }).catch(() => null);
    if (ranked?.ids) ranked.ids.forEach((id, i) => rank.set(id, i));
    if (rank.size) {
      out = [...out].sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER;
        const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER;
        return ra - rb;
      });
    }
  } else if (sort === 'latest') {
    out = [...out].sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0));
  } else if (sort === 'no') {
    out = [...out].sort((a, b) => (Number(a.no) || 999999) - (Number(b.no) || 999999));
  }
  // sort === 'relevance' 且无关键词：保持数据层顺序（原来的行为，零回归）

  // 试题篮互斥显示：在篮里的题从题库列表隐藏，但总数仍要算它们。
  // 放在所有筛选/排序之后做，保证 cartTotal 与 rows 用的是同一套条件。
  let cartTotal = 0;
  if (excludeCart) {
    const inCart = new Set(await cart());
    if (inCart.size) {
      cartTotal = out.reduce((n, r) => n + (inCart.has(r.id) ? 1 : 0), 0);
      out = out.filter((r) => !inCart.has(r.id));
    }
  }
  return { rows: out.slice(offset, offset + limit), total: out.length, cartTotal, all: total };
}

export async function get(id_) {
  return data.get('question', id_);
}

export function validate(q) {
  if (!q?.stem?.trim()) throw fail('E_VALIDATION', '题干不能为空');
  if (!Array.isArray(q.parts) || !q.parts.length) throw fail('E_VALIDATION', '至少要有一个小问（答案放第一问里）');
  if (!q.type) throw fail('E_VALIDATION', '要选题型');
  return true;
}

/** 修改已入库题目后同步搜索索引；失败不抛错，返回给调用方并已落待补队列。 */
async function syncQuestionIndex(id_) {
  const q = await data.get('question', id_).catch(() => null);
  if (!q) return '';
  try { await search.indexQuestion(q); return ''; }
  catch (error) { return error?.message ?? String(error); }
}

export async function save(q, { force = false, batchId = null } = {}) {
  validate(q);
  const check = await similarityCheck(q);
  if (check.level === 'duplicate' && check.settings.blockExact && !force) {
    throw fail('E_DUPLICATE', `和已有题几乎一样（${check.matches[0].score}%），确认要入库吗？`);
  }
  // P0：严格归一化。未注册科目（物理/化学/自动判定…）落「未分类」，
  // 原判定值保真写进 subjectRaw，绝不静默改成数学。
  const tag = tagSubject(q.subject);
  const subjectRaw = tag.subject === UNCLASSIFIED_SUBJECT
    ? String(q.subjectRaw ?? tag.subjectRaw ?? '')
    : '';
  const clean = {
    ...q,
    // 选择性配图：录题只打标、不生成图。老师已调过的 hint 不覆盖。
    diagramHint: q.diagramHint ?? scoreDiagramHint({ ...q, stem: q.stem.trim() }),
    stem: q.stem.trim(),
    tags: (q.tags ?? []).map((t) => String(t).trim()).filter(Boolean),
    // 规矩（docs/21）：题目有生命周期；每次导入打批次号，方便整批撤回
    stage: q.stage ?? 'active',
    batchId: q.batchId ?? batchId ?? null,
    source: q.source ?? '',
    grade: q.grade ?? '',
    // 真题元数据三标签（2026-11-17）：年份 / 考试类型(春考|夏考) / 地区。
    // 老题没有就留空，展示层 if 判断自然跳过；不做回填脚本。
    year: q.year ?? '',
    examType: q.examType ?? '',
    region: q.region ?? '',
    subject: tag.subject,
    subjectRaw,
    // P1-④：溯源四字段随题目一起落库。老题没有就补安全空值，
    // 有 change_log 的（校对改过）原样带过去，便于日后回流改进切题规则。
    ...buildProvenance(q),
  };
  // 检索快照跟着题目一起落库：题干/标签/学科都按「入库后的最终值」算，别用原始 q（可能没 trim、没归一化学科）
  const res = await data.put('question', { ...clean, search: searchSnapshot(clean) });
  // 大题库检索：题目写库后立刻增量维护索引文档；索引失败不静默吞掉：
  // search.indexQuestion 会把待补记录落盘，同时把状态返回给调用方/界面提示。
  let indexPending = false;
  let indexError = '';
  try {
    // 索引文档必须带入库后的真实归属/可见性（写入后数据层才定 ownerId），否则教师本人也搜不到自己的题。
    const stored = await data.get('question', res.id);
    await search.indexQuestion(stored ?? {
      ...clean, id: res.id,
      ownerId: data.getActor?.()?.id ?? '', visibility: clean.visibility ?? 'private',
    });
  } catch (error) {
    indexPending = true;
    indexError = error?.message ?? String(error);
  }
  return { ...res, check, indexPending, ...(indexPending ? { indexError } : {}) };
}

export async function remove(id_) {
  const r = await data.remove('question', id_);
  let indexPending = false;
  let indexError = '';
  try {
    await search.removeIndex(id_);
  } catch (error) {
    indexPending = true;
    indexError = error?.message ?? String(error);
  }
  return { ...r, indexPending, ...(indexPending ? { indexError } : {}) };
}

/** 从回收站恢复题目：恢复软删并同步重建搜索索引，索引失败记待补并明确返回。 */
export async function restore(id_) {
  const r = await data.restore('question', id_);
  let indexPending = false;
  let indexError = '';
  try {
    const q = await data.get('question', id_);
    if (q) await search.indexQuestion(q);
  } catch (error) {
    indexPending = true;
    indexError = error?.message ?? String(error);
  }
  return { ...r, indexPending, ...(indexPending ? { indexError } : {}) };
}

/** 提交到公共题库：别人能引用、不能改；原题仍归你（D33） */
/** 共享前查重：和自己以外的公共题比，排除已替代。 */
export async function checkBeforeShare(id_) {
  const q = await get(id_);
  const me = await auth.session();
  if (!me || q.ownerId !== me.user.id) throw fail('E_FORBIDDEN', '只能共享自己的题');
  const { rows } = await data.list('question', { limit: 5000 });
  const key = stemKey(q);
  const matches = rows
    .filter((x) => x.id !== q.id && x.visibility === 'school' && !x.supersededBy && sameSubject(q, x))
    .map((x) => ({ id: x.id, stem: x.stem ?? '', score: dice(key, stemKey(x)) }))
    .filter((x) => x.score >= 80)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  const level = matches[0]?.score >= 95 ? 'duplicate' : matches.length ? 'similar' : 'none';
  return { level, matches };
}

export async function shareToSchool(id_, { force = false } = {}) {
  const q = await get(id_);
  if (q.ownerId !== (await auth.session())?.user?.id) throw fail('E_FORBIDDEN', '只能共享自己的题');
  if (!force) {
    const check = await checkBeforeShare(id_);
    if (check.level !== 'none') throw fail('E_DUPLICATE_SHARE', check.level === 'duplicate' ? '公共题库里有完全重复的题' : '公共题库里有相似题', { check });
  }
  await data.put('question', { id: id_, visibility: 'school' });
  const indexError = await syncQuestionIndex(id_);
  return { ok: true, ...(indexError ? { indexPending: true, indexError } : {}) };
}

/** 复制公共题到我的题库：深拷贝，原题不动；新题归当前用户。 */
export async function copyQuestion(id_) {
  const q = await get(id_);
  const me = await auth.session();
  if (!me) throw fail('E_AUTH', '请先登录');
  if (q.ownerId !== me.user.id && q.visibility !== 'school') throw fail('E_FORBIDDEN', '只能复制公共题库的题');
  const clone = JSON.parse(JSON.stringify({
    ...q,
    id: undefined,
    ownerId: undefined,
    createdAt: undefined,
    updatedAt: undefined,
    deleted: undefined,
    deletedAt: undefined,
    rev: undefined,
    visibility: 'private',
    // 它是新题，不再属于原录题草稿；不能复制唯一恢复标记。
    proofDraftId: undefined,
    proofDraftFingerprint: undefined,
    copiedFrom: { questionId: q.id, ownerId: q.ownerId ?? '', version: q.rev ?? 1, at: Date.now() },
    lineageRootId: q.lineageRootId || q.id,
  }));
  const { id } = await data.put('question', clone);
  // 复制题也是一条新题，必须立即建立独立搜索索引；要带数据层写入后的真实归属。
  const stored = await data.get('question', id);
  let indexPending = false;
  try { await search.indexQuestion(stored ?? { ...clone, id }); }
  catch { indexPending = true; }
  const out = stored ?? await get(id);
  return indexPending ? { ...out, indexPending: true } : out;
}

export async function unshare(id_) {
  const q = await get(id_);
  if (q.ownerId !== (await auth.session())?.user?.id) throw fail('E_FORBIDDEN', '只能改自己的题');
  await data.put('question', { id: id_, visibility: 'private' });
  const indexError = await syncQuestionIndex(id_);
  return { ok: true, ...(indexError ? { indexPending: true, indexError } : {}) };
}

/** 公共题库显示共享人：只读 user 表里的名字，不暴露账号。 */
export async function ownerNames() {
  const { rows } = await data.list('user', { limit: 500 });
  return new Map(rows.map((u) => [u.id, u.name || '老师']));
}

/** 反馈公共题：重复/答案错/有更好版本。 */
export async function submitFeedback(questionId, { type = 'better', note = '', betterQuestionId = '' } = {}) {
  const me = await auth.session();
  if (!me) throw fail('E_AUTH', '请先登录');
  const q = await get(questionId);
  return data.put('questionFeedback', { questionId, type, note: String(note || '').slice(0, 1000), betterQuestionId: betterQuestionId || '', fromUserId: me.user.id, toUserId: q.ownerId ?? '', visibility: 'school' });
}

/** 作者或管理员：把旧题标记为已被新题替代；默认从题库列表隐藏，旧卷子仍能按 id 打开。 */
export async function markSuperseded(oldId, newId) {
  const me = await auth.session();
  if (!me) throw fail('E_AUTH', '请先登录');
  const q = await get(oldId);
  if (q.ownerId !== me.user.id && me.role !== 'admin') throw fail('E_FORBIDDEN', '只有作者或管理员能标记替代');
  if (!newId || newId === oldId) throw fail('E_VALIDATION', '替代题号不能为空');
  await get(newId);
  await data.put('question', { id: oldId, supersededBy: newId, supersededAt: Date.now() });
  const indexError = await syncQuestionIndex(oldId);
  return { ok: true, ...(indexError ? { indexPending: true, indexError } : {}) };
}

/** 管理员：公共题库反馈箱 */
export async function listFeedback() {
  const me = await auth.session();
  if (!me || me.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能看反馈箱');
  const { rows } = await data.list('questionFeedback', { limit: 500, order: 'createdAt', desc: true });
  const out = [];
  for (const f of rows.filter((x) => (x.status ?? 'pending') === 'pending')) {
    const q = await get(f.questionId).catch(() => null);
    const u = await data.get('user', f.fromUserId).catch(() => null);
    out.push({ ...f, questionStem: q?.stem ?? '（题目已删除）', questionOwnerId: q?.ownerId ?? '', fromName: u?.name ?? '老师' });
  }
  return out;
}

/** 上传人：我的题收到的反馈 */
export async function listMyFeedback() {
  const me = await auth.session();
  if (!me) throw fail('E_AUTH', '请先登录');
  const { rows } = await data.list('questionFeedback', { limit: 500, order: 'createdAt', desc: true });
  const out = [];
  for (const f of rows) {
    const q = await get(f.questionId).catch(() => null);
    if (!q || q.ownerId !== me.user.id) continue;
    const u = await data.get('user', f.fromUserId).catch(() => null);
    out.push({ ...f, questionStem: q.stem ?? '', question: q, fromName: u?.name ?? '老师' });
  }
  return out.filter((x) => (x.status ?? 'pending') !== 'ignored');
}

export async function ignoreMyFeedback(id) {
  const me = await auth.session();
  if (!me) throw fail('E_AUTH', '请先登录');
  const f = await data.get('questionFeedback', id);
  if (f.toUserId !== me.user.id && f.fromUserId !== me.user.id) throw fail('E_FORBIDDEN', '不是你的反馈');
  await data.put('questionFeedback', { id, status: 'ignored', resolvedAt: Date.now() });
  return { ok: true };
}

export async function resolveFeedback(id, status = 'resolved') {
  const me = await auth.session();
  if (!me || me.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能处理反馈');
  await data.put('questionFeedback', { id, status, resolvedAt: Date.now() });
  return { ok: true };
}

/** 补答案队列：只列自己的题；默认列出缺答案或缺解析。 */
export async function answerQueue({ mode = 'all', subject = ALL_SUBJECTS } = {}) {
  const me = await auth.session();
  if (!me) throw fail('E_AUTH', '请先登录');
  const { rows } = await data.list('question', { limit: 5000 });
  return rows
    .filter((q) => q.ownerId === me.user.id)
    .filter((q) => subject === ALL_SUBJECTS || displaySubject(q.subject) === displaySubject(subject))
    .filter((q) => !q.supersededBy)
    .filter((q) => {
      const p = q.parts?.[0] ?? {};
      const missA = !String(p.answer ?? '').trim();
      const missS = !String(p.solution ?? '').trim();
      if (mode === 'answer') return missA;
      if (mode === 'solution') return missS;
      return missA || missS;
    })
    .sort((a, b) => (Number(a.no) || 9999) - (Number(b.no) || 9999));
}

/** 保存补好的答案/解析（只改第一小问，保留其它字段）。
 *  source='ai-verified' 表示「AI 出候选 + 老师点确认」，必须带 aiMeta 留痕；
 *  老路径 source='manual' 一字不变。AI 本身永远走不到这里——只有页面上的确认按钮会调本函数。 */
export async function applyAnswer(id_, { answer = '', solution = '', source = 'manual', aiMeta = null } = {}) {
  const q = await get(id_);
  const me = await auth.session();
  if (!me || q.ownerId !== me.user.id) throw fail('E_FORBIDDEN', '只能改自己的题');
  const review = source === 'ai-verified' ? {
    by: me.user.id,
    byName: me.user.name || '',
    at: Date.now(),
    model: String(aiMeta?.model ?? ''),
    confidence: Number.isFinite(Number(aiMeta?.confidence)) ? Number(aiMeta.confidence) : null,
  } : null;
  const parts = (q.parts ?? [{}]).map((p, i) => i === 0 ? {
    ...p,
    answer: String(answer ?? '').trim(),
    solution: String(solution ?? '').trim(),
    answerSource: source,
    solutionSource: source,
    answerUpdatedAt: Date.now(),
    ...(review ? { answerReview: review } : {}),
  } : p);
  await data.put('question', { id: id_, parts });
  const indexError = await syncQuestionIndex(id_);
  return { ok: true, ...(indexError ? { indexPending: true, indexError } : {}) };
}

export function describe() {
  return { id, label, batch, implemented: true };
}

/* ---------------- 选题篮（compose 的输入） ---------------- */

/**
 * 选题篮：把"想放进卷子的题"暂存起来。
 * 这是"只读题也能用"的具体体现 —— 你不能改别人的题，但可以把它放进自己的卷子。
 */
/** 试题篮软提醒阈值：超过这个数提示"该组卷了"，不硬限（用户拍板：设提醒不设上限） */
export const CART_SOFT_LIMIT = 60;

/** 试题篮变更事件：云同步监听它做防抖推送，任何 UI 也能据此刷新。 */
export const CART_EVENT = 'tiku:cart-mutated';

function emitCart(detail = {}) {
  try {
    if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
      document.dispatchEvent(new CustomEvent(CART_EVENT, { detail }));
    }
  } catch { /* 非浏览器环境忽略 */ }
}

async function readCartRow() {
  return data.get('settings', 'cart').catch(() => null);
}

export async function cart() {
  const row = await readCartRow();
  return row?.ids ?? [];
}

/** 写入试题篮：统一带 updatedAt（云同步 LWW 用）+ 派发变更事件。 */
async function writeCart(ids, action) {
  const row = await readCartRow();
  await data.put('settings', { id: 'cart', ids, updatedAt: Date.now(), cloudRev: row?.cloudRev ?? 0 });
  emitCart({ action, count: ids.length, ids });
  return { count: ids.length };
}

export async function cartAdd(id_) {
  const ids = await cart();
  const added = !ids.includes(id_);
  if (added) ids.push(id_);
  await writeCart(ids, 'add');
  return { count: ids.length, added };
}

export async function cartRemove(id_) {
  const ids = (await cart()).filter((x) => x !== id_);
  await writeCart(ids, 'remove');
  return { count: ids.length };
}

export async function cartClear() {
  await writeCart([], 'clear');
  return { count: 0 };
}

/** 整组替换顺序（P1 上移下移 / 拖拽 / 换一题后保存顺序） */
export async function cartSetIds(ids) {
  const clean = Array.isArray(ids) ? ids.filter((x, i) => typeof x === 'string' && ids.indexOf(x) === i) : [];
  await writeCart(clean, 'reorder');
  return { count: clean.length };
}

/**
 * 把云端拉下来的试题篮写回本地：保留 cloudRev，且不再触发回推事件（避免来回打架）。
 * 注意 updatedAt 用云端时间，便于下次比较谁更新。
 */
export async function cartApplyCloud(ids, { rev = 0, updatedAt = Date.now() } = {}) {
  await data.put('settings', { id: 'cart', ids, updatedAt, cloudRev: rev });
}

/** 本地试题篮的行元数据（updatedAt / cloudRev），云同步判断用 */
export async function cartMeta() {
  const row = await readCartRow();
  return { updatedAt: Number(row?.updatedAt || 0), cloudRev: Number(row?.cloudRev || 0) };
}

/** 取出选题篮里的题（保持加入顺序）；opts.includeInvalid=true 时连失效题占位一起返回 */
export async function cartQuestions(opts = {}) {
  const ids = await cart();
  const out = [];
  for (const id of ids) {
    const q = await data.get('question', id).catch(() => null);
    if (q) out.push(q);
    else if (opts.includeInvalid) out.push({ id, __invalid: 'deleted', stem: '（这道题已被删除，组卷时会跳过）' });
  }
  return out;
}
/* ---------------- 生命周期与批次（规矩见 docs/21） ---------------- */

export const STAGES = {
  draft: '草稿',
  pending: '待校对',
  active: '已入库',
  retired: '已停用',
};

/** 停用：题库里还在、旧卷子还能用，但组卷时不推荐 */
export async function retire(id_) {
  const q = await get(id_);
  if (!q) throw fail('E_NOT_FOUND', '找不到这道题');
  await data.put('question', { id: id_, stage: 'retired' });
  const indexError = await syncQuestionIndex(id_);
  return { ok: true, stage: 'retired', ...(indexError ? { indexPending: true, indexError } : {}) };
}

export async function unretire(id_) {
  const q = await get(id_);
  if (!q) throw fail('E_NOT_FOUND', '找不到这道题');
  await data.put('question', { id: id_, stage: 'active' });
  const indexError = await syncQuestionIndex(id_);
  return { ok: true, stage: 'active', ...(indexError ? { indexPending: true, indexError } : {}) };
}

/** 把题挂到教材章节（path 为空 = 取消） */
export async function setChapter(id_, path) {
  const mod = await import('./chapter.js');
  return mod.assign(id_, path);
}

/** 缺了哪些"必填项"（不拦保存，只报告，界面可以提示） */
export function missingFields(q) {
  const out = [];
  if (!q?.subject || q.subject === UNCLASSIFIED_SUBJECT || !isSubjectId(q.subject)) out.push('学科（含未分类）');
  if (!q?.grade) out.push('年级');
  if (!q?.type) out.push('题型');
  if (!q?.difficulty) out.push('难度');
  if (!q?.source) out.push('来源');
  return out;
}

/**
 * 某批次的所有题。
 * 批量撤回必须拿完整清单；不再依赖可能缺失/待补的检索索引，改为分页读取当前可见题库后按 batchId 过滤。
 */
export async function listByBatch(batchId) {
  const out = [];
  const chunk = 5000;
  let offset = 0;
  let total = null;
  for (;;) {
    const page = await data.list('question', { limit: chunk, offset, order: 'updatedAt', desc: false });
    total = Number(page.total) || 0;
    out.push(...(page.rows ?? []));
    if (!page.rows?.length) break;
    offset += page.rows.length;
    if (out.length >= total) break;
    if (out.length > 1000000) throw fail('E_BATCH_INCOMPLETE', '题库记录过多，未能在安全上限内完整读取批次清单；已停止批量撤回');
  }
  if (total !== null && out.length < total) {
    throw fail('E_BATCH_INCOMPLETE', `题库共 ${total} 道题，本次只读到 ${out.length} 道，无法确认整批范围；已停止批量撤回`);
  }
  return out.filter((r) => String(r.batchId ?? '') === String(batchId ?? ''));
}

/** 最近的批次（按时间倒序，带条数）—— 只看轻量索引文档 */
export async function recentBatches() {
  const rows = await search.allDocs({ limit: 100000 }).catch(async () =>
    (await data.list('question', { limit: 100000 })).rows);
  const map = new Map();
  for (const r of rows) {
    if (!r.batchId) continue;
    const rec = map.get(r.batchId) ?? { batchId: r.batchId, count: 0, at: 0 };
    rec.count++;
    rec.at = Math.max(rec.at, r.createdAt ?? 0);
    map.set(r.batchId, rec);
  }
  return [...map.values()].sort((a, b) => b.at - a.at);
}

/**
 * 回滚一次已开始但未完成的整批撤回；无论来自函数内 catch 还是浏览器中断后的恢复，
 * 都走同一套幂等逻辑：按操作开始时的完整 ids 清单逐题核对实际状态，
 * 把本次操作删除的题恢复回题库；索引失败一律写待补记录，绝不静默忽略。
 */
async function rollbackBatchRemove(op, steps = [], indexPending = []) {
  const pending = [...(indexPending ?? [])];
  const restored = [];
  const failed = [];
  // 完整 ids 清单是先于任何 data.remove 持久化的；不能只依赖 steps（可能正好断在 saveOperation 前）
  const allIds = uniqueIds(op?.ids ?? [], steps).reverse();
  const originals = new Map((op?.originals ?? []).map((o) => [String(o.id), o]));
  const trashed = new Map((await data.trash('question').catch(() => [])).map((r) => [String(r.id), r]));
  for (const id of allIds) {
    const original = originals.get(id);
    // 只恢复本次操作开始时仍有效的题目，绝不误恢复操作前就已删除的题目
    if (original && original.deleted !== false) continue;
    try {
      if (trashed.has(id)) {
        // data.get 会隐藏软删记录，恢复必须直接走 data.restore（内部读原始行）；
        // 已恢复或记录不存在时抛 E_NOT_FOUND，按幂等成功处理。
        try { await data.restore('question', id); }
        catch (error) { if (error?.code !== 'E_NOT_FOUND') throw error; }
      }
      restored.push(id);
      const q = await data.get('question', id).catch(() => null);
      if (q) {
        try { await search.indexQuestion(q); }
        catch (indexError) {
          const reason = indexError?.message ?? String(indexError);
          pending.push({ id, reason, stage: 'rollback-index' });
          await search.queuePendingIndex(id, 'upsert', reason).catch(() => {});
        }
      }
    } catch (error) {
      failed.push({ id, message: error?.message ?? String(error) });
      await search.queuePendingIndex(id, 'upsert', error?.message ?? String(error)).catch(() => {});
      pending.push({ id, reason: error?.message ?? String(error), stage: 'rollback-restore' });
    }
  }
  const status = failed.length ? 'needs_recovery' : 'failed';
  await data.saveOperation({
    ...op,
    steps: [...(op?.steps ?? [])],
    status,
    restoredIds: restored,
    indexPending: pending,
    rollbackErrors: failed,
    rolledBackAt: Date.now(),
  }).catch(() => {});
  return { restored, failed, indexPending: pending, status };
}

/** 整批撤回（进回收站，可恢复）：先持久化完整题目清单与原始状态，再逐题执行，中断可识别恢复。 */
export async function removeBatch(batchId) {
  const rows = await listByBatch(batchId);
  if (!rows.length) return { removed: 0 };
  const me = data.getActor();
  if (!me?.id) throw fail('E_AUTH', '请先登录');
  // 整批预检查：归属、引用、隐藏引用。任何一道不满足就整批停止，绝不先删前面几道。
  const notOwned = rows.filter((r) => me.role !== 'admin' && r.ownerId !== me.id);
  if (notOwned.length) {
    throw fail('E_FORBIDDEN', `本批有 ${notOwned.length} 道题不属于当前账号，整批撤回已停止，没有删除任何题目。`);
  }
  const blocked = [];
  for (const r of rows) {
    const refs = await data.references('question', r.id);
    const hidden = await data.hasHiddenReferences('question', r.id);
    if (refs.length || hidden) blocked.push({ id: r.id, refs, hidden });
  }
  if (blocked.length) {
    const visibleCount = blocked.filter((r) => r.refs.length).length;
    const hiddenCount = blocked.filter((r) => r.hidden).length;
    const details = visibleCount ? `其中 ${visibleCount} 道题有你能查看的讲义、试卷或板书引用。` : '';
    const hidden = hiddenCount ? '其中还有题目被其他老师的私有内容使用。' : '';
    throw fail('E_BATCH_REFERENCED', `本批有 ${blocked.length} 道题仍被使用，整批撤回已停止，没有删除任何题目。${details}${hidden}`);
  }

  // 先落持久化操作记录：完整题目清单与原始状态必须先于任何一道 data.remove。
  const op = await data.startOperation({
    type: 'batch-remove',
    batchId,
    actorId: me.id,
    ids: rows.map((r) => r.id),
    originals: rows.map((r) => ({
      id: r.id, deleted: false, deletedAt: null,
      batchId: r.batchId ?? null, ownerId: r.ownerId ?? null,
    })),
    steps: [],
  });
  const removed = [];
  const indexPending = [];
  try {
    for (const r of rows) {
      // 每改一道题之前先写明当前待执行步骤
      await data.saveOperation({ ...op, steps: [...removed], indexPending: [...indexPending], currentStep: { id: r.id, action: 'remove' } });
      await data.remove('question', r.id);
      removed.push(r.id);
      await data.saveOperation({ ...op, steps: [...removed], indexPending: [...indexPending], currentStep: null });
      try { await search.removeIndex(r.id); }
      catch (error) {
        // search.removeIndex 内部已写 searchIndexPending；这里再记入批次记录，双保险。
        const reason = error?.message ?? String(error);
        indexPending.push({ id: r.id, reason, stage: 'remove-index' });
        await search.queuePendingIndex(r.id, 'remove', reason).catch(() => {});
        await data.saveOperation({ ...op, steps: [...removed], indexPending: [...indexPending] });
      }
    }
    await data.finishOperation(op.id, 'done', { removed: removed.length, indexPending });
    return { removed: removed.length, ...(indexPending.length ? { indexPending } : {}), operationId: op.opId };
  } catch (error) {
    const rollback = await rollbackBatchRemove(op, removed, indexPending);
    if (rollback.failed.length) {
      throw fail('E_BATCH_ROLLBACK', `整批撤回中断，且有 ${rollback.failed.length} 道题没有恢复成功；请核对回收站和题库`, {
        cause: error, rollbackErrors: rollback.failed, removedIds: [...removed],
        indexPending: rollback.indexPending, operationId: op.opId,
      });
    }
    if (error && typeof error === 'object') error.operationId = op.opId;
    throw error;
  }
}

/** 重新打开页面后识别并恢复一次被中断的整批撤回（幂等，可对同一记录重复调用）。 */
export async function recoverBatchRemove(op) {
  if (!op || op.type !== 'batch-remove') return { ok: false, reason: '不是整批撤回操作记录' };
  if (op.status === 'done') return { ok: true, operationId: op.opId, restored: [], alreadyDone: true };
  const rollback = await rollbackBatchRemove(op, op.steps ?? [], op.indexPending ?? []);
  if (!rollback.failed.length) {
    // 搜索索引仍需补写时不标记完全完成，留下可重试记录，等下次恢复再核对
    await search.flushPendingIndex().catch(() => null);
    const pending = (await search.pendingIndexItems().catch(() => []))
      .filter((x) => uniqueIds(op.ids ?? [], op.steps ?? []).includes(String(x.questionId)));
    if (pending.length) {
      await data.saveOperation({
        ...op, status: 'needs_recovery', recovered: true,
        restoredIds: rollback.restored, indexPending: rollback.indexPending, pendingIndex: pending,
      }).catch(() => {});
      return {
        ok: false, operationId: op.opId, recovered: true, batchId: op.batchId,
        restored: rollback.restored, failed: [], indexPending: rollback.indexPending,
        pendingIndex: pending, status: 'needs_recovery',
      };
    }
    await data.finishOperation(op.id, 'done', {
      recovered: true,
      restoredIds: rollback.restored,
      indexPending: rollback.indexPending,
    }).catch(() => {});
  }
  return {
    ok: !rollback.failed.length,
    operationId: op.opId,
    recovered: true,
    batchId: op.batchId,
    restored: rollback.restored,
    failed: rollback.failed,
    indexPending: rollback.indexPending,
    status: rollback.failed.length ? 'needs_recovery' : 'done',
  };
}
/* ---------------- 按知识点抽题 ---------------- */

/** 可复现的伪随机（同一个 seed → 同一张卷，测试和"重抽"都用得上） */
export function makeRandom(seed) {
  if (seed == null) return Math.random;
  let s = Number(seed) >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * 按知识点抽题。
 * · conceptIds：任意命中即可（父子要由调用方先展开）
 * · 同族（groupId）只出一道，避免"抽到 8 个变式"
 * · seed 固定时结果可复现
 */
export async function pickByConcepts({
  conceptIds = [], count = 10, type = '', difficulty = '', grade = '', subject = '',
  includeRetired = false, seed = null,
} = {}) {
  const ids = (conceptIds ?? []).filter(Boolean);
  const out = await list({
    type: type || undefined,
    difficulty: difficulty || undefined,
    grade: grade || undefined,
    subject: subject || undefined,
    includeRetired,
    ...(ids.length ? { conceptId: ids[0], conceptIds: ids } : {}),
    limit: 5000,
  });

  const rand = makeRandom(seed);
  const pool = out.rows.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const picked = [];
  const usedGroups = new Set();
  for (const q of pool) {
    if (picked.length >= count) break;
    const g = q.groupId ?? null;
    if (g) {
      if (usedGroups.has(g)) continue;
      usedGroups.add(g);
    }
    picked.push(q);
  }

  return {
    questions: picked,
    poolSize: out.total,
    short: picked.length < count ? count - picked.length : 0,
  };
}