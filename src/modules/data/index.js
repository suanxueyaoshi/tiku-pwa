// 数据仓库 data · 批 1
// 合同：contracts/01-data.md
// 铁律：全站唯一存储出入口；ownerId 由这里写死；删除一律软删。

import { createMemoryAdapter } from './adapters/memory.js';
import { createIdbAdapter } from './adapters/idb.js';
import { humanError } from '../../ui/errors.js';

export const id = 'data';
export const label = '数据仓库';
export const batch = 1;

/** 一期用到的表（新增表只改这里） */
export const STORES = [
  'question', 'material', 'paper', 'template', 'lecture', 'board',
  'practice', 'attempt', 'assignment', 'user', 'class', 'audit',
  'ledger', 'concept', 'conceptEdge', 'settings', 'shareToken', 'boardSession', 'draft', 'sourceDoc', 'textbook',
  'chapter', 'assignmentSubmission', 'paperVersion', 'backup', 'questionFeedback', 'boardNote',
  // 试卷档案（2026-11-20）：只存索引（卷名/题号列表/A3 版式），不复制任何一道题。
  // 和组卷的 paper 表分开：paper 是"我出的卷"，paperArchive 是"录进来的整卷"。
  'paperArchive',
  // 检索索引表（docs/检索方案.md）：每题一条轻量元数据，倒排靠 searchDoc.terms 的 multiEntry 索引
  'searchDoc',
];

/** 谁引用谁（软删时用来提示"被 3 张卷子用着"） */
const REFERENCES = {
  question: [
    // 实时引用：组卷和讲义仍然直接读取题库中的原题。
    { table: 'paper', list: 'items', key: 'questionId' },
    { table: 'lecture', list: 'blocks', key: 'questionId' },
    // 试卷档案只保存题目 ID 清单，不复制题目内容。
    { table: 'paperArchive', array: 'questionIds' },
    // 黑板上下文和按题板书都用 questionId 关联原题。
    { table: 'board', field: 'context.questionId' },
    { table: 'boardNote', field: 'questionId' },
    // 旧题标记了 supersededBy 时，新题仍是它的有效替代目标。
    { table: 'question', field: 'supersededBy' },
  ],
};

/** 归"人"的表：写的时候强制把 ownerId 改成当前身份 */
const OWNED = new Set(['question', 'material', 'paper', 'paperArchive', 'paperVersion', 'template', 'lecture', 'board', 'boardNote', 'practice', 'concept', 'conceptEdge', 'chapter', 'draft', 'sourceDoc', 'textbook', 'attempt']);

