// 门卫 auth · 批 1（手机号 + 密码，不接短信 —— D56）
// 合同：contracts/02-auth.md
// 铁律：密码只存加盐哈希；报错不区分账号/密码；停用与改密立即失效。

import * as data from '../data/index.js';
import { normalizeCode, isCodeValid } from '../class/code.js';
import { MSG } from '../../ui/copy.js';
import { IS_LITE } from '../../edition.js';
import { announceAuthSessionChanged } from './events.js';

export const id = 'auth';
export const label = '门卫（账号）';
export const batch = 1;

const KEY = 'session';
const DAY = 24 * 60 * 60 * 1000;
// 内部授权端口只能由数据模块在求值期单向交付一次；var 保证在循环依赖求值顺序下
// 数据模块先交付时不会被模块体初始化覆盖。普通模块没有领取或重复绑定的入口。
var INTERNAL_AUTH;
export function bindAuthTrust(port) {
  if (INTERNAL_AUTH) throw fail('E_FORBIDDEN', '认证内部授权已绑定，拒绝重复绑定');
  if (!port || typeof port !== 'object' || !Object.isFrozen(port) || Object.getPrototypeOf(port) !== null) {
    throw fail('E_FORBIDDEN', '认证内部授权对象无效');
  }
  INTERNAL_AUTH = port;
  return true;
}
// 本机会话与云端会话统一 30 天（产品决策）。曾经有「记住我」勾选框，
// 但两个分支的天数相同、控件毫无作用，已移除；不要再引入无效果的长会话开关。
export const SESSION_DAYS = 30;
const MAX_FAILED = 5;
const LOCK_MS = 10 * 60 * 1000;
const ITERATIONS = 150000;
const MIN_PW = 8;

const enc = new TextEncoder();

/* ---------------- 密码学（WebCrypto，浏览器与 Node 都有） ---------------- */

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function hashPassword(password, saltBytes, iterations = ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    key,
    256,
  );
  return b64(new Uint8Array(bits));
}

function randomSalt() {
  return crypto.getRandomValues(new Uint8Array(16));
}

function weak(password) {
  if (typeof password !== 'string' || password.length < MIN_PW) return true;
  if (/^\d+$/.test(password)) return true;
  return false;
}

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/* ---------------- 账号 ---------------- */

export async function countUsers() {
  await data.open();
  return data.countUsers();
}

/** 仅内部使用：校验并生成账号行（含密码哈希）；不直接写库。 */
async function prepareUserRecord({ role, name, account, password, mustChangePassword = true } = {}) {
  await data.open();
  if (!['admin', 'teacher', 'student'].includes(role)) throw fail('E_VALIDATION', '角色不对');
  if (role !== 'student') {
    if (!/^1\d{10}$/.test(account ?? '')) throw fail('E_VALIDATION', '账号要填 11 位手机号');
    if (!password) password = randomPassword();
    if (weak(password)) throw fail('E_WEAK_PASSWORD', '密码至少 8 位，且不能全是数字');
  }
  if (account) {
    const exists = await data.findUserAuthByAccount(account, INTERNAL_AUTH);
    if (exists) throw fail('E_CONFLICT', '这个手机号已经建过账号了');
  }

  const salt = randomSalt();
  const row = {
    role,
    name: name?.trim() || account,
    account: account ?? null,
    salt: b64(salt),
    iterations: ITERATIONS,
    passwordHash: password ? await hashPassword(password, salt) : null,
    mustChangePassword: Boolean(mustChangePassword),
    failedCount: 0,
    lockedUntil: 0,
    status: 'active',
  };
  return { row, account, initialPassword: password ?? null };
}

/** 普通建号入口必须恢复并验证真实管理员会话。 */
export async function createUser(input) {
  const s = await session();
  if (!s || s.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能创建账号');
  const prepared = await prepareUserRecord(input);
  const id = await data.createAdminUserRecord(INTERNAL_AUTH, prepared.row);
  return { id, account: prepared.account, initialPassword: prepared.initialPassword };
}

function randomPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = crypto.getRandomValues(new Uint8Array(10));
  return [...buf].map((n) => chars[n % chars.length]).join('');
}

/* ---------------- 登录 ---------------- */

async function findByAccount(account) {
  return data.findUserAuthByAccount(account, INTERNAL_AUTH);
}

async function verify(user, password) {
  return (await hashPassword(password, unb64(user.salt), user.iterations ?? ITERATIONS)) === user.passwordHash;
}

