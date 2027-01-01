// 提库云同步客户端：登录、班级码、push/pull、冲突、会话过期处理。
import * as bank from '../bank/index.js';
import * as data from '../data/index.js';
import * as classMapping from '../class/mapping.js';
import * as search from '../search/index.js';
import { applyPullChanges } from './apply.js';
import { CLOUD_AUTH_EXPIRED, CLOUD_AUTH_RESTORED } from './events.js';
export { CLOUD_AUTH_EXPIRED, CLOUD_AUTH_RESTORED } from './events.js';

const KEY = 'tiku.cloud.config';
// 旧版本在本地预览时把 server 写死成 8787，页面 CSP 的 connect-src 'self' 会直接拦掉。
const LEGACY_LOCAL_SERVERS = new Set(['http://127.0.0.1:8787', 'http://localhost:8787']);

/** 一律同源：本地由 dev-server 把 /api/* 转发到 8787，线上由 Caddy 反代，行为一致。 */
export function defaultServer(loc = globalThis.location) {
  try {
    if (loc?.origin && /^https?:\/\//.test(loc.origin)) return loc.origin;
  } catch { /* 非浏览器环境（自检脚本）走本地默认 */ }
  return 'http://127.0.0.1:8787';
}
const DEFAULT_SERVER = defaultServer();

const cfg = () => {
  const base = { server: DEFAULT_SERVER, authExpired: false };
  let saved;
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return base; }
  const merged = { ...base, ...saved };
  // 老配置自动纠正为当前站点，不用老师手动去设置页点「恢复默认」。
  try {
    const loc = globalThis.location;
    if (loc?.origin && LEGACY_LOCAL_SERVERS.has(String(merged.server))) merged.server = loc.origin;
  } catch { /* 没有 location（Node 自检）时保留原值 */ }
  return merged;
};
function notify(type) {
  try {
    if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
      globalThis.dispatchEvent(new globalThis.CustomEvent(type));
    }
  } catch { /* 非浏览器环境忽略 */ }
}
const saveCfg = (patch) => {
  const prev = cfg();
  const next = { ...prev, ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  if (prev.authExpired && next.authExpired === false) notify(CLOUD_AUTH_RESTORED);
  return next;
};
export async function raw(path, opts = {}) { return api(path, opts); }

/** 会话过期的唯一出口：清凭据、留下持久标记、广播给外壳更新状态与重登入口。 */
function expireAuth() {
  saveCfg({ token: null, user: null, authExpired: true });
  notify(CLOUD_AUTH_EXPIRED);
}
function authExpiredError() {
  const e = new Error('云端登录已过期，请到云同步页重新登录');
  e.status = 401;
  e.code = 'login_required';
  return e;
}

async function api(path, { method = 'GET', body, token, timeout = 15000, allowExpired = false } = {}) {
  const c = cfg();
  const sentToken = token || c.token;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  let res;
  try {
    res = await fetch(c.server + path, {
    method,
    headers: { 'content-type': 'application/json', ...(sentToken ? { authorization: `Bearer ${sentToken}` } : {}) },
    body: body == null ? undefined : JSON.stringify(body),
    signal: ac.signal,
    });
  } catch (e) {
    const msg = e.name === 'AbortError' ? `服务器无响应（${Math.round(timeout / 1000)} 秒超时）` : '连不上同步服务器';
    const err = new Error(msg);
    err.code = 'network_error';
    throw err;
  } finally { clearTimeout(timer); }
  const data = await res.json().catch(() => ({}));
  // 只有「带 token 且服务端明确说 login_required」才算会话过期；
  // 登录接口的 bad_login 也是 401，不能误清凭据。
  if (res.status === 401 && data.error === 'login_required' && sentToken && !allowExpired) {
    expireAuth();
    throw authExpiredError();
  }
  if (!res.ok) {
    const e = new Error(data.error || `HTTP ${res.status}`);
    e.status = res.status;
    e.code = data.error;
    throw e;
  }
  return data;
}

export function state() { return cfg(); }
export function setServer(server) {
  const url = String(server || '').replace(/\/$/, '');
  if (!/^https?:\/\//.test(url)) throw new Error('服务器地址要以 http:// 或 https:// 开头');
  saveCfg({ server: url, token: null, user: null, class: null, cursor: 0, authExpired: false });
  return url;
}
export async function registerTeacher(name, username, password, inviteCode = '') {
  const r = await api('/api/teacher/register', { method: 'POST', body: { name, username, password, inviteCode } });
  saveCfg({ token: r.token, user: r.user, authExpired: false });
  return r;
}
export async function bootstrapAdmin(name, username, password, code) {
  const r = await api('/api/admin/bootstrap', { method: 'POST', body: { name, username, password, code } });
  saveCfg({ token: r.token, user: r.user, authExpired: false });
  return r;
}
export const admin = {
  overview: () => api('/api/admin/overview'),
  users: () => api('/api/admin/users'),
  createUser: (body) => api('/api/admin/users', { method: 'POST', body }),
  setStatus: (id, status) => api('/api/admin/users/' + globalThis.encodeURIComponent(id) + '/status', { method: 'POST', body: { status } }),
  resetPassword: (id) => api('/api/admin/users/' + globalThis.encodeURIComponent(id) + '/reset-password', { method: 'POST', body: {} }),
  classes: () => api('/api/admin/classes'),
  createClass: (body) => api('/api/admin/classes', { method: 'POST', body }),
  archiveClass: (id) => api('/api/admin/classes/' + globalThis.encodeURIComponent(id) + '/archive', { method: 'POST', body: {} }),
  audit: (limit = 100) => api('/api/admin/audit?limit=' + limit),
};
export async function logout() {
  try { await api('/api/logout', { method: 'POST', body: {}, allowExpired: true }); } catch { /* 已过期也算退出 */ }
  saveCfg({ token: null, user: null, authExpired: false });
}
export async function loginTeacher(username, password) {
  const r = await api('/api/teacher/login', { method: 'POST', body: { username, password } });
  saveCfg({ token: r.token, user: r.user, authExpired: false });
  return r;
}
export async function changePassword(oldPassword, newPassword) {
  const r = await api('/api/account/change-password', { method: 'POST', body: { oldPassword, newPassword } });
  saveCfg({ token: r.token, user: r.user, authExpired: false });
  return r;
}
const STUDENT_KEYS = 'tiku.student.keys.v1';
function studentKeyId(code, name, studentNo) {
  return [String(code || '').trim().toUpperCase(), String(name || '').trim(), String(studentNo || '').trim()].join('\u0001');
}
function readStudentKey(id) {
  try { return JSON.parse(localStorage.getItem(STUDENT_KEYS) || '{}')[id] || ''; } catch { return ''; }
}
function saveStudentKey(id, key) {
  if (!id || !key) return;
  try {
    const map = JSON.parse(localStorage.getItem(STUDENT_KEYS) || '{}');
    map[id] = key;
    const keys = Object.keys(map).slice(-200);
    const next = {}; for (const k of keys) next[k] = map[k];
    localStorage.setItem(STUDENT_KEYS, JSON.stringify(next));
  } catch { /* 隐私模式忽略 */ }
}

export async function joinStudent(code, name, studentNo = '', joinCode = '') {
  const normalizedCode = String(code || '').trim().toUpperCase();
  const id = studentKeyId(normalizedCode, name, studentNo);
  const body = { code: normalizedCode, name, studentNo, joinCode: String(joinCode || '').trim().toUpperCase() };
  const saved = readStudentKey(id);
  if (saved) body.studentKey = saved;
  const r = await api('/api/student/join', { method: 'POST', body });
  if (r.studentKey) saveStudentKey(id, r.studentKey);
  saveCfg({ token: r.token, user: r.user, class: r.class, authExpired: false });
  return r;
}
export async function resetStudentCredential(name, studentNo = '') {
  const c = cfg(); if (!c.class?.id) throw new Error('先建班级');
  return api('/api/classes/' + c.class.id + '/roster/reset', { method: 'POST', body: { name, studentNo } });
}
export async function getRoster() {
  const c = cfg(); if (!c.class?.id) return { roster: [] };
  return api('/api/classes/' + c.class.id + '/roster');
}
export async function setRoster(students) {
  const c = cfg(); if (!c.class?.id) throw new Error('先建班级');
  return api('/api/classes/' + c.class.id + '/roster', { method: 'POST', body: { students } });
}
export async function createClass(name) {
  const r = await api('/api/classes', { method: 'POST', body: { name } });
  saveCfg({ class: r.class });
  return r;
}

/**
 * 受控云端班级权威校验（仅由 mapping.bindClass 调用）：
 * 必须与当前本地登录身份一致、持有云端令牌，并实时向云端查询班级确实属于当前可管理范围。
 * 无法连接/无令牌返回 E_CLOUD_UNVERIFIED；账号不一致/学生/角色不一致拒绝；伪造或他人的班返回 false。
 */
export async function verifyCloudClassOwnership(cloudClassId, actor) {
  const c = cfg();
  const unverified = (message) => { const e = new Error(message); e.code = 'E_CLOUD_UNVERIFIED'; return e; };
  const forbidden = (message) => { const e = new Error(message); e.code = 'E_FORBIDDEN'; return e; };
  if (!c.token || !c.user?.id) throw unverified('云端登录状态不可用，无法验证班级归属');
  if (!actor?.id) throw forbidden('本地身份不可用，无法验证班级归属');
  if (c.user.role === 'student' || actor.role === 'student') throw forbidden('学生账号不能绑定班级');
  if (String(c.user.id) !== String(actor.id)) throw forbidden('云端登录账号与当前登录老师不一致，拒绝绑定');
  if ((c.user.role === 'admin') !== (actor.role === 'admin')) throw forbidden('云端与本地角色不一致，拒绝绑定');
  const isAdmin = c.user.role === 'admin';
  let r;
  try {
    r = isAdmin ? await api('/api/admin/classes') : await api('/api/classes');
  } catch (e) {
    throw unverified('无法确认云端班级归属：' + (e?.message || '云端校验失败'));
  }
  const list = Array.isArray(r?.classes) ? r.classes : [];
  const hit = list.find((x) => String(x.id) === String(cloudClassId));
  if (!hit) return false;
  if (!isAdmin && hit.teacherId != null && String(hit.teacherId) !== String(actor.id)) return false;
  return true;
}

/** 把本地班级绑定到云端班级。必须通过云端权威校验；没有显式绑定就不猜测、不用名称匹配。 */
export async function bindLocalClass(localClassId, cloudClassId = cfg().class?.id, options) {
  if (options && (typeof options === 'function' || 'verifyCloudClass' in options)) {
    throw Object.assign(new Error('不接受外部云端验证回调，绑定必须走受控云端验证流程'), { code: 'E_FORBIDDEN' });
  }
  const cloud = String(cloudClassId ?? '').trim();
  if (!cloud) throw new Error('缺少云端班级 ID，请先选择云端班级');
  return classMapping.bindClass(localClassId, cloud);
}
/** 本地表 ↔ 云端 entity：作业/作答/提交跟题目走同一条 push/pull 通道。 */
const ENTITY_TABLE = {
  question: 'question',
  assignment: 'assignment',
  attempt: 'attempt',
  assignmentSubmission: 'assignmentSubmission',
};

function uniqueIds(ids) {
  return [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '')).filter(Boolean))];
}