let adapter = null;
let actor = { id: null, role: 'guest', name: '未登录' };

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function uid(prefix) {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${t}${r}`;
}

/* ---------------- 身份（临时由外壳注入；批 1 后期交给 auth） ---------------- */

export function setActor(next) {
  actor = { ...actor, ...next };
  return actor;
}
export function getActor() {
  return { ...actor };
}

/* ---------------- 打开仓库 ---------------- */

export async function open(opts = {}) {
  if (adapter) return adapter;
  adapter = opts.adapter
    ?? (typeof indexedDB !== 'undefined' ? createIdbAdapter() : createMemoryAdapter());
  await adapter.init(STORES);
  return adapter;
}

function need() {
  if (!adapter) throw fail('E_NOT_OPEN', 'data 还没打开，先 await open()');
  return adapter;
}

/* ---------------- 可见性 ---------------- */

/** 系统表：没有"归谁"，由地基服务读写（登录前也要能查 user/class） */
const SYSTEM_TABLES = new Set([
  'user', 'class', 'settings', 'audit', 'ledger', 'shareToken', 'questionFeedback',
  'searchDoc',   // 本地派生的检索索引，不归属任何人、不进云同步
]);

let adminOverride = false;

/** 管理员「全库视图」：打开后能看所有老师的私有内容。开关动作由 account 写审计（D58）。 */
export function setAdminOverride(on) { adminOverride = Boolean(on); }
export function getAdminOverride() { return adminOverride; }

function canSee(row, table) {
  if (!row) return false;
  // 最高权限管理员（开发者使用同一最高权限身份）可查看教师私有题目。
  // 只对题目及其派生搜索索引开放，不顺带开放其他敏感数据。
  if ((table === 'question' || table === 'searchDoc') && actor.role === 'admin') return true;
  if (table === 'searchDoc') {
    // 搜索索引虽是系统表，但包含题干/答案词项，必须跟随原题归属权限。
    if (adminOverride && actor.role === 'admin') return true;
    if (row.ownerId === actor.id) return true;
    return row.visibility === 'school';
  }
  if (table && SYSTEM_TABLES.has(table)) return true;
  if (adminOverride && actor.role === 'admin') return true;   // D58：其他数据仍按受控全库视图
  if (row.ownerId === actor.id) return true;
  // 作答记录属于学情数据，老师/管理员按既定业务规则读取。
  if (table === 'attempt' && (actor.role === 'teacher' || actor.role === 'admin')) return true;
  if (row.visibility === 'school') return true;
  return false;
}

function matches(row, where = {}) {
  for (const [k, v] of Object.entries(where)) {
    if (Array.isArray(v)) { if (!v.includes(row[k])) return false; }
    else if (v && typeof v === 'object' && 'in' in v) { if (!v.in.includes(row[k])) return false; }
    else if (row[k] !== v) return false;
  }
  return true;
}

/* ---------------- 读 ---------------- */

export async function get(table, id_) {
  const row = await need().get(table, id_);
  if (!row || row.deleted) return null;
  if (!canSee(row, table)) throw fail('E_NOT_FOUND', '没有这条数据');  // 不是"拒绝"，是"没有"
  return row;
}

export async function list(table, q = {}) {
  const { where = {}, order = 'updatedAt', desc = true, limit = 500, offset = 0, includeDeleted = false } = q;
  const all = await need().all(table);
  let rows = all.filter((r) => (includeDeleted ? true : !r.deleted)).filter((r) => canSee(r, table)).filter((r) => matches(r, where));
  rows.sort((a, b) => {
    const av = a[order] ?? 0, bv = b[order] ?? 0;
    return (av > bv ? 1 : av < bv ? -1 : 0) * (desc ? -1 : 1);
  });
  return { rows: rows.slice(offset, offset + limit), total: rows.length };
}

export async function count(table, q = {}) {
  return (await list(table, { ...q, limit: 0 })).total;
}

/* ---------------- 大题库读取：按索引 / 游标 / 批量取（docs/检索方案.md） ----------------
 * 老代码 list() 为拿 20 条会把整表 getAll() 进内存。下面四个只读通道让检索层
 * 做到「先拿题号，再按题号取这一屏」，浏览器走 IndexedDB 原生索引/游标，
 * 内存适配器（Node 测试）给出等价实现，行为一致。
 */

export async function countRows(table) {
  const a = need();
  if (typeof a.count === 'function') return a.count(table);
  return null;
}

export async function getMany(table, ids = []) {
  const a = need();
  const out = [];
  for (const id of ids) {
    const row = await a.get(table, id);
    // 保持与 get() 一致的可见性规则，不能因为走批量就绕开权限
    if (row && !row.deleted && canSee(row, table)) out.push(row);
  }
  return out;
}

export async function byIndex(table, name, value, limit = 10000) {
  const a = need();
  let rows;
  if (typeof a.byIndex === 'function') {
    // 先多取候选，再按权限过滤，避免其他教师的私有记录占满前 limit 条。
    const r = await a.byIndex(table, name, value, Math.max(limit, 100000));
    if (r !== null) rows = r;
  }
  if (!rows) {
    const all = await a.all(table);
    rows = all.filter((row) => (Array.isArray(row[name]) ? row[name].includes(value) : row[name] === value));
  }
  return rows.filter((row) => row && !row.deleted && canSee(row, table)).slice(0, limit);
}

export async function scan(table, { index = null, desc = true, offset = 0, limit = 100 } = {}) {
  const a = need();
  const key = index || 'updatedAt';
  if (typeof a.scan === 'function') {
    // 游标分页按原始记录逐段读取，先过滤权限再计算用户看到的 offset/limit。
    // 否则隐藏记录可能挤占页面名额，或造成翻页漏项。
    const out = [];
    let rawOffset = 0;
    const chunkSize = Math.max(100, Math.min(1000, limit + offset));
    let visibleSkipped = 0;
    while (out.length < limit) {
      const batch = await a.scan(table, { index, desc, offset: rawOffset, limit: chunkSize });
      if (batch === null) break;
      if (!batch.length) return out;
      rawOffset += batch.length;
      for (const row of batch) {
        if (!row || row.deleted || !canSee(row, table)) continue;
        if (visibleSkipped < offset) { visibleSkipped++; continue; }
        out.push(row);
        if (out.length >= limit) break;
      }
      if (batch.length < chunkSize) break;
    }
    return out;
  }
  const all = (await a.all(table)).filter((r) => r && !r.deleted && canSee(r, table));
  all.sort((x, y) => ((x[key] ?? 0) > (y[key] ?? 0) ? 1 : -1) * (desc ? -1 : 1));
  return all.slice(offset, offset + limit);
}

/* ---------------- 写 ---------------- */

export async function put(table, obj) {
  const a = need();
  const now = Date.now();
  const base = await (obj.id ? a.get(table, obj.id) : null);

  const row = {
    ...base,
    ...obj,
    id: obj.id ?? uid(table.slice(0, 1)),
    v: obj.v ?? base?.v ?? 1,
    rev: (base?.rev ?? 0) + 1,
    createdAt: base?.createdAt ?? now,
    updatedAt: now,
    deleted: obj.deleted ?? base?.deleted ?? false,
    deletedAt: obj.deletedAt ?? base?.deletedAt ?? null,
  };

  if (OWNED.has(table)) {
    if (!actor.id) throw fail('E_AUTH', '请先登录再写数据');
    // 服务端/地基服务写死归属：调用方传什么都不算
    row.ownerId = base?.ownerId ?? actor.id;
    if (!row.visibility) row.visibility = 'private';
    if (!row.license) row.license = 'private';
  }

  await a.put(table, row);
  return { id: row.id, rev: row.rev };
}

/** 扫描有效引用。只把调用者有权查看的引用详情返回；隐藏引用只保留内部阻断标记，不泄露记录 ID/数量。 */
async function referenceInfoOf(table, id_) {
  const refs = [];
  let hidden = false;
  for (const rule of REFERENCES[table] ?? []) {
    const all = await need().all(rule.table);
    for (const other of all) {
      if (other.deleted) continue;
      let count = 0;
      if (rule.list) {
        count = (other[rule.list] ?? []).filter((x) => String(x?.[rule.key] ?? '') === String(id_)).length;
      } else if (rule.array) {
        count = (other[rule.array] ?? []).filter((value) => String(value) === String(id_)).length;
      } else if (rule.field) {
        const value = rule.field.split('.').reduce((node, key) => node?.[key], other);
        count = String(value ?? '') === String(id_) ? 1 : 0;
      }
      if (!count) continue;
      if (canSee(other, rule.table)) refs.push({ table: rule.table, id: other.id, count });
      else hidden = true;
    }
  }
  return { refs, hidden };
}

async function referencesOf(table, id_) {
  return (await referenceInfoOf(table, id_)).refs;
}

export async function references(table, id_) {
  const raw = await need().get(table, id_);
  if (!raw || !canSee(raw, table)) throw fail('E_NOT_FOUND', '没有这条数据');
  return referencesOf(table, id_);
}

/** 仅返回是否存在不可见引用，不返回其类型、编号或数量。 */
export async function hasHiddenReferences(table, id_) {
  const raw = await need().get(table, id_);
  if (!raw || !canSee(raw, table)) throw fail('E_NOT_FOUND', '没有这条数据');
  return (await referenceInfoOf(table, id_)).hidden;
}

/** 软删；被引用时返回 references 提醒，保留现有题目引用数据。 */
export async function remove(table, id_) {
  const row = await get(table, id_);
  const info = await referenceInfoOf(table, id_);
  if (info.hidden) throw fail('E_REFERENCED_HIDDEN', '这道题仍被其他老师的私有内容使用。为避免影响对方的讲义或试卷，暂时不能删除。');
  const refs = info.refs;
  const next = { ...row, deleted: true, deletedAt: Date.now(), rev: (row.rev ?? 0) + 1, updatedAt: Date.now() };
  await need().put(table, next);
  return { ok: true, references: refs };
}

export async function restore(table, id_) {
  const raw = await need().get(table, id_);
  if (!raw || !raw.deleted || !canSee(raw, table)) throw fail('E_NOT_FOUND', '没有这条数据');
  const next = { ...raw, deleted: false, deletedAt: null, updatedAt: Date.now(), rev: (raw.rev ?? 0) + 1 };
  await need().put(table, next);
  return { ok: true };
}

/** 回收站（含已删） */
export async function trash(table) {
  const all = await need().all(table);
  return all.filter((r) => r.deleted && canSee(r, table)).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
}

/**
 * 移交归属：只改 ownerId，**不把内容交出来**。
 * 这样管理员能"移交"别人离职后的题库，但仍然看不到内容（D34 / D52）。
 */
export async function transferOwner(table, fromId, toId) {
  const all = await need().all(table);
  const targets = all.filter((r) => r.ownerId === fromId);
  for (const r of targets) {
    await need().put(table, { ...r, ownerId: toId, updatedAt: Date.now(), rev: (r.rev ?? 0) + 1 });
  }
  return { table, moved: targets.length };
}

/* ---------------- 事务 ---------------- */

/** 事务：一期实现为"串行 + 失败即整体回滚（内存快照）"。够用，且不会半途而废。 */
let txChain = Promise.resolve();
export function tx(fn) {
  const run = async () => {
    const a = need();
    if (a.kind !== 'memory') throw fail('E_TX_UNSUPPORTED', 'IndexedDB 暂不支持事务回滚，请用 adapter 原生事务');
    const snapshot = await snapshotMemory();
    try {
      return await fn({ get, put, remove });
    } catch (e) {
      if (snapshot) await restoreMemory(snapshot);
      throw e;
    }
  };
  txChain = txChain.then(run, run);
  return txChain;
}

async function snapshotMemory() {
  const snap = {};
  for (const s of STORES) snap[s] = (await need().all(s)).map((r) => ({ ...r }));
  return snap;
}
async function restoreMemory(snap) {
  const a = need();
  for (const [table, rows] of Object.entries(snap)) {
    for (const r of await a.all(table)) await a.hardDelete(table, r.id);
    for (const r of rows) await a.put(table, r);
  }
}

/** 申请浏览器持久化存储：题库不能被当成可随手清掉的缓存。 */
export async function requestPersistence() {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return { ok: false, reason: 'unsupported' };
  }
  try {
    const already = await navigator.storage.persisted?.().catch(() => false);
    if (already) return { ok: true, persisted: true, already: true };
    const persisted = await navigator.storage.persist();
    return { ok: Boolean(persisted), persisted: Boolean(persisted), already: false };
  } catch (e) {
    return { ok: false, reason: humanError(e, '保存失败') };
  }
}

export async function persistenceStatus() {
  if (typeof navigator === 'undefined' || !navigator.storage?.persisted) return { supported: false, persisted: false };
  try { return { supported: true, persisted: Boolean(await navigator.storage.persisted()) }; } catch { return { supported: true, persisted: false }; }
}

/* ---------------- 运维 ---------------- */

export async function storageInfo() {
  const a = need();
  const est = await a.estimate();
  const byTable = {};
  const broken = [];
  for (const s of STORES) {
    try {
      const rows = await a.all(s);
      if (rows.length) byTable[s] = rows.length;
    } catch (e) {
      broken.push(s);   // 缺表不该让整页崩，只记下来
    }
  }
  return { ...est, byTable, broken, kind: a.kind };
}

export function describe() {
  return { id, label, batch, implemented: true, adapter: adapter?.kind ?? 'closed' };
}

/** 同步专用：把服务端权威 rev 原样落库，不触发本地 rev+1。 */
export async function setSyncedRev(table, id_, rev) {
  const a = need();
  const base = await a.get(table, id_);
  if (!base) return false;
  await a.put(table, { ...base, rev: Number(rev) || base.rev });
  return true;
}

/* ---------------- 给 migrate 用的"硬操作"（绕过软删与可见性） ---------------- */

/** 直接写入一行，不改 rev、不套 ownerId —— 只给「从备份恢复」用 */
export async function hardPut(table, row) {
  if (table && SYSTEM_TABLES.has(table) === false && !row?.ownerId) {
    // 内容表必须有归属，否则恢复回来的数据会"谁都看不见"
    throw fail('E_VALIDATION', `恢复 ${table} 时缺少 ownerId`);
  }
  return need().put(table, row);
}

/** 物理删除（连回收站里的一起）—— 只给「恢复前清空」用 */
export async function hardDelete(table, id_, { force = false } = {}) {
  const raw = await need().get(table, id_);
  if (force && actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有最高权限管理员能执行强制清理');
  if (raw && !force && !canSee(raw, table)) throw fail('E_NOT_FOUND', '没有这条数据');
  if (raw && !force) {
    const info = await referenceInfoOf(table, id_);
    if (info.hidden) throw fail('E_REFERENCED_HIDDEN', '这道题仍被其他老师的私有内容使用，不能永久删除。');
    if (info.refs.length) {
      const summary = info.refs.map((r) => `${r.table}（${r.count} 处）`).join('、');
      throw fail('E_REFERENCED', `这条数据仍被引用，不能永久删除：${summary}`);
    }
  }
  return need().hardDelete(table, id_);
}