async function startSession(user) {
  const session = {
    id: KEY, v: 1,
    userId: user.id, role: user.role, name: user.name,
    mustChangePassword: Boolean(user.mustChangePassword),
    credentialEpoch: Number(user.credentialEpoch) || 0,
    expiresAt: Date.now() + SESSION_DAYS * DAY,
    createdAt: Date.now(),
  };
  await data.saveSessionSetting(INTERNAL_AUTH, session);
  data.setActor(INTERNAL_AUTH, { id: user.id, role: user.role, name: user.name });
  setCurrentSession({ user: { id: user.id, name: user.name, role: user.role }, role: user.role });
  announceAuthSessionChanged();
  return session;
}

/** 老师/管理员登录：手机号 + 密码 */
export async function loginTeacher({ account, password }) {
  await data.open();
  const user = await findByAccount(account ?? '');
  // 不管账号存不存在，都走一遍哈希，避免通过耗时猜账号
  const dummySalt = 'AAAAAAAAAAAAAAAAAAAAAA==';
  if (!user) {
    await hashPassword(password ?? '', unb64(dummySalt));
    throw fail('E_AUTH', '账号或密码不对');
  }
  if (user.status !== 'active') throw fail('E_DISABLED', '账号已停用');
  if (user.lockedUntil && user.lockedUntil > Date.now()) throw fail('E_LOCKED', '错误次数过多，请 10 分钟后再试');
  if (user.role === 'student') throw fail('E_FORBIDDEN', '学生请从学生入口进');

  const ok = await verify(user, password ?? '');
  if (!ok) {
    const failedCount = (user.failedCount ?? 0) + 1;
    const lockedUntil = failedCount >= MAX_FAILED ? Date.now() + LOCK_MS : 0;
    await data.updateUserCredentials(user.id, { failedCount, lockedUntil }, INTERNAL_AUTH);
    throw fail(lockedUntil ? 'E_LOCKED' : 'E_AUTH', lockedUntil ? '错误次数过多，请 10 分钟后再试' : '账号或密码不对');
  }

  await data.updateUserCredentials(user.id, { failedCount: 0, lockedUntil: 0 }, INTERNAL_AUTH);
  return { user: { id: user.id, name: user.name, role: user.role }, session: await startSession(user) };
}

/* ---------------- 登录前的最少名单查询 ---------------- */

/**
 * 学生登录页只需要班级名称和可供点选的学生名单。
 * 通过认证模块内部授权读取，绝不把通用 class 表或邀请码交给页面。
 */
const studentCodeHits = new Map();
const STUDENT_CODE_MAX = 8;
const STUDENT_CODE_WINDOW = 10 * 60 * 1000;
function studentCodeBlocked(code) {
  const rec = studentCodeHits.get(code);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) { studentCodeHits.delete(code); return false; }
  return rec.count >= STUDENT_CODE_MAX;
}
function studentCodeFail(code) {
  const now = Date.now();
  const rec = studentCodeHits.get(code);
  if (!rec || now > rec.resetAt) {
    studentCodeHits.set(code, { count: 1, resetAt: now + STUDENT_CODE_WINDOW });
  } else {
    rec.count += 1;
  }
  if (studentCodeHits.size > 500) {
    for (const [key, val] of studentCodeHits) if (now > val.resetAt) studentCodeHits.delete(key);
  }
}
export async function resolveStudentRoster(joinCode) {
  await data.open();
  const code = normalizeCode(joinCode);
  if (!isCodeValid(code)) throw fail('E_AUTH', MSG.codeInvalid);
  if (studentCodeBlocked(code)) throw fail('E_AUTH', '尝试次数过多，请 10 分钟后再试');
  const cls = await data.resolveClassByJoinCode(code, INTERNAL_AUTH);
  if (!cls) { studentCodeFail(code); throw fail('E_AUTH', MSG.codeNotFound); }
  return {
    id: cls.id,
    name: cls.name,
    grade: cls.grade ?? '',
    members: (cls.members ?? []).map((m) => ({
      studentId: m.studentId,
      name: m.name,
      studentNo: m.studentNo ?? '',
    })),
  };
}

/* ---------------- 学生进班（班级码 + 名单点自己） ---------------- */

export async function loginStudent({ joinCode, studentId }) {
  await data.open();
  const code = normalizeCode(joinCode);
  if (!isCodeValid(code)) throw fail('E_AUTH', MSG.codeInvalid);
  // 登录前按班级码走专用解析：普通 class 读取不向未登录者暴露邀请码和花名册。
  if (studentCodeBlocked(code)) throw fail('E_AUTH', '尝试次数过多，请 10 分钟后再试');
  const cls = await data.resolveClassByJoinCode(code, INTERNAL_AUTH);
  if (!cls) { studentCodeFail(code); throw fail('E_AUTH', MSG.codeNotFound); }

  const member = (cls.members ?? []).find((m) => m.studentId === studentId);
  if (!member) { studentCodeFail(code); throw fail('E_AUTH', '名单里没有这个人'); }
  studentCodeHits.delete(code);

  // 数据层再用班级码/名单/身份三重校验并建档或加入班级；不接受普通 mode 字符串。
  await data.joinStudentByCode(INTERNAL_AUTH, { joinCode: code, classId: cls.id, studentId });

  let session;
  if (IS_LITE) {
    // 单机版：会话只存内存，刷新回本机老师；actor 仍要切到学生，作答才记在学生名下。
    session = {
      id: KEY, v: 1, userId: studentId, role: 'student', name: member.name,
      mustChangePassword: false,
      credentialEpoch: 0,
      expiresAt: Date.now() + SESSION_DAYS * DAY,
      createdAt: Date.now(),
    };
    liteStudentSession = {
      user: { id: studentId, name: member.name, role: 'student', classIds: [cls.id] },
      role: 'student', expiresAt: session.expiresAt, mustChangePassword: false,
    };
    data.setActor(INTERNAL_AUTH, { id: studentId, role: 'student', name: member.name });
    setCurrentSession(liteStudentSession);
    announceAuthSessionChanged();
  } else {
    session = await startSession(
      { id: studentId, role: 'student', name: member.name, mustChangePassword: false },
    );
  }
  return { user: { id: studentId, name: member.name, role: 'student' }, session, klass: { id: cls.id, name: cls.name } };
}
/* ---------------- 会话 ---------------- */

/**
 * 单机离线版的学生身份：只存内存，刷新即回本机老师。
 * 默认体验不变（打开就是老师）；只有老师主动切过去才生效。
 * loginStudent 本身不判 edition，直接把学生会话写到这里即可。
 */
let liteStudentSession = null;

/** 切回本机老师（单机版专用，静默生效不弹 toast）；线上版禁止借此伪造教师身份。 */
export function exitLocalStudent() {
  if (!IS_LITE) throw fail('E_FORBIDDEN', '仅为单机版身份切换入口');
  liteStudentSession = null;
  const out = {
    user: { id: 'local-teacher', name: '本机老师', role: 'teacher', classIds: [] },
    role: 'teacher', expiresAt: Date.now() + DAY, mustChangePassword: false,
  };
  data.setActor(INTERNAL_AUTH, { id: out.user.id, role: 'teacher', name: out.user.name });
  setCurrentSession(out);
  announceAuthSessionChanged();
  return out;
}

export async function session() {
  // 单机离线版：没有账号体系，打开即用，默认恒为「本机老师」，不弹登录页。
  // 老师主动切到学生时，loginStudent 会把会话放到 liteStudentSession，这里优先认它。
  if (IS_LITE) {
    await data.open();
    if (liteStudentSession && liteStudentSession.expiresAt > Date.now()) {
      data.setActor(INTERNAL_AUTH, { id: liteStudentSession.user.id, role: 'student', name: liteStudentSession.user.name });
      setCurrentSession(liteStudentSession);
      return liteStudentSession;
    }
    if (liteStudentSession) liteStudentSession = null; // 过期即丢弃
    return exitLocalStudent();
  }
  await data.open();
  const s = await data.getSessionSetting(INTERNAL_AUTH).catch(() => null);
  if (!s || !s.userId) {
    // 其他标签页可能刚刚退出；会话消失时必须同时清除本标签页内存中的旧 actor。
    data.setActor(INTERNAL_AUTH, { id: null, role: 'guest', name: '未登录' });
    setCurrentSession(null);
    return null;
  }
  if (s.expiresAt < Date.now()) { await logout(); return null; }

  const user = await data.getUserAuth(s.userId, INTERNAL_AUTH);
  if (!user || user.status !== 'active') { await logout(); return null; }
  // 改角色 / 改密码后，旧会话里存的 role 会与用户表不一致 → 立即失效
  if (user.role !== s.role || Number(user.credentialEpoch || 0) !== Number(s.credentialEpoch || 0)) { await logout(); return null; }

  data.setActor(INTERNAL_AUTH, { id: user.id, role: user.role, name: user.name });
  const out = { user: { id: user.id, name: user.name, role: user.role, classIds: user.classIds ?? [] }, role: user.role, expiresAt: s.expiresAt, mustChangePassword: Boolean(user.mustChangePassword) };
  setCurrentSession(out);
  return out;
}

export async function logout() {
  await data.open();
  await data.clearSessionSetting(INTERNAL_AUTH).catch(() => {});
  currentSession = null;
  if (IS_LITE) { exitLocalStudent(); return; } // 单机版退出回到本机老师，不留 guest 真空
  data.setActor(INTERNAL_AUTH, { id: null, role: 'guest', name: '未登录' });
  announceAuthSessionChanged();
}

/* ---------------- 改密 / 重置 ---------------- */

export async function changePassword(oldPassword, newPassword) {
  const s = await session();
  if (!s) throw fail('E_AUTH', '请先登录');
  if (weak(newPassword)) throw fail('E_WEAK_PASSWORD', '密码至少 8 位，且不能全是数字');

  const user = await data.getUserAuth(s.user.id, INTERNAL_AUTH);
  if (!user) throw fail('E_NOT_FOUND', '没有这个账号');
  if (user.passwordHash && !(await verify(user, oldPassword ?? ''))) throw fail('E_AUTH', '原密码不对');

  const salt = randomSalt();
  await data.updateUserCredentials(user.id, {
    salt: b64(salt),
    passwordHash: await hashPassword(newPassword, salt),
    mustChangePassword: false,
  }, INTERNAL_AUTH);
  // 改密后要求重新登录；清除共享会话并通知其他标签页立即撤销旧身份。
  await logout();
  return { ok: true };
}

/** 管理员重置：生成临时密码，被重置的人下次登录必须改 */
export async function adminResetPassword(userId) {
  const s = await session();
  if (!s || s.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能重置密码');
  const target = await data.getUserAuth(userId, INTERNAL_AUTH);
  if (!target) throw fail('E_NOT_FOUND', '没有这个账号');

  const initialPassword = randomPassword();
  const salt = randomSalt();
  await data.updateUserCredentials(userId, {
    salt: b64(salt),
    passwordHash: await hashPassword(initialPassword, salt),
    mustChangePassword: true,
    failedCount: 0,
    lockedUntil: 0,
  }, INTERNAL_AUTH);
  announceAuthSessionChanged();
  return { initialPassword };
}

/** 管理员解除登录锁定：必须验证真实管理员会话，普通模块不能直接清他人锁定状态。 */
export async function adminClearLoginLock(userId) {
  const s = await session();
  if (!s || s.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能清除登录锁定');
  await data.resetUserLoginState(userId, INTERNAL_AUTH);
  return { ok: true };
}

/* ---------------- 权限 ---------------- */

/**
 * 纯函数，不抛错。resource 里只看 ownerId / visibility。
 * 铁律：管理员也不能改别人内容（D34）——只能移交。
 */
export function can(action, resource = {}) {
  const s = currentSession;
  if (!s) return false;
  const { role, user } = s;

  if (action === 'manage_user' || action === 'manage_quota' || action === 'manage_backup') return role === 'admin';
  if (action === 'view_audit') return role === 'admin';
  if (action === 'view_all_stats') return role === 'admin';

  if (action === 'view') {
    if (resource.ownerId && resource.ownerId === user.id) return true;
    if (resource.visibility === 'school') return true;
    return false;
  }
  if (action === 'edit' || action === 'delete') {
    if (role === 'student') return false;
    return Boolean(resource.ownerId) && resource.ownerId === user.id;   // 管理员也不行
  }
  if (action === 'answer' || action === 'view_own') return role === 'student' || role === 'teacher';
  return false;
}

/* ---------------- 会话缓存（供 can 同步查） ---------------- */

let currentSession = null;

function setCurrentSession(s) {
  currentSession = s ? { user: s.user, role: s.role ?? s.user.role } : null;
}

/** 首次启动：系统里没有任何账号时，由使用者自己创建管理员。 */
let bootstrapChain = Promise.resolve();

/**
 * 首次启动：系统里没有任何账号时，由使用者自己创建管理员。
 * 认证层与数据层双重串行 + 原子检查；数据层内部再次确认账号总数为 0 后才写入，
 * 不接受普通字符串 mode，也不允许并发抢占创建多个首位管理员。
 */
export function bootstrapAdmin(input) {
  const run = async () => {
    await data.open();
    if ((await data.countUsers()) > 0) throw fail('E_CONFLICT', '已经初始化过了');
    const prepared = await prepareUserRecord({ ...input, role: 'admin', mustChangePassword: false });
    const id = await data.bootstrapFirstAdminRecord(INTERNAL_AUTH, prepared.row);
    return { id, account: prepared.account, initialPassword: prepared.initialPassword };
  };
  bootstrapChain = bootstrapChain.then(run, run);
  return bootstrapChain;
}

export function describe() {
  return { id, label, batch, implemented: true };
}