/**
 * 一行数据应使用的云端班级 ID：
 * - 有本地 classIds 时，本地 classIds 是唯一权威来源，按当前映射实时换算；
 *   从云端拉取留下的 cloudClassIds 不再作为推送依据（本地改班后自然失效）。
 * - 没有本地 classIds 且仍是未映射的云端待绑定行时，沿用其原始 cloudClassIds，
 *   既不猜班也不把空列表当全校。
 */
async function cloudClassIdsForRow(row, map) {
  const localIds = uniqueIds(row.classIds);
  if (localIds.length) return classMapping.mapLocalIds(map, localIds);
  if (row.classMappingPending && Array.isArray(row.cloudClassIds) && row.cloudClassIds.length) {
    return { mapped: uniqueIds(row.cloudClassIds), missing: [] };
  }
  return { mapped: [], missing: [] };
}

/** 把云端行映射回本地班级空间；未映射的显式标记 pending，绝不把空当全校。 */
async function localizeCloudRow(table, payload) {
  if (table !== 'assignment' && table !== 'attempt' && table !== 'assignmentSubmission') return payload;
  const map = await classMapping.readMap();
  const cloudIds = [...new Set([
    ...(Array.isArray(payload.classIds) ? payload.classIds : []),
    ...(payload.classId ? [payload.classId] : []),
  ].map(String).filter(Boolean))];
  if (!cloudIds.length) return payload;
  const { mapped, missing } = classMapping.mapCloudIds(map, cloudIds);
  return {
    ...payload,
    cloudClassIds: cloudIds,
    classIds: mapped,
    classMappingPending: missing.length > 0,
  };
}

