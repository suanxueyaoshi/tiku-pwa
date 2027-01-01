// 测试期本地存储：SQLite 主存储 + JSON 兼容快照；生产切 PostgreSQL 时保持同一接口。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const file = process.env.STATE_FILE || join(process.cwd(), 'server', 'data', 'state.json');
const empty = {
  users: [], classes: [], members: [], questions: [],
  assignments: [], submissions: [], attempts: [],
  changes: [], presence: [], files: [], backups: [], settings: [], audit: [], seq: 0, sessions: [],
};
let state = empty;

const pgDir = process.env.PGLITE_DIR || join(dirname(file), 'pglite');
let pg = null;
if (process.env.STORE === 'pglite') {
  const { PGlite } = await import('@electric-sql/pglite');
  pg = new PGlite(pgDir);
  await pg.exec('CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
  const row = await pg.query('SELECT json FROM app_state WHERE id=1');
  if (row.rows?.[0]?.json) state = { ...empty, ...JSON.parse(row.rows[0].json) };
}
const dbFile = process.env.DB_FILE || file.replace(/\.json$/i, '.db');
if (resolve(dbFile) === resolve(file)) throw new Error('STATE_FILE 与 DB_FILE 不能指向同一文件，请把 STATE_FILE 改成 .json 结尾');
const strictStoragePreflight = process.env.STRICT_STORAGE_PREFLIGHT === '1';
let db = null;
if (!pg) {
  if (!strictStoragePreflight) mkdirSync(dirname(dbFile), { recursive: true });
  try {
    db = new DatabaseSync(dbFile);
    if (!strictStoragePreflight) {
      // 兼容普通开发模式；安全启动器必须先预检，随后以 strict 模式禁止 DDL。
      db.exec('CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
    }
  } catch (error) {
    if (strictStoragePreflight) throw error;
    // 普通开发模式保留旧版 JSON 兜底；安全启动器绝不允许静默切换。
    db = null;
  }
}
function load() {
  if (pg) return;
  try {
    const row = db.prepare('SELECT json FROM state WHERE id=1').get();
    if (!row?.json) throw new Error('SQLite 状态记录缺失');
    const parsed = JSON.parse(String(row.json));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('SQLite 状态记录结构无效');
    state = { ...empty, ...parsed };
  } catch (error) {
    if (strictStoragePreflight) throw new Error(`严格存储预检模式下 SQLite 读取失败：${error.message}`);
    if (!existsSync(file)) return;
    try { state = { ...empty, ...JSON.parse(readFileSync(file, 'utf8')) }; }
    catch { state = empty; }
  }
}
let saveTimer = null; let dirty = false;
function flush() {
  if (pg || !dirty) return;
  dirty = false;
  mkdirSync(dirname(file), { recursive: true });
  const json = JSON.stringify(state);
  try {
    db.prepare('INSERT INTO state(id,json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(json);
  } catch (error) {
    if (strictStoragePreflight) throw error;
    // 仅普通开发模式保留历史 JSON 兼容回退；安全启动器绝不切换数据源。
    writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
    return;
  }
  writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
}
function save() {
  dirty = true;
  if (pg) {
    pg.query('INSERT INTO app_state(id,json) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET json=excluded.json', [JSON.stringify(state)]).catch(() => {});
    return;
  }
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 200);
  saveTimer.unref?.();
}
process.on('beforeExit', flush);
process.on('SIGINT', () => { flush(); process.exit(0); });
if (!pg) load();

export const now = () => new Date().toISOString();
export const uid = () => randomUUID();
export const hashPassword = (password) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(String(password), salt, 64).toString('hex')}`;
};
export const verifyPassword = (password, stored) => {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const got = scryptSync(String(password), salt, 64);
  return got.length === Buffer.from(hash, 'hex').length && timingSafeEqual(got, Buffer.from(hash, 'hex'));
};

const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
export function createSession(user) {
  const nowMs = Date.now();
  state.sessions = state.sessions.filter((x) => !x.expiresAt || x.expiresAt > nowMs);
  const token = randomBytes(32).toString('hex');
  state.sessions.push({ token, userId: user.id, role: user.role, createdAt: now(), expiresAt: Date.now() + SESSION_TTL });
  save();
  return token;
}
export function sessionUser(token) {
  const s = state.sessions.find((x) => x.token === token);
  if (!s) return null;
  if (s.expiresAt && s.expiresAt < Date.now()) return null;
      return state.users.find((u) => u.id === s.userId && u.status !== 'disabled' && !u.disabled && u.role === s.role) ?? null;
}
export function destroySession(token) {
  state.sessions = state.sessions.filter((x) => x.token !== token);
  save();
}
export function destroySessionsForUser(userId) {
  state.sessions = state.sessions.filter((x) => x.userId !== userId);
  save();
}

export const users = {
  byName: (username) => {
    const key = String(username ?? '').normalize('NFKC').trim();
    return state.users.find((u) => String(u.username ?? '').normalize('NFKC').trim() === key);
  },
  byId: (id) => state.users.find((u) => u.id === id),
  add(u) { state.users.push(u); save(); return u; },
  update(id, patch) { const u = users.byId(id); if (u) Object.assign(u, patch); save(); return u; },
};

export const classes = {
  byId: (id) => state.classes.find((c) => c.id === id),
  byCode: (code) => state.classes.find((c) => c.code === code && c.active),
  add(c) { state.classes.push(c); save(); return c; },
  update(id, patch) { const c = classes.byId(id); if (c) Object.assign(c, patch); save(); return c; },
  listByTeacher: (teacherId) => state.classes.filter((c) => c.teacherId === teacherId),
};

export const members = {
  add(m) {
    if (!state.members.some((x) => x.classId === m.classId && x.userId === m.userId)) state.members.push(m);
    save();
  },
  forClass: (classId) => state.members.filter((m) => m.classId === classId),
  remove(classId, userId) {
    const before = state.members.length;
    state.members = state.members.filter((m) => !(m.classId === classId && m.userId === userId));
    if (state.members.length !== before) save();
    return before - state.members.length;
  },
  isMember: (classId, userId) => state.members.some((m) => m.classId === classId && m.userId === userId),
};

// 题目：payload 完整保存；rev 用于冲突；deleted 软删
export const questions = {
  get: (id) => state.questions.find((q) => q.id === id),
  listByClass: (classId) => state.questions.filter((q) => q.classId === classId && !q.deleted),
};

/**
 * 作业链路三张表。与 questions 同构（id/ownerId/classId/rev/deleted/payload），
 * 这样 pushChanges/pullChanges 的冲突与游标逻辑可以共用；差异只在「谁能写」。
 *  - assignment：老师布置，老师写
 *  - attempt：学生作答，学生写（ownerId=学生）
 *  - assignmentSubmission：学生交卷，学生写（ownerId=学生；老师靠同班可见读汇总）
 */
const ENTITY_TABLES = {
  question: 'questions',
  assignment: 'assignments',
  attempt: 'attempts',
  assignmentSubmission: 'submissions',
};
/** 学生能写自己的作业数据，但永远不能写题目/布置作业 */
const STUDENT_WRITABLE = new Set(['attempt', 'assignmentSubmission']);
const tableFor = (entity) => state[ENTITY_TABLES[entity]];

/**
 * 写入鉴权。题目/作业=老师才有写权；作答/提交=本人写。
 * 先鉴权再组冲突详情，避免非 owner 用错误 baseRev 读到别人的 payload。
 */
function canWrite(entity, user, row, payload) {
  if (entity === 'question' || entity === 'assignment') {
    if (user.role === 'student') return 'student_read_only';
    if (row && row.ownerId !== user.id) return 'not_owner';
    return null;
  }
  if (STUDENT_WRITABLE.has(entity)) {
    // 学生交自己的；老师/管理员可代写（补录/迁移），但必须落在明确的学生 id 上
    const owner = row?.ownerId ?? payload?.ownerId ?? payload?.studentId;
    if (!owner) return 'missing_owner';
    if (user.role === 'student' && owner !== user.id) return 'not_owner';
    return null;
  }
  return 'unsupported_entity';
}

function normalizeClassIds(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((x) => String(x || '')).filter(Boolean))];
}

/** 读取一条记录自身权威的班级归属，不再把旧记录班级与本次提交并集。 */
function classIdsOf(row) {
  if (!row) return [];
  if (Array.isArray(row.classIds)) return normalizeClassIds(row.classIds);
  if (row.classId) return normalizeClassIds([row.classId]);
  if (row.payload) {
    if (Array.isArray(row.payload.classIds)) return normalizeClassIds(row.payload.classIds);
    if (row.payload.classId) return normalizeClassIds([row.payload.classId]);
  }
  return [];
}

/** 本次推送显式声明的班级：classIds 数组（含空数组清空）优先，其次 classId/payload 同名字段。 */
function incomingClassIds(change, payload) {
  if (Array.isArray(change?.classIds)) return { provided: true, ids: normalizeClassIds(change.classIds) };
  if (change && Object.prototype.hasOwnProperty.call(change, 'classId')) {
    return { provided: true, ids: change.classId ? normalizeClassIds([change.classId]) : [] };
  }
  if (payload && Array.isArray(payload.classIds)) return { provided: true, ids: normalizeClassIds(payload.classIds) };
  if (payload && Object.prototype.hasOwnProperty.call(payload, 'classId')) {
    return { provided: true, ids: payload.classId ? normalizeClassIds([payload.classId]) : [] };
  }
  return { provided: false, ids: [] };
}

export function pushChanges(user, list) {
  const accepted = [];
  const conflicts = [];
  const rejected = [];
  for (const c of list) {
    const entity = String(c.entity || 'question');
    const table = tableFor(entity);
    if (!table) { rejected.push({ entity, entityId: String(c.entityId ?? ''), reason: 'unsupported_entity' }); continue; }
    const id = String(c.entityId || c.payload?.id || '');
    if (!id) { rejected.push({ entity, entityId: '', reason: 'missing_id' }); continue; }
    const old = table.find((x) => x.id === id);
    const reason = canWrite(entity, user, old, c.payload ?? {});
    if (reason) { rejected.push({ entity, entityId: id, reason }); continue; }
    // 班级归属：显式新值整体替换旧班级（含空数组清空），绝不把旧班级并集沿用。
    const oldClassIds = classIdsOf(old);
    const incoming = incomingClassIds(c, c.payload ?? {});
    const rowClassIds = incoming.provided ? incoming.ids : oldClassIds;
    const rowClassId = rowClassIds[0] ?? null;
    // 改班/移除班级时，非管理员必须同时属于旧班级与新班级的全部班级。
    if (user.role !== 'admin') {
      const requiredIds = normalizeClassIds([...oldClassIds, ...rowClassIds]);
      if (requiredIds.length && !requiredIds.every((cid) => members.isMember(cid, user.id))) {
        rejected.push({ entity, entityId: id, reason: 'not_member' }); continue;
      }
    }
    if ((entity === 'question' || entity === 'assignment') && c.payload?.ownerId && c.payload.ownerId !== (old?.ownerId ?? user.id)) {
      rejected.push({ entity, entityId: id, reason: 'owner_mismatch' }); continue;
    }
    if (STUDENT_WRITABLE.has(entity)) {
      const owner = old?.ownerId ?? c.payload?.ownerId ?? c.payload?.studentId;
      if (!rowClassIds.length) { rejected.push({ entity, entityId: id, reason: 'missing_class' }); continue; }
      // 历史作答/提交的班级归属在创建时固定，更新时不得改写到其他班级。
      if (old && incoming.provided &&
          (rowClassIds.length !== oldClassIds.length || rowClassIds.some((cid, i) => cid !== oldClassIds[i]))) {
        rejected.push({ entity, entityId: id, reason: 'class_replacement_forbidden' }); continue;
      }
      if (c.payload?.ownerId && c.payload?.studentId && c.payload.ownerId !== c.payload.studentId) {
        rejected.push({ entity, entityId: id, reason: 'owner_mismatch' }); continue;
      }
      // 教师代写也只能写入确实属于目标班级的学生，不能凭客户端传入的 studentId 跨班代写。
      if (!owner || !rowClassIds.some((cid) => members.isMember(cid, owner))) {
        rejected.push({ entity, entityId: id, reason: 'student_not_in_class' }); continue;
      }
      if ((entity === 'attempt' || entity === 'assignmentSubmission') && c.payload?.assignmentId) {
        const assignment = state.assignments.find((x) => x.id === c.payload.assignmentId && !x.deleted);
        const assignmentClassIds = assignment ? classIdsOf(assignment) : [];
        // 全校作业（assignment 没有任何 classIds）允许学生用本人所在班提交；
        // 指定了班级的作业则必须与目标班有交集。
        const schoolWide = Boolean(assignment) && assignmentClassIds.length === 0;
        if (!assignment || (!schoolWide && !rowClassIds.some((cid) => assignmentClassIds.includes(cid)))) {
          rejected.push({ entity, entityId: id, reason: 'assignment_class_mismatch' }); continue;
        }
      }
    }
    if (old && Number(c.baseRev ?? 0) !== Number(old.rev)) {
      conflicts.push({ entity, entityId: id, local: c.payload, cloud: old.payload, cloudRev: old.rev, localAt: c.payload?.updatedAt ?? null, cloudAt: old.updatedAt });
      continue;
    }
    const rev = old ? old.rev + 1 : 1;
    const owner = old?.ownerId ?? (entity === 'question' || entity === 'assignment' ? user.id : (c.payload?.ownerId ?? c.payload?.studentId ?? user.id));
    // payload 必须自带 ownerId/classId：对端 applyPullChanges 走受控同步入口，
    // 它要求每条内容行有归属（否则"谁都看不见"），不能只放在 row 外层。
    const payloadBase = c.op === 'delete'
      ? { ...(old?.payload ?? {}), deleted: true, rev }
      : { ...(c.payload ?? {}), rev };
    // ownerId 在 payload 与服务端记录中保持一致，客户端不能在更新时改写归属。
    payloadBase.ownerId = owner;
    if (entity === 'assignmentSubmission' && payloadBase.studentId) payloadBase.studentId = owner;
    if (rowClassIds.length) { payloadBase.classIds = rowClassIds; payloadBase.classId = rowClassId; }
    else if (incoming.provided || oldClassIds.length) { payloadBase.classIds = []; payloadBase.classId = null; }
    else if (!payloadBase.classId && rowClassId) payloadBase.classId = rowClassId;
    const row = {
      id, ownerId: owner, classId: rowClassId, classIds: rowClassIds,
      subject: entity === 'question' ? (c.payload?.subject ?? old?.subject ?? 'math') : undefined,
      rev, updatedAt: now(), deleted: Boolean(c.op === 'delete'),
      payload: payloadBase,
    };
    if (old) Object.assign(old, row); else table.push(row);
    state.seq += 1;
    state.changes.push({ seq: state.seq, userId: user.id, entity, entityId: id, rev, op: c.op === 'delete' ? 'delete' : 'upsert', payload: row.payload, classId: row.classId, classIds: row.classIds, createdAt: now() });
    accepted.push({ entity, entityId: id, rev });
  }
  save();
  return { accepted, conflicts, rejected, pushCursor: state.seq };
}

export function pullChanges(user, cursor = 0) {
  const rows = state.changes.filter((c) => {
    if (c.seq <= Number(cursor || 0)) return false;
    if (user.role === 'admin') {
      // 管理员明确获准查看教师私有题目；这不等于可下载学生作答、提交或作业数据。
      if (c.entity !== 'question') return false;
      const table = tableFor(c.entity);
      const current = table?.find((x) => x.id === c.entityId);
      const ownerId = current?.ownerId ?? c.payload?.ownerId;
      const owner = state.users.find((x) => x.id === ownerId);
      return owner?.role === 'teacher';
    }
    if (c.entity === 'question') {
      const table = tableFor('question');
      const current = table?.find((x) => x.id === c.entityId);
      const payload = current?.payload ?? c.payload ?? {};
      const ownerId = current?.ownerId ?? payload.ownerId;
      const visibility = payload.visibility ?? current?.visibility ?? 'private';
      // 教师只接收自己的私有题或校本共享题；学生只接收校本共享题，
      // 且后续仍必须通过当前班级成员关系检查，不能拿到教师私有题。
      if (user.role === 'teacher' && ownerId === user.id) return true;
      if (!['teacher', 'student'].includes(user.role) || visibility !== 'school') return false;
      const owner = state.users.find((x) => x.id === ownerId);
      if (owner?.role !== 'teacher') return false;
    }
    // 学生始终可以在新设备取回自己的历史作答/提交，即使已转班或退班；
    // 但绝不能借此读取同学记录。作业/班级等其他实体仍要求当前成员关系。
    if (user.role === 'student' && STUDENT_WRITABLE.has(c.entity)) {
      return (c.payload?.ownerId ?? c.payload?.studentId) === user.id;
    }
    // 无班级归属的私有记录只允许原提交者同步；有班级归属的记录，
    // 每次 pull 都必须重新验证当前成员关系，不能因曾经由本人提交就绕过退班/移除。
    const ids = classIdsOf(c);
    if (!ids.length) return c.userId === user.id;
    if (!ids.some((cid) => members.isMember(cid, user.id))) return false;
    // 实体当前归属已经迁出本班时（例如作业从 A 班改到 B 班），旧版本变更不再下发给旧班；
    // 历史作答/提交自身 classIds 未变，仍按原班归属与成员关系保护。
    const table = tableFor(c.entity);
    const current = table?.find((x) => x.id === c.entityId);
    if (current) {
      const currentIds = classIdsOf(current);
      // 当前实体已不再属于任何班级时，也必须撤回其旧班级变更；不能因 currentIds 为空而放行历史版本。
      if (!currentIds.some((cid) => members.isMember(cid, user.id))) return false;
    }
    // 教师只能接收仍在其原班名单中的学生学情；学生转班/退班/被移出后，
    // 旧班教师不能继续从云端拉取其历史作答和提交。
    if (user.role === 'teacher' && STUDENT_WRITABLE.has(c.entity)) {
      const studentId = c.payload?.ownerId ?? c.payload?.studentId;
      // 必须是同一个班同时满足“教师在任、学生在籍”。
      // 分别检查两个 some() 会让教师 A 班 + 学生 B 班的多班记录被错误放行。
      if (!studentId || !ids.some((cid) =>
        members.isMember(cid, user.id) && members.isMember(cid, studentId)
      )) return false;
    }
    // 经过上述班级与学生归属检查后，教师可接收当前班级学情。
    return true;
  });
  return { changes: rows, cursor: state.seq };
}

export function touchPresence(user, deviceId = 'unknown') {
  const row = state.presence.find((p) => p.userId === user.id && p.deviceId === deviceId);
  if (row) row.lastSeen = now(); else state.presence.push({ userId: user.id, deviceId, role: user.role, lastSeen: now() });
  // 在线状态是易失数据：只改内存，不每次写盘；超过 500 行时顺手清过期项。
  if (state.presence.length > 500) {
    const cutoff = Date.now() - 5 * 60 * 1000;
    state.presence = state.presence.filter((p) => new Date(p.lastSeen).getTime() >= cutoff).slice(-500);
  }
}
export function presenceCount() {
  const cutoff = Date.now() - 5 * 60 * 1000;
  const active = state.presence.filter((p) => new Date(p.lastSeen).getTime() >= cutoff);
  const byUser = new Map();
  for (const p of active) if (!byUser.has(p.userId)) byUser.set(p.userId, p.role);
  const roles = { teacher: 0, student: 0, admin: 0 };
  for (const role of byUser.values()) if (roles[role] != null) roles[role] += 1;
  return { total: byUser.size, roles };
}

export const files = {
  get: (id) => state.files.find((f) => f.id === id),
  add(f) { state.files.push(f); save(); return f; },
  update(id, patch) { const f = files.get(id); if (f) Object.assign(f, patch); save(); return f; },
  remove(id) { const index = state.files.findIndex((f) => f.id === id); if (index < 0) return false; state.files.splice(index, 1); save(); return true; },
};

// 用户私有 KV（试题篮等 UI 状态）：按 userId + key 隔离，带 rev 乐观锁。
// 与 questions 的 changes/seq 机制分开，避免把 UI 状态塞进业务同步流。
state.settings = state.settings ?? [];
export const settings = {
  get: (userId, key) => state.settings.find((s) => s.userId === userId && s.key === key) ?? null,
  // baseRev 缺省表示"强制覆盖"（首次登录拉云端用不到写，正常写都带 baseRev）
  put(userId, key, payload, baseRev) {
    const old = settings.get(userId, key);
    if (old && baseRev != null && Number(baseRev) !== Number(old.rev)) {
      return { conflict: true, cloud: old.payload ?? {}, cloudRev: old.rev, updatedAt: old.updatedAt };
    }
    const rev = old ? Number(old.rev) + 1 : 1;
    const row = { userId, key, payload, rev, updatedAt: now() };
    if (old) Object.assign(old, row); else state.settings.push(row);
    save();
    return { ok: true, rev, updatedAt: row.updatedAt };
  },
};

export const backups = {
  add(b) { state.backups.push(b); save(); return b; },
  list: () => state.backups.slice().reverse(),
  listBy: (userId) => state.backups.filter((b) => b.by === userId).reverse(),
  get: (id) => state.backups.find((b) => b.id === id),
};

export function validSnapshot(next) {
  if (!next || typeof next !== 'object') return false;
  for (const k of ['users', 'classes', 'members', 'questions', 'assignments', 'submissions', 'attempts', 'changes', 'presence', 'files', 'backups', 'settings', 'sessions']) {
    if (!Array.isArray(next[k])) return false;
  }
  return typeof next.seq === 'number';
}

export const audit = {
  add(event) {
    state.audit.unshift({ id: uid(), at: now(), ...event });
    if (state.audit.length > 5000) state.audit.length = 5000;
    save();
    return state.audit[0];
  },
  list: (limit = 100) => state.audit.slice(0, Math.max(1, Math.min(500, Number(limit) || 100))),
};

export function snapshot() { return state; }
export function restoreState(next) {
  if (!validSnapshot(next)) throw new Error('bad_backup');
  state = { ...empty, ...next };
  save();
}
/** 测试清理用：关闭本地 SQLite 句柄，避免 Windows 临时目录删除时 EBUSY。 */
export function closeStorage() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  dirty = false;
  try { db?.close(); } catch { /* 忽略重复关闭 */ }
  db = null;
}
