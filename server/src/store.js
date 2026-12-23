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
// 运行诊断：记录运行时实际生效的存储来源，不能仅凭 db 对象存在就认定数据来源。
// - pglite：STORE=pglite 且 PGlite 实例化成功，主存储为 PGlite 目录
// - sqlite：SQLite 打开且读取成功（严格存储预检模式下只会是这个状态，失败则拒绝启动）
// - json：SQLite 不可用或读取失败后，普通开发模式实际回退到 JSON 快照
let activeStorageType = pg ? 'pglite' : (db ? 'sqlite' : 'json');
function load() {
  if (pg) return;
  try {
    const row = db.prepare('SELECT json FROM state WHERE id=1').get();
    // 新建 SQLite 数据库尚无 state 行是正常的首次启动，不代表 SQLite 失效。
    // 保持空状态并继续使用 SQLite；只有查询/解析真正异常时才进入 JSON 回退。
    if (!row?.json) {
      // An empty SQLite database may be newly created beside an existing JSON
      // snapshot. Preserve and load that snapshot before treating this as a
      // genuinely empty first run; otherwise the next write could overwrite it.
      if (existsSync(file)) {
        try {
          const snapshot = JSON.parse(readFileSync(file, 'utf8'));
          if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
            throw new Error('JSON 状态快照结构无效');
          }
          state = { ...empty, ...snapshot };
        } catch {
          state = empty;
        }
        activeStorageType = 'json';
        return;
      }
      state = empty;
      activeStorageType = 'sqlite';
      return;
    }
    const parsed = JSON.parse(String(row.json));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('SQLite 状态记录结构无效');
    state = { ...empty, ...parsed };
    activeStorageType = 'sqlite';
  } catch (error) {
    if (strictStoragePreflight) throw new Error(`严格存储预检模式下 SQLite 读取失败：${error.message}`);
    if (!existsSync(file)) { activeStorageType = 'json'; return; }
    activeStorageType = 'json';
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
    activeStorageType = 'sqlite';
  } catch (error) {
    if (strictStoragePreflight) throw error;
    // 仅普通开发模式保留历史 JSON 兼容回退；安全启动器绝不切换数据源。
    activeStorageType = 'json';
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
  return state.users.find((u) => u.id === s.userId && !u.disabled) ?? null;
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
  byName: (username) => state.users.find((u) => u.username === username),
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
    // 班级成员校验：同班才看得到；老师布置/学生提交都必须带自己所在的班
    if (c.classId && !members.isMember(c.classId, user.id)) { rejected.push({ entity, entityId: id, reason: 'not_member' }); continue; }
    if (old && Number(c.baseRev ?? 0) !== Number(old.rev)) {
      conflicts.push({ entity, entityId: id, local: c.payload, cloud: old.payload, cloudRev: old.rev, localAt: c.payload?.updatedAt ?? null, cloudAt: old.updatedAt });
      continue;
    }
    const rev = old ? old.rev + 1 : 1;
    const owner = old?.ownerId ?? (entity === 'question' || entity === 'assignment' ? user.id : (c.payload?.ownerId ?? c.payload?.studentId ?? user.id));
    const rowClassId = c.classId ?? old?.classId ?? null;
    // payload 必须自带 ownerId/classId：对端 applyPullChanges 走 hardPut，
    // 它要求每条内容行有归属（否则"谁都看不见"），不能只放在 row 外层。
    const payloadBase = c.op === 'delete'
      ? { ...(old?.payload ?? {}), deleted: true, rev }
      : { ...(c.payload ?? {}), rev };
    if (!payloadBase.ownerId) payloadBase.ownerId = owner;
    if (!payloadBase.classId && rowClassId) payloadBase.classId = rowClassId;
    const row = {
      id, ownerId: owner, classId: rowClassId,
      subject: entity === 'question' ? (c.payload?.subject ?? old?.subject ?? 'math') : undefined,
      rev, updatedAt: now(), deleted: Boolean(c.op === 'delete'),
      payload: payloadBase,
    };
    if (old) Object.assign(old, row); else table.push(row);
    state.seq += 1;
    state.changes.push({ seq: state.seq, userId: user.id, entity, entityId: id, rev, op: c.op === 'delete' ? 'delete' : 'upsert', payload: row.payload, classId: row.classId, createdAt: now() });
    accepted.push({ entity, entityId: id, rev });
  }
  save();
  return { accepted, conflicts, rejected, pushCursor: state.seq };
}

export function pullChanges(user, cursor = 0) {
  const rows = state.changes.filter((c) => c.seq > Number(cursor || 0) && (c.userId === user.id || (c.classId && members.isMember(c.classId, user.id))));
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

// 只读运行诊断：回报运行时实际生效的存储类型与路径，绝不返回任何业务数据/密钥。
// storageType=json 时没有在用中的数据库文件（dbFile=null），只有 JSON 状态文件；
// pglite 模式 dbFile 是 PGlite 目录；sqlite 模式 dbFile 是实际 SQLite 文件。
export function runtimeStorage() {
  const type = activeStorageType;
  return {
    storageType: type,
    dbFile: type === 'pglite' ? resolve(pgDir) : (type === 'sqlite' ? resolve(dbFile) : null),
    stateFile: resolve(file),
  };
}
export function restoreState(next) {
  if (!validSnapshot(next)) throw new Error('bad_backup');
  state = { ...empty, ...next };
  save();
}