/** 收集本地要推的作业数据。题目仍只推自己的；作答/提交只推本人的。 */
async function collectAssignmentChanges() {
  const c = cfg();
  const meId = c.user?.id;
  const map = await classMapping.readMap();
  const changes = [];
  const unmapped = [];
  const tables = [
    ['assignment', 'assignment'],
    ['attempt', 'attempt'],
    ['assignmentSubmission', 'assignmentSubmission'],
  ];
  const isStudent = c.user?.role === 'student';
  for (const [table, entity] of tables) {
    // 学生只能写自己的作答/提交：不能推作业（布置是老师的事），也不能推别人的成绩
    if (isStudent && entity === 'assignment') continue;
    const { rows } = await data.list(table, { limit: 5000 }).catch(() => ({ rows: [] }));
    for (const row of rows) {
      if (row.deleted) continue;
      // 作答/提交：只推本人写的，不把别人的成绩往自己账号下灌
      if (meId && entity !== 'assignment' && row.ownerId && row.ownerId !== meId) continue;
      let cloud = await cloudClassIdsForRow(row, map);
      // 作答/提交自己带本地 classIds 时以其为历史归属；只有旧数据确实没有本地班级时，
      // 才从所属作业继承（新作答/提交创建时就会写入当时的班级归属）。
      if (!uniqueIds(row.classIds).length && !cloud.mapped.length && !cloud.missing.length && row.assignmentId) {
        const a = await data.get('assignment', row.assignmentId).catch(() => null);
        if (a) cloud = await cloudClassIdsForRow(a, map);
      }
      // 本地班级尚未建立映射：明确跳过并在结果里标出，不能静默写成全校或错误班级。
      if (cloud.missing.length) {
        // 部分映射也不能推：只带已映射的班会让这条作业少发给未映射的班。
        unmapped.push({ entity, entityId: row.id, missing: cloud.missing });
        continue;
      }
      // 作答/提交必须有班级归属，服务端才能校验成员关系。
      if ((entity === 'attempt' || entity === 'assignmentSubmission') && !cloud.mapped.length) {
        unmapped.push({ entity, entityId: row.id, missing: ['<no-class>'] });
        continue;
      }
      const payload = { ...row, classId: cloud.mapped[0] ?? null, classIds: cloud.mapped };
      delete payload.cloudClassIds;
      delete payload.classMappingPending;
      changes.push({
        entity, entityId: row.id, op: 'upsert', baseRev: Number(row.rev || 0),
        classId: payload.classId, classIds: payload.classIds,
        payload,
      });
    }
  }
  return { changes, unmapped };
}

