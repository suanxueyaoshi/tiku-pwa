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

/* user / class 属于认证与班级系统表。通用读写必须收口：
 * - user 只能本人或管理员读，且永远不返回密码哈希、盐、失败计数等认证字段；
 * - class 邀请码与花名册只给管理员和本班教师，学生只拿班级身份。
 * 这不是同源脚本沙箱（PWA 前端模块共享执行环境），跨账号边界由云端服务端负责；
 * 目的是防止普通业务模块误读敏感字段或误改他人归属。 */
const AUTH_SECRET_FIELDS = new Set(['salt', 'passwordHash', 'iterations', 'failedCount', 'lockedUntil', 'studentKeyHash', 'keyHash']);
const ADMIN_USER_FIELDS = ['id', 'role', 'name', 'account', 'studentNo', 'classIds', 'status', 'quota', 'mustChangePassword', 'createdAt', 'updatedAt'];
const SELF_USER_FIELDS = ['id', 'role', 'name', 'account', 'studentNo', 'classIds', 'status', 'mustChangePassword', 'createdAt', 'updatedAt'];
const MIN_USER_FIELDS = ['id', 'name', 'role'];
const ADMIN_WRITABLE_USER_FIELDS = new Set(['role', 'status', 'quota', 'name', 'classIds', 'studentNo']);

function pickFields(row, fields) {
  const out = {};
  for (const f of fields) if (f in row) out[f] = row[f];
  return out;
}

function projectUser(row) {
  if (!row) return null;
  if (actor.role === 'admin') return pickFields(row, ADMIN_USER_FIELDS);
  if (row.id === actor.id) return pickFields(row, SELF_USER_FIELDS);
  return pickFields(row, MIN_USER_FIELDS);
}

function projectClass(row) {
  if (!row) return null;
  if (actor.role === 'admin') return row;
  if ((row.teacherIds ?? []).includes(actor.id)) return row;
  // 学生（及其他非本班教师）：只给班级身份，不给邀请码、花名册、教师归属。
  return pickFields(row, ['id', 'name', 'grade', 'archivedAt']);
}

function projectRow(table, row) {
  if (!row) return null;
  if (table === 'user') return projectUser(row);
  if (table === 'class') return projectClass(row);
  return row;
}

function canSee(row, table) {
  if (!row) return false;
  if (table === 'user') return actor.role === 'admin' || row.id === actor.id;
  if (table === 'class') {
    if (actor.role === 'admin') return true;
    if ((row.teacherIds ?? []).includes(actor.id)) return true;
    return actor.role === 'student' && (row.members ?? []).some((m) => m.studentId === actor.id);
  }
  if (table && SYSTEM_TABLES.has(table)) return true;
  if (adminOverride && actor.role === 'admin') return true;   // D58：全库视图（临时、留痕）
  if (row.ownerId === actor.id) return true;        // 自己的
  // D65：作答记录属于"学情数据"，老师/管理员要看得见（学生的作答不该对老师隐身）
  if (table === 'attempt' && (actor.role === 'teacher' || actor.role === 'admin')) return true;
  // 学生只能读取自己的作业提交；校本可见不能让学生互相查看成绩。
  if (table === 'assignmentSubmission' && actor.role === 'student') return row.ownerId === actor.id;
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
  return projectRow(table, row);
}

export async function list(table, q = {}) {
  const { where = {}, order = 'updatedAt', desc = true, limit = 500, offset = 0, includeDeleted = false } = q;
  const all = await need().all(table);
  let rows = all.filter((r) => (includeDeleted ? true : !r.deleted)).filter((r) => canSee(r, table)).filter((r) => matches(r, where));
  rows.sort((a, b) => {
    const av = a[order] ?? 0, bv = b[order] ?? 0;
    return (av > bv ? 1 : av < bv ? -1 : 0) * (desc ? -1 : 1);
  });
  return { rows: rows.slice(offset, offset + limit).map((r) => projectRow(table, r)), total: rows.length };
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
    if (row && !row.deleted && canSee(row, table)) out.push(projectRow(table, row));
  }
  return out;
}

export async function byIndex(table, name, value, limit = 10000) {
  const a = need();
  const visible = (row) => Boolean(row && !row.deleted && canSee(row, table));
  if (typeof a.byIndex === 'function') {
    // 适配器先按索引定位，再在权限过滤后应用 limit，避免私有记录占满结果页。
    const r = await a.byIndex(table, name, value, limit, visible);
    if (r !== null) return r.map((row) => projectRow(table, row));
  }
  const all = await a.all(table);
  return all.filter((row) => visible(row) && (Array.isArray(row[name]) ? row[name].includes(value) : row[name] === value))
    .slice(0, limit).map((row) => projectRow(table, row));
}

