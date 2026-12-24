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
    { table: 'paper', list: 'items', key: 'questionId' },
    { table: 'lecture', list: 'blocks', key: 'refId' },
  ],
};

/** 归"人"的表：写的时候强制把 ownerId 改成当前身份 */
const OWNED = new Set(['question', 'material', 'paper', 'paperArchive', 'paperVersion', 'template', 'lecture', 'board', 'boardNote', 'practice', 'concept', 'conceptEdge', 'chapter', 'draft', 'sourceDoc', 'textbook', 'attempt', 'assignment', 'assignmentSubmission']);
const SYNC_TABLES = new Set(['assignment', 'attempt', 'assignmentSubmission']);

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
  if (table && SYSTEM_TABLES.has(table)) return true;
  if (adminOverride && actor.role === 'admin') return true;   // D58：全库视图（临时、留痕）
  if (row.ownerId === actor.id) return true;        // 自己的
  // D65：作答记录属于"学情数据"，老师/管理员要看得见（学生的作答不该对老师隐身）
  if (table === 'attempt' && (actor.role === 'teacher' || actor.role === 'admin')) return true;\n  // 学生只能读取自己的作业提交；校本可见不能让学生互相查看成绩。\n  if (table === 'assignmentSubmission' && actor.role === 'student') return row.ownerId === actor.id;
  if (row.visibility === 'school') return true;      // 公共题库
  return false;                                      // 私有池：默认管理员也看不到（D52）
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
  const visible = (row) => Boolean(row && !row.deleted && canSee(row, table));
  if (typeof a.byIndex === 'function') {
    // 适配器先按索引定位，再在权限过滤后应用 limit，避免私有记录占满结果页。
    const r = await a.byIndex(table, name, value, limit, visible);
    if (r !== null) return r;
  }
  const all = await a.all(table);
  return all.filter((row) => visible(row) && (Array.isArray(row[name]) ? row[name].includes(value) : row[name] === value)).slice(0, limit);
}

export async function scan(table, { index = null, desc = true, offset = 0, limit = 100 } = {}) {
  const a = need();
  const visible = (row) => Boolean(row && !row.deleted && canSee(row, table));
  if (typeof a.scan === 'function') {
    const r = await a.scan(table, { index, desc, offset, limit, filter: visible });
    if (r !== null) return r;
  }
  const all = (await a.all(table)).filter(visible);
  const key = index || 'updatedAt';
  all.sort((x, y) => ((x[key] ?? 0) > (y[key] ?? 0) ? 1 : (x[key] ?? 0) < (y[key] ?? 0) ? -1 : 0) * (desc ? -1 : 1));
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

  if (table === 'class') {
    if (!actor.id) throw fail('E_AUTH', '请先登录再管理班级');
    if (actor.role === 'student') throw fail('E_FORBIDDEN', '学生不能管理班级');
    if (base && actor.role !== 'admin' && !(base.teacherIds ?? []).includes(actor.id)) {
      throw fail('E_FORBIDDEN', '只能修改自己管理的班级');
    }
    if (!base && actor.role !== 'admin') row.teacherIds = [actor.id];
    else if (base && actor.role !== 'admin') row.teacherIds = [...(base.teacherIds ?? [])];
  }

  if (OWNED.has(table)) {
    if (!actor.id) throw fail('E_AUTH', '请先登录再写数据');
    // 共享可见只代表可读取，不代表可修改。已有记录只能由原所有者更新；
    // 管理员的全库查看权限也不自动授予编辑权。跨用户的受控同步/恢复
    // 必须走独立的内部入口，不能借普通 put() 冒充所有者。
    if (base && base.ownerId !== actor.id) {
      throw fail('E_FORBIDDEN', '只能修改自己拥有的数据');
    }
    // 服务端/地基服务写死归属：调用方传什么都不算
    row.ownerId = base?.ownerId ?? actor.id;
    if (!row.visibility) row.visibility = 'private';
    if (!row.license) row.license = 'private';
  }

  await a.put(table, row);
  return { id: row.id, rev: row.rev };
}

/** 软删；被引用时返回 references（不拦，只提示） */
export async function remove(table, id_) {
  const row = await get(table, id_);
  if (table === 'class' && actor.role !== 'admin' && !(row.teacherIds ?? []).includes(actor.id)) {
    throw fail('E_FORBIDDEN', '只能删除自己管理的班级');
  }
  if (OWNED.has(table) && row.ownerId !== actor.id) throw fail('E_FORBIDDEN', '只能删除自己拥有的数据');
  const refs = [];
  for (const rule of REFERENCES[table] ?? []) {
    const all = await need().all(rule.table);
    for (const other of all) {
      if (other.deleted) continue;
      const list_ = other[rule.list] ?? [];
      const hit = list_.filter((x) => x?.[rule.key] === id_);
      if (hit.length) refs.push({ table: rule.table, id: other.id, count: hit.length });
    }
  }
  const next = { ...row, deleted: true, deletedAt: Date.now(), rev: (row.rev ?? 0) + 1, updatedAt: Date.now() };
  await need().put(table, next);
  return { ok: true, references: refs };
}

export async function restore(table, id_) {
  const raw = await need().get(table, id_);
  if (!raw || !canSee(raw, table)) throw fail('E_NOT_FOUND', '没有这条数据');
  if (table === 'class' && actor.role !== 'admin' && !(raw.teacherIds ?? []).includes(actor.id)) {
    throw fail('E_FORBIDDEN', '只能恢复自己管理的班级');
  }
  if (OWNED.has(table) && raw.ownerId !== actor.id) throw fail('E_FORBIDDEN', '只能恢复自己拥有的数据');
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
  if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能移交数据归属');
  if (!fromId || !toId || fromId === toId) throw fail('E_VALIDATION', '移交双方身份无效');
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

/** 受控原样写入：备份恢复仅管理员；云同步由服务端完成权限判定后回放。 */
export async function hardPut(table, row, { source = 'owner' } = {}) {
  if (!row?.id) throw fail('E_VALIDATION', '硬写入缺少记录 ID');
  if (table && SYSTEM_TABLES.has(table) === false && !row?.ownerId) {
    throw fail('E_VALIDATION', `恢复 ${table} 时缺少 ownerId`);
  }
  if (source === 'backup') {
    if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能恢复备份');
  } else if (source === 'sync') {
    if (!actor.id) throw fail('E_AUTH', '云同步回放前必须登录');
    if (!SYNC_TABLES.has(table)) throw fail('E_FORBIDDEN', '云同步回放不允许写入此类数据');
  } else if (SYSTEM_TABLES.has(table)) {
    if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能硬写系统数据');
  } else if (OWNED.has(table)) {
    if (actor.role === 'student') throw fail('E_FORBIDDEN', '学生不能使用通用硬写入入口');
    if (actor.role !== 'admin' && row.ownerId !== actor.id) throw fail('E_FORBIDDEN', '不能硬写入他人拥有的数据');
  } else if (actor.role !== 'admin') {
    throw fail('E_FORBIDDEN', '只有管理员能硬写入此类数据');
  }
  return need().put(table, row);
}

/** 物理删除：管理员可管理全库；普通用户仅能彻底删除自己拥有的记录。 */
export async function hardDelete(table, id_) {
  const a = need();
  const row = await a.get(table, id_);
  if (!row) return false;
  if (actor.role !== 'admin') {
    if (actor.role === 'student' || !OWNED.has(table) || row.ownerId !== actor.id) {
      throw fail('E_FORBIDDEN', '不能彻底删除他人或系统数据');
    }
  }
  await a.hardDelete(table, id_);
  return true;
}