export async function pushMine() {
  const { rows } = await bank.list({ scope: 'mine', limit: 5000 });
  const changes = rows.map((q) => ({
    entity: 'question', entityId: q.id, op: 'upsert', baseRev: Number(q.rev || 0),
    classId: cfg().class?.id, payload: q,
  }));
  const collected = await collectAssignmentChanges();
  changes.push(...collected.changes);
  const r = await api('/api/sync/push', { method: 'POST', body: { changes } });
  for (const ok of r.accepted ?? []) await data.setSyncedRev(ok.entity, ok.entityId, ok.rev).catch(() => {});
  saveCfg({ lastPushAt: Date.now() });
  return { ...r, pushed: changes.length, unmapped: collected.unmapped };
}

/** 学生只推自己的作答与提交（题目/作业仍只读；服务端也有第二道闸） */
export async function pushAssignments() {
  const collected = await collectAssignmentChanges();
  const changes = collected.changes;
  if (!changes.length) return { pushed: 0, accepted: [], unmapped: collected.unmapped };
  const r = await api('/api/sync/push', { method: 'POST', body: { changes } });
  for (const ok of r.accepted ?? []) await data.setSyncedRev(ok.entity, ok.entityId, ok.rev).catch(() => {});
  saveCfg({ lastPushAt: Date.now() });
  return { ...r, pushed: changes.length, unmapped: collected.unmapped };
}

/** 云端题目必须走专用回放入口，保留原作者；普通 bank.save 会把新记录归到当前账号。 */
async function applyQuestionRow(row) {
  await data.syncApplyQuestion(row);
  const saved = await data.get('question', row.id).catch(() => null);
  if (saved) await search.indexQuestion(saved).catch(() => {});
}

/** 云端数据落本地：题目走专用归属保护入口；作业三表走受控云同步入口并映射班级 ID。 */
async function applyEntity(ch) {
  const table = ENTITY_TABLE[ch.entity] ?? 'question';
  const payload = ch.payload;
  if (!payload?.id) return;
  if (ch.entity === 'question') return applyQuestionRow(payload);
  const localized = await localizeCloudRow(table, { ...payload, id: ch.entityId, rev: Number(ch.rev || payload.rev || 1) });
  return data.syncApplyEntity(table, localized);
}

export async function pull() {
  const c = cfg();
  const cursor = Number(c.cursor || 0);
  const r = await api(`/api/sync/pull?cursor=${cursor}`);
  const { lastOk, failed } = await applyPullChanges(r.changes, {
    save: applyEntity,
    softDelete: async (ch) => {
      const table = ENTITY_TABLE[ch.entity] ?? 'question';
      const localized = await localizeCloudRow(table, { ...(ch.payload ?? {}), id: ch.entityId, deleted: true, deletedAt: Number(ch.payload?.deletedAt) || Date.now(), rev: Number(ch.rev || 1) });
      if (ch.entity === 'question') return data.syncApplyQuestionDelete(localized);
      await data.syncApplyEntity(table, localized);
    },
    setRev: async (ch) => { await data.setSyncedRev(ENTITY_TABLE[ch.entity] ?? 'question', ch.entityId, ch.rev); },
  });
  saveCfg({ cursor: lastOk ?? cursor });
  return { ...r, failed };
}
export async function resolveLocal(conflict) {
  const entity = String(conflict?.entity || 'question');
  const table = ENTITY_TABLE[entity];
  if (!table) throw new Error('不支持解决这种同步冲突');
  if (!conflict?.entityId || !conflict?.local || typeof conflict.local !== 'object') {
    throw new Error('冲突记录不完整，无法保留本机版本');
  }
  const local = conflict.local;
  if (!local.id || String(local.id) !== String(conflict.entityId)) {
    throw new Error('本机冲突记录 ID 与冲突项目不一致，已停止覆盖');
  }
  const change = {
    entity, entityId: conflict.entityId, op: local.deleted ? 'delete' : 'upsert',
    baseRev: Number(conflict.cloudRev || 0),
    payload: local,
  };
  if (Array.isArray(local.classIds)) change.classIds = local.classIds;
  else if (Object.prototype.hasOwnProperty.call(local, 'classId')) change.classId = local.classId;
  else if (entity === 'question') change.classId = cfg().class?.id;
  const r = await api('/api/sync/push', { method: 'POST', body: { changes: [change] } });
  for (const ok of r.accepted ?? []) {
    const acceptedTable = ENTITY_TABLE[ok.entity] ?? table;
    await data.setSyncedRev(acceptedTable, ok.entityId, ok.rev).catch(() => {});
  }
  return r;
}
export async function resolveCloud(conflict) {
  const entity = String(conflict?.entity || 'question');
  const table = ENTITY_TABLE[entity];
  const cloud = conflict?.cloud;
  if (!table || !conflict?.entityId || !cloud || typeof cloud !== 'object'
      || !cloud.id || String(cloud.id) !== String(conflict.entityId)) {
    throw new Error('云端冲突记录不完整或 ID 不匹配，已停止覆盖本机数据');
  }
  const cloudRev = Number(conflict.cloudRev ?? cloud.rev);
  if (!Number.isSafeInteger(cloudRev) || cloudRev < 1) {
    throw new Error('云端冲突版本号无效，已停止覆盖本机数据');
  }
  if (entity === 'question') {
    if (cloud.deleted) await data.syncApplyQuestionDelete({ ...cloud, rev: cloudRev });
    else await applyQuestionRow({ ...cloud, rev: cloudRev });
  } else {
    const localized = await localizeCloudRow(table, { ...cloud, rev: cloudRev });
    await data.syncApplyEntity(table, localized);
  }
  await data.setSyncedRev(table, conflict.entityId, cloudRev).catch(() => {});
  return { ok: true };
}
export async function uploadFile(file, { onProgress } = {}) {
  const c = cfg();
  const init = await api('/api/files/init', { method: 'POST', body: { name: file.name, size: file.size, mime: file.type || 'application/octet-stream', classId: c.class?.id } });
  const chunkSize = init.chunkSize || 8 * 1024 * 1024;
  let offset = 0;
  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    const res = await fetch(`${c.server}/api/files/${init.id}/chunk?offset=${offset}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/octet-stream' },
      body: file.slice(offset, end),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.error === 'login_required') { expireAuth(); throw authExpiredError(); }
    if (!res.ok) {
      const e = new Error(data.error || `HTTP ${res.status}`);
      e.status = res.status;
      throw e;
    }
    offset = data.received;
    onProgress?.(offset, file.size);
  }
  await api(`/api/files/${init.id}/complete`, { method: 'POST', body: {} });
  return { id: init.id, size: file.size, name: file.name };
}

export async function backup() {
  return api('/api/backup', { method: 'POST', body: {} });
}
export async function listBackups() {
  return api('/api/backups');
}
export async function restore(id) {
  return api('/api/restore/' + String(id), { method: 'POST', body: {} });
}

export async function presence(deviceId = 'pc') {
  return api('/api/presence', { method: 'POST', body: { deviceId } });
}
