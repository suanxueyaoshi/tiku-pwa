// 账号后台 account · 批 1
// 合同：contracts/03-account.md
// 铁律：只有管理员能用；不改老师内容（只能移交）；所有变更留审计。

import * as data from '../data/index.js';
import * as auth from '../auth/index.js';

export const id = 'account';
export const label = '账号后台';
export const batch = 1;
// 账号后台私有内部端口：由 data 模块求值期单向交付；普通模块不能伪造管理员视图状态。
var INTERNAL_ACCOUNT;
export function bindAccountTrust(port) {
  if (INTERNAL_ACCOUNT) throw fail('E_FORBIDDEN', '账号内部授权已绑定，拒绝重复绑定');
  if (!port || typeof port !== 'object' || !Object.isFrozen(port) || Object.getPrototypeOf(port) !== null) {
    throw fail('E_FORBIDDEN', '账号内部授权对象无效');
  }
  INTERNAL_ACCOUNT = port;
  return true;
}

/** 会被"移交"的表（只改归属，不碰内容） */
const TRANSFERABLE = ['question', 'material', 'paper', 'template', 'lecture', 'board', 'practice'];

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function mustAdmin() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  if (s.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能做这件事');
  return s;
}

function mask(account) {
  if (!account) return '';
  if (!/^1\d{10}$/.test(account)) return account;
  return account.slice(0, 3) + '****' + account.slice(7);
}

async function audit(action, target, before, after, reason = '') {
  const s = await auth.session();
  await data.put('audit', {
    at: Date.now(),
    actorId: s?.user?.id ?? null,
    actorName: s?.user?.name ?? '',
    action,
    targetType: 'user',
    targetId: target,
    before: before ?? null,
    after: after ?? null,
    reason,
  });
}

/* ---------------- 读 ---------------- */

export async function listUsers({ role, status, keyword } = {}) {
  await mustAdmin();
  const { rows } = await data.list('user', { limit: 500 });
  return rows
    .filter((u) => (role ? u.role === role : true))
    .filter((u) => (status ? u.status === status : true))
    .filter((u) => (keyword ? `${u.name}${u.account ?? ''}`.includes(keyword) : true))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      // 账号列表只暴露脱敏账号，不向普通模块/界面返回完整手机号。
      accountMasked: mask(u.account ?? ''),
      status: u.status ?? 'active',
      quota: u.quota ?? null,
      mustChangePassword: Boolean(u.mustChangePassword),
      classIds: u.classIds ?? [],
      createdAt: u.createdAt,
    }));
}

export async function auditLog({ limit = 100 } = {}) {
  await mustAdmin();
  const { rows } = await data.list('audit', { limit, order: 'at', desc: true });
  return rows;
}

/* ---------------- 写 ---------------- */

export async function createUser({ role, name, account, password }) {
  await mustAdmin();
  const res = await auth.createUser({ role, name, account, password, mustChangePassword: true });
  await audit('create_user', res.id, null, { role, name, account: mask(account) });
  return res;
}

export async function setRole(userId, role) {
  await mustAdmin();
  const user = await data.get('user', userId);
  if (!user) throw fail('E_NOT_FOUND', '没有这个账号');
  if (user.role === role) return { ok: true, changed: false };

  if (userId === (await auth.session())?.user?.id && role !== 'admin') throw fail('E_FORBIDDEN', '不能把当前登录的管理员账号降级');
  await data.accountUpdateUser(INTERNAL_ACCOUNT, userId, { role });
  await audit('set_role', userId, user.role, role);
  return { ok: true, changed: true };
}

export async function disable(userId, reason = '') {
  await mustAdmin();
  const user = await data.get('user', userId);
  if (!user) throw fail('E_NOT_FOUND', '没有这个账号');
  if (userId === (await auth.session())?.user?.id) throw fail('E_FORBIDDEN', '不能停用当前登录的管理员账号');
  if (user.role === 'admin' && (await countAdmins()) <= 1) {
    throw fail('E_FORBIDDEN', '这是最后一个管理员，停用后就没人能管了');
  }
  await data.accountUpdateUser(INTERNAL_ACCOUNT, userId, { status: 'disabled' });
  await audit('disable', userId, 'active', 'disabled', reason);
  return { ok: true };
}

/**
 * 删掉一个账号（软删：登录查不到，后端还能查到痕迹）。
 * 同时把这个学生从所有班级名单里摘掉，免得"名单里有人、账号却没了"。
 */
export async function removeUser(userId, reason = '') {
  const s = await mustAdmin();
  if (userId === s.user.id) throw fail('E_FORBIDDEN', '不能删自己');
  const user = await data.get('user', userId);
  if (!user) throw fail('E_NOT_FOUND', '没有这个账号');
  if (user.role === 'admin' && (await countAdmins()) <= 1) {
    throw fail('E_FORBIDDEN', '这是最后一个管理员，删了就没能管的人了');
  }

  // 从班级名单里摘掉
  const { rows: classes } = await data.list('class', { limit: 500 });
  let removedFrom = 0;
  for (const c of classes) {
    const members = c.members ?? [];
    // 学生有两种身份：① 名单点选时生成的 id（=userId）② 账号后台按手机号建的（id 不同，只能按学号/姓名兜底）
    const hit = (m) => m.studentId === userId
      || (user.studentNo && m.studentNo && m.studentNo === user.studentNo)
      || (!user.studentNo && m.name === user.name && !m.studentNo);
    if (!members.some(hit)) continue;
    await data.put('class', { id: c.id, members: members.filter((m) => !hit(m)) });
    removedFrom++;
  }

  await data.remove('user', userId);
  await audit('remove-user', userId, user.status ?? 'active', 'deleted', reason || `删除账号（从 ${removedFrom} 个班移除）`);
  return { ok: true, removedFrom };
}

/** 这个学生在哪些班里（班级管理删人时用来判断"还有没有班"） */
export async function classesOfStudent(studentId) {
  await mustAdmin();
  const { rows } = await data.list('class', { limit: 500 });
  return rows
    .filter((c) => (c.members ?? []).some((m) => m.studentId === studentId))
    .map((c) => ({ id: c.id, name: c.name }));
}

export async function enable(userId) {
  await mustAdmin();
  await data.accountUpdateUser(INTERNAL_ACCOUNT, userId, { status: 'active' });
  await auth.adminClearLoginLock(userId);
  await audit('enable', userId, 'disabled', 'active');
  return { ok: true };
}

async function countAdmins() {
  const { rows } = await data.list('user', { limit: 500 });
  return rows.filter((u) => u.role === 'admin' && u.status !== 'disabled').length;
}

export async function resetPassword(userId) {
  await mustAdmin();
  const res = await auth.adminResetPassword(userId);
  await audit('reset_password', userId, null, null);
  return res;
}

export async function setQuota(userId, points) {
  await mustAdmin();
  const n = Number(points);
  if (!Number.isFinite(n) || n < 0) throw fail('E_VALIDATION', '额度要填 0 或正整数');
  await data.put('user', { id: userId, quota: n === 0 ? null : n });
  await audit('set_quota', userId, null, n);
  return { ok: true, quota: n === 0 ? null : n };
}

/**
 * 移交：把 A 名下的内容转给 B。**不复制、不查看内容**，只改归属。
 * scope: 'bank' | 'class' | 'all'
 */
export async function transfer(fromUserId, toUserId, scope = 'all') {
  await mustAdmin();
  if (fromUserId === toUserId) throw fail('E_VALIDATION', '移交对象不能是本人');
  const [from, to] = await Promise.all([data.get('user', fromUserId), data.get('user', toUserId)]);
  if (!from) throw fail('E_NOT_FOUND', '移交来源账号不存在');
  if (from.role !== 'teacher' || from.deleted) throw fail('E_FORBIDDEN', '移交来源必须是教师账号');
  if (!to) throw fail('E_NOT_FOUND', '接收人不存在');
  if (to.role !== 'teacher' || to.status === 'disabled' || to.deleted) throw fail('E_FORBIDDEN', '接收人必须是正常启用的教师账号');

  const tables = scope === 'class' ? [] : (scope === 'bank' ? TRANSFERABLE : TRANSFERABLE);
  const result = [];
  for (const t of tables) {
    const r = await data.transferOwner(t, fromUserId, toUserId);
    if (r.moved) result.push(r);
  }

  // 班级：把该老师从 teacherIds 里换成接收人
  if (scope === 'class' || scope === 'all') {
    const { rows } = await data.list('class', { limit: 200 });
    let movedClasses = 0;
    for (const c of rows) {
      if ((c.teacherIds ?? []).includes(fromUserId)) {
        const teacherIds = [...new Set((c.teacherIds ?? []).map((x) => (x === fromUserId ? toUserId : x)))];
        await data.put('class', { id: c.id, teacherIds });
        movedClasses++;
      }
    }
    if (movedClasses) result.push({ table: 'class', moved: movedClasses });
  }

  await audit('transfer', fromUserId, null, { to: toUserId, scope, result });
  return { ok: true, result };
}

/* ---------------- 全库视图（D58） ---------------- */

/**
 * 打开/关闭「看全校题库」。
 * 打开时记一条审计：谁、什么时候、为什么。关闭也记。
 * 默认关闭；页面刷新后由 restoreFullBankView() 恢复上次状态。
 */
export async function setFullBankView(on, reason = '') {
  const s = await mustAdmin();
  await data.put('settings', { id: 'adminView', on: Boolean(on), at: Date.now(), by: s.user.id });
  await audit(on ? 'open_full_bank_view' : 'close_full_bank_view', s.user.id, null, { reason });
  data.setAdminOverride(INTERNAL_ACCOUNT, Boolean(on));
  return { on: Boolean(on) };
}

export async function fullBankViewState() {
  const row = await data.get('settings', 'adminView').catch(() => null);
  return { on: Boolean(row?.on), at: row?.at ?? null };
}

/** 启动时恢复：只有管理员才生效 */
export async function restoreFullBankView() {
  await data.open();
  const s = await auth.session();
  if (!s || s.role !== 'admin') { data.setAdminOverride(INTERNAL_ACCOUNT, false); return { on: false }; }
  const st = await fullBankViewState();
  data.setAdminOverride(INTERNAL_ACCOUNT, st.on);
  return st;
}

/* ---------------- 全库导出（D59） ---------------- */

const EXPORT_TABLES = ['question', 'material', 'paper', 'template', 'lecture', 'board', 'class'];

/**
 * 导出全校数据。管理员权限；导出动作写审计。
 * format: 'json'（完整，含所有字段）| 'csv'（题干/答案/难度/标签/授权/归属，给人看）
 */
export async function exportAll({ format = 'json' } = {}) {
  const s = await mustAdmin();
  const prev = data.getAdminOverride(INTERNAL_ACCOUNT);
  data.setAdminOverride(INTERNAL_ACCOUNT, true);              // 导出 = 临时看全库
  try {
    const dump = {};
    for (const t of EXPORT_TABLES) {
      dump[t] = (await data.list(t, { limit: 50000 })).rows;
    }
    const counts = Object.fromEntries(Object.entries(dump).map(([k, v]) => [k, v.length]));

    let content;
    if (format === 'csv') {
      const rows = [['表', 'id', '题干', '答案', '第一问答案', '难度', '标签', '授权', '归属', '创建时间']];
      for (const q of dump.question) {
        rows.push([
          'question', q.id,
          (q.stem ?? '').replace(/\s+/g, ' ').slice(0, 500),
          '',
          (q.parts?.[0]?.answer ?? '').slice(0, 200),
          q.difficulty ?? '',
          (q.tags ?? []).join('|'),
          q.license ?? '',
          q.ownerId ?? '',
          new Date(q.createdAt ?? Date.now()).toLocaleString('zh-CN'),
        ]);
      }
      content = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    } else {
      content = JSON.stringify({ exportedAt: Date.now(), by: s.user.id, counts, tables: dump }, null, 2);
    }

    await audit('export_all', s.user.id, null, { format, counts });
    return { content, format, counts };
  } finally {
    data.setAdminOverride(INTERNAL_ACCOUNT, prev);
  }
}

export function describe() {
  return { id, label, batch, implemented: true };
}