export async function scan(table, { index = null, desc = true, offset = 0, limit = 100 } = {}) {
  const a = need();
  const visible = (row) => Boolean(row && !row.deleted && canSee(row, table));
  if (typeof a.scan === 'function') {
    const r = await a.scan(table, { index, desc, offset, limit, filter: visible });
    if (r !== null) return r.map((row) => projectRow(table, row));
  }
  const all = (await a.all(table)).filter(visible);
  const key = index || 'updatedAt';
  all.sort((x, y) => ((x[key] ?? 0) > (y[key] ?? 0) ? 1 : (x[key] ?? 0) < (y[key] ?? 0) ? -1 : 0) * (desc ? -1 : 1));
  return all.slice(offset, offset + limit).map((row) => projectRow(table, row));
}

/* ---------------- 写 ---------------- */

export async function put(table, obj) {
  const a = need();
  const now = Date.now();
  const base = await (obj.id ? a.get(table, obj.id) : null);

  if (table === 'user') {
    if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能修改账号数据');
    for (const k of Object.keys(obj)) {
      if (k === 'id') continue;
      if (AUTH_SECRET_FIELDS.has(k) || !ADMIN_WRITABLE_USER_FIELDS.has(k)) {
        throw fail('E_FORBIDDEN', `账号字段 ${k} 只能通过 auth/account 的专用接口修改`);
      }
    }
  }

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
  const row = await need().get(table, id_);
  if (!row || !canSee(row, table)) throw fail('E_NOT_FOUND', '没有这条数据');
  if (table === 'user' && actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能删除账号');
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
  if (table === 'user' && actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能恢复账号');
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
  return all.filter((r) => r.deleted && canSee(r, table))
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0)).map((r) => projectRow(table, r));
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

/* ---------------- 受控"硬操作"（绕过软删与可见性） ----------------
 * source 参数不再是授权凭证：普通调用方无法通过传入 source 绕过检查。
 * 备份恢复、云同步回放、文件版班级同步各有明确命名的专用入口。 */

/** 所有者/管理员直接原样写入内容行（不含跨用户同步与备份）。 */
export async function hardPut(table, row) {
  if (!row?.id) throw fail('E_VALIDATION', '硬写入缺少记录 ID');
  if (!SYSTEM_TABLES.has(table) && !row?.ownerId) {
    throw fail('E_VALIDATION', `硬写入 ${table} 时缺少 ownerId`);
  }
  if (SYSTEM_TABLES.has(table)) {
    if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能硬写系统数据');
  } else if (OWNED.has(table)) {
    if (actor.role === 'student') throw fail('E_FORBIDDEN', '学生不能使用通用硬写入入口');
    if (actor.role !== 'admin' && row.ownerId !== actor.id) throw fail('E_FORBIDDEN', '不能硬写入他人拥有的数据');
  } else if (actor.role !== 'admin') {
    throw fail('E_FORBIDDEN', '只有管理员能硬写入此类数据');
  }
  return need().put(table, row);
}

/** 备份恢复专用：仅管理员，保留认证字段等完整行。 */
export async function restorePut(table, row) {
  if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能恢复备份');
  if (!row?.id) throw fail('E_VALIDATION', `恢复 ${table} 时缺少记录 ID`);
  return need().put(table, row);
}

async function teacherSeesRecord(row) {
  if (row.assignmentId) {
    const a = await need().get('assignment', row.assignmentId);
    if (a && !a.deleted && a.ownerId === actor.id) return true;
  }
  return false;
}

/** 云同步回放专用：只接受同步实体，并按角色/归属/班级重新校验，不能凭 source 冒充。 */
export async function syncApplyEntity(table, row) {
  if (!row?.id) throw fail('E_VALIDATION', '云同步回放缺少记录 ID');
  if (!SYNC_TABLES.has(table)) throw fail('E_FORBIDDEN', '云同步回放不允许写入此类数据');
  if (!actor.id) throw fail('E_AUTH', '云同步回放前必须登录');
  if (!row.ownerId) throw fail('E_VALIDATION', `回放 ${table} 时缺少 ownerId`);

  const existing = await need().get(table, row.id).catch(() => null);
  const owner = existing?.ownerId ?? row.ownerId;
  if (actor.role !== 'admin' && existing?.ownerId && row.ownerId !== existing.ownerId) {
    throw fail('E_FORBIDDEN', '回放不能改写已有记录的归属');
  }
  if (!existing && (table === 'attempt' || table === 'assignmentSubmission')) {
    const assignment = row.assignmentId ? await need().get('assignment', row.assignmentId).catch(() => null) : null;
    if (!assignment) throw fail('E_FORBIDDEN', '作答/提交必须挂在已存在的作业上');
  }

  if (actor.role === 'student') {
    if (row.ownerId !== actor.id && table !== 'assignment') throw fail('E_FORBIDDEN', '学生只能回放自己的作答/提交');
    if (table === 'assignment') {
      // 学生可以接收服务端下发的作业，但只能落到自己确实在的本地班；
      // 未完成映射的作业先以待绑定状态保存，界面上不可见。
      if (!row.classMappingPending) {
        const ids = (row.classIds ?? []).map(String);
        let member = false;
        for (const cid of ids) {
          const cls = await need().get('class', cid).catch(() => null);
          if (cls && (cls.members ?? []).some((m) => m.studentId === actor.id)) { member = true; break; }
        }
        if (!member) throw fail('E_FORBIDDEN', '学生只能接收自己班级的作业');
      }
    }
  } else if (actor.role === 'teacher') {
    if (table === 'assignment' && owner !== actor.id) throw fail('E_FORBIDDEN', '不能回放他人布置的作业');
    if ((table === 'attempt' || table === 'assignmentSubmission') && owner !== actor.id && !(await teacherSeesRecord(row))) {
      throw fail('E_FORBIDDEN', '不能回放不属于自己班级/作业的学情数据');
    }
  } else if (actor.role !== 'admin') {
    throw fail('E_FORBIDDEN', '没有权限回放云同步数据');
  }
  return need().put(table, row);
}

function mergeClassMembers(base = [], incoming = []) {
  const map = new Map();
  for (const m of base) if (m?.studentId) map.set(m.studentId, m);
  for (const m of incoming) if (m?.studentId) map.set(m.studentId, m);  // 同一学生以后到的为准
  return [...map.values()];
}

/**
 * 文件版班级同步专用：教师只能新增/更新自己管理的班级，不能伪造 teacherIds；
 * 成员按 studentId 并集合并（跨设备加人不会互相抹掉），邀请码冲突时保留本地码。
 */
export async function applyClassSync(row) {
  if (!row?.id) throw fail('E_VALIDATION', '班级同步缺少记录 ID');
  if (!actor.id) throw fail('E_AUTH', '请先登录再同步班级');
  const a = need();
  const existing = await a.get('class', row.id);
  if (actor.role === 'admin') return a.put('class', row);
  if (actor.role !== 'teacher') throw fail('E_FORBIDDEN', '只有老师/管理员能同步班级');
  if (!existing) {
    const incomingOwners = (row.teacherIds ?? []).map(String);
    if (incomingOwners.length && !incomingOwners.includes(actor.id)) {
      throw fail('E_FORBIDDEN', '不能导入其他老师的班级');
    }
    return a.put('class', { ...row, teacherIds: [actor.id] });
  }
  if (!(existing.teacherIds ?? []).includes(actor.id)) throw fail('E_FORBIDDEN', '不能同步其他老师的班级');
  const teacherIds = [...new Set([...(existing.teacherIds ?? []), actor.id])];
  let joinCode = row.joinCode ?? existing.joinCode;
  if (joinCode && joinCode !== existing.joinCode) {
    const all = await a.all('class');
    const clash = all.some((c) => c.id !== row.id && !c.deleted
      && String(c.joinCode ?? '').toUpperCase() === String(joinCode).toUpperCase());
    if (clash) joinCode = existing.joinCode;
  }
  const members = mergeClassMembers(existing.members ?? [], row.members ?? []);
  return a.put('class', { ...existing, ...row, teacherIds, joinCode, members });
}

/** 文件版同步统一入口：班级走专用归属合并，作业三表走云同步校验，其余按所有者硬写。 */
export async function applySyncRow(table, row) {
  if (table === 'class') return applyClassSync(row);
  if (SYNC_TABLES.has(table)) return syncApplyEntity(table, row);
  return hardPut(table, row);
}

/** 登录前按班级码解析班级：只给 auth/class 的登录流程使用，返回完整行但不外泄给通用读取。 */
export async function resolveClassByJoinCode(code) {
  const target = String(code ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
  if (!target) return null;
  const a = need();
  let rows = null;
  if (typeof a.byIndex === 'function') rows = await a.byIndex('class', 'joinCode', target, 4);
  if (!rows || !rows.length) rows = await a.all('class');
  const row = rows.find((r) => !r.deleted && !r.archivedAt
    && String(r.joinCode ?? '').toUpperCase().replace(/[^0-9A-F]/g, '') === target) ?? null;
  if (!row) return null;
  // 登录前只回进班必需的字段，不把邀请码/教师归属等原始行交给调用方。
  return {
    id: row.id,
    name: row.name,
    grade: row.grade ?? '',
    members: (row.members ?? []).map((m) => ({ studentId: m.studentId, name: m.name, studentNo: m.studentNo ?? '' })),
  };
}

/* ---------------- user 专用窄接口（auth/account 使用） ----------------
 * 这些接口有意不按当前 actor 校验（登录发生在拿到身份之前）。PWA 同源 JS 不是恶意脚本
 * 沙箱；它们的作用是把认证/账号管理从通用读写里分离出来，真正的跨账号边界在云端服务端。 */

export async function countUsers() {
  const all = await need().all('user');
  return all.filter((r) => !r.deleted).length;
}

export async function getUserAuth(id) {
  const row = await need().get('user', id);
  return row && !row.deleted ? row : null;
}

export async function findUserAuthByAccount(account) {
  if (!account) return null;
  const all = await need().all('user');
  return all.find((r) => !r.deleted && r.account === account) ?? null;
}

const CREDENTIAL_PATCH_FIELDS = new Set(['salt', 'iterations', 'passwordHash', 'mustChangePassword', 'failedCount', 'lockedUntil', 'status']);

export async function updateUserCredentials(id, patch = {}) {
  for (const k of Object.keys(patch)) {
    if (k !== 'id' && !CREDENTIAL_PATCH_FIELDS.has(k)) throw fail('E_FORBIDDEN', `凭据字段 ${k} 不允许在这里修改`);
  }
  const base = await need().get('user', id);
  if (!base) throw fail('E_NOT_FOUND', '没有这个账号');
  await need().put('user', { ...base, ...patch, id });
  return true;
}

export async function resetUserLoginState(id) {
  const base = await need().get('user', id);
  if (!base) throw fail('E_NOT_FOUND', '没有这个账号');
  await need().put('user', { ...base, failedCount: 0, lockedUntil: 0, id });
  return true;
}

/**
 * 建账号专用入口：
 *  - mode 'admin'（默认）：必须有管理员身份；
 *  - mode 'bootstrap'：仅当系统里还没有任何账号时允许，首次管理员初始化；
 *  - mode 'student-join'：只建学生，且必须在给定班级名单里存在该 studentId。
 */
export async function createUserRow(row, opts = {}) {
  const mode = opts.mode ?? 'admin';
  if (!row?.role) throw fail('E_VALIDATION', '账号缺少角色');
  if (mode === 'bootstrap') {
    if ((await countUsers()) > 0) throw fail('E_CONFLICT', '已经初始化过了');
  } else if (mode === 'student-join') {
    if (row.role !== 'student') throw fail('E_FORBIDDEN', '只有学生能通过进班建档');
    const cls = await need().get('class', opts.classId);
    if (!cls || !(cls.members ?? []).some((m) => m.studentId === opts.studentId)) {
      throw fail('E_FORBIDDEN', '学生不在班级名单里，不能建档');
    }
  } else if (actor.role !== 'admin') {
    throw fail('E_FORBIDDEN', '只有管理员能创建账号');
  }
  const id = row.id ?? uid('u');
  const now = Date.now();
  await need().put('user', {
    v: 1, rev: 1, createdAt: now, deleted: false,
    ...row, id, updatedAt: now,
  });
  return id;
}

export async function updateStudentClass(studentId, classId) {
  const cls = await need().get('class', classId);
  if (!cls || !(cls.members ?? []).some((m) => m.studentId === studentId)) {
    throw fail('E_FORBIDDEN', '学生不在班级名单里');
  }
  const base = await need().get('user', studentId);
  if (!base) throw fail('E_NOT_FOUND', '没有这个学生账号');
  const classIds = [...new Set([...(base.classIds ?? []), classId])];
  await need().put('user', { ...base, classIds, id: studentId });
  return true;
}

export async function removeStudentClass(studentId, classId) {
  const base = await need().get('user', studentId).catch(() => null);
  if (!base) return false;
  const classIds = (base.classIds ?? []).map(String).filter((x) => x !== String(classId));
  await need().put('user', { ...base, classIds, id: studentId });
  return true;
}

export async function moveStudentClass(studentId, fromClassId, toClassId) {
  const base = await need().get('user', studentId).catch(() => null);
  if (!base) return false;
  const keep = (base.classIds ?? []).map(String).filter((x) => x !== String(fromClassId));
  const classIds = [...new Set([...keep, String(toClassId)])];
  await need().put('user', { ...base, classIds, id: studentId });
  return true;
}

/** 备份导出：仅管理员，返回包含认证字段的原始行。 */
export async function exportRowsRaw(table, { includeDeleted = true } = {}) {
  if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能导出原始数据');
  const all = await need().all(table);
  return includeDeleted ? all : all.filter((r) => !r.deleted);
}

/** 只读用户姓名表：公共题库显示共享人用，不含账号等敏感字段。 */
export async function userNames() {
  const all = await need().all('user');
  const out = new Map();
  for (const r of all) if (!r.deleted) out.set(r.id, r.name || '老师');
  return out;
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