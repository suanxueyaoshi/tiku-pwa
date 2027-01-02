// 鉴权与班级域路由：注册 / 登录 / 班级 / 花名册 / 学生加入 / 登出 / 当前用户。
// 每个 handle* 返回 true 表示已处理该请求；app.js 按序分发，命中即止。
import { json, readBody, auth, limited, joinLimited, LOGIN_HITS, tokenOf } from './shared.js';

// 反代（Caddy 等）后所有请求 remoteAddress 都是 127.0.0.1，限流必须按真实客户端 IP 分桶
function clientAddress(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.socket?.remoteAddress || 'unknown';
}
import { uid, now, hashPassword, verifyPassword, createSession, destroySession, destroySessionsForUser, users, classes, members, snapshot, audit } from '../store.js';
import { newCode, normalizeCode, resolveJoinCode } from '../code.js';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

const INVITE_CODE = String(process.env.TEACHER_INVITE_CODE || '').trim();
const ADMIN_BOOTSTRAP_CODE = String(process.env.ADMIN_BOOTSTRAP_CODE || '').trim();
function normalizeUsername(value) {
  return String(value ?? '').normalize('NFKC').trim();
}
function validUsername(value) {
  return value.length > 0 && value.length <= 60 && !/[\u0000-\u001f\u007f]/.test(value);
}
function validPassword(value) {
  return typeof value === 'string' && value.length >= 8 && !/^\d+$/.test(value);
}

function adminCount() {
  return (snapshot().users || []).filter((u) => u.role === 'admin' && u.status !== 'disabled').length;
}
function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}
function teacherCount() {
  return (snapshot().users || []).filter((u) => u.role === 'teacher' && u.status !== 'disabled').length;
}
function studentKeyHash(key) {
  return createHash('sha256').update(String(key || ''), 'utf8').digest('hex');
}
function findStudent(classId, name, studentNo) {
  return (snapshot().users || []).find((u) => u.role === 'student' && u.classId === classId && u.name === name && String(u.studentNo || '') === String(studentNo || ''));
}
function newStudentCode(roster) {
  let code = newCode();
  while (roster.some((x) => x.joinCode === code)) code = newCode();
  return code;
}
/** 名单里的每个学生有一个一次性加入码；老师能看到，学生用过即失效。 */
function ensureRosterCodes(c) {
  const old = Array.isArray(c.roster) ? c.roster : [];
  const roster = old.map((x) => ({ ...x }));
  let changed = false;
  for (const x of roster) {
    if (x.joinCode) continue;
    x.joinCode = newStudentCode(roster);
    x.usedAt = null;
    changed = true;
  }
  if (changed) classes.update(c.id, { roster });
  return roster;
}

export async function handleAuthClasses(req, res, url) {
  const { pathname } = url;

  // 服务端管理员只用于备份/恢复等全局操作；首次用部署方设置的一次性引导码创建。
  if (req.method === 'POST' && pathname === '/api/admin/bootstrap') {
    if (limited(LOGIN_HITS, 'adminboot:' + clientAddress(req), 5)) return json(res, 429, { ok: false, error: 'too_many_attempts' });
    if (!ADMIN_BOOTSTRAP_CODE) return json(res, 403, { ok: false, error: 'admin_bootstrap_closed' });
    const b = await readBody(req);
    // 必须在请求体读取完成后再检查：并发请求可能同时进入 await 之前的旧检查，
    // 随后各自创建管理员。await 之后到 users.add 之间保持同步执行，单进程内不会交错。
    if (adminCount() > 0) return json(res, 409, { ok: false, error: 'admin_exists' });
    if (!b.username || !b.password || !b.name) return json(res, 400, { ok: false, error: 'missing_fields' });
    const username = normalizeUsername(b.username);
    if (!validUsername(username)) return json(res, 400, { ok: false, error: 'invalid_username' });
    if (!validPassword(b.password)) return json(res, 400, { ok: false, error: 'weak_password' });
    if (!sameSecret(b.code, ADMIN_BOOTSTRAP_CODE)) return json(res, 403, { ok: false, error: 'invalid_bootstrap_code' });
    if (users.byName(username)) return json(res, 409, { ok: false, error: 'username_taken' });
    const admin = users.add({
      id: uid(), role: 'admin', name: String(b.name).trim().slice(0, 40),
      username, passwordHash: hashPassword(b.password), createdAt: now(),
    });
    audit.add({ action: 'admin.bootstrap', actorId: admin.id, targetId: admin.id });
    return json(res, 201, { ok: true, token: createSession(admin), user: { id: admin.id, name: admin.name, role: admin.role } });
  }

  if (req.method === 'POST' && pathname === '/api/teacher/register') {
    if (limited(LOGIN_HITS, 'reg:' + clientAddress(req), 5)) return json(res, 429, { ok: false, error: 'too_many_attempts' });
    const b = await readBody(req);
    if (!b.username || !b.password || !b.name) return json(res, 400, { ok: false, error: 'missing_fields' });
    const username = normalizeUsername(b.username);
    if (!validUsername(username)) return json(res, 400, { ok: false, error: 'invalid_username' });
    if (!validPassword(b.password)) return json(res, 400, { ok: false, error: 'weak_password' });
    // 老师注册默认不再完全开放：部署方设置邀请码；生产环境没有邀请码时只允许首个老师完成初始化。
    if (INVITE_CODE) {
      if (!sameSecret(b.inviteCode, INVITE_CODE)) return json(res, 403, { ok: false, error: 'invalid_invite' });
    } else if (process.env.NODE_ENV === 'production' && teacherCount() > 0) {
      return json(res, 403, { ok: false, error: 'registration_closed' });
    }
    if (users.byName(username)) return json(res, 409, { ok: false, error: 'username_taken' });
    const u = users.add({ id: uid(), role: 'teacher', name: String(b.name).trim().slice(0, 40), username, passwordHash: hashPassword(b.password), createdAt: now() });
    return json(res, 201, { ok: true, token: createSession(u), user: { id: u.id, name: u.name, role: u.role } });
  }

  if (req.method === 'POST' && pathname === '/api/teacher/login') {
    if (limited(LOGIN_HITS, 'login:' + clientAddress(req), 10)) return json(res, 429, { ok: false, error: 'too_many_attempts' });
    const b = await readBody(req);
    const u = users.byName(b.username);
    if (u?.status === 'disabled') return json(res, 403, { ok: false, error: 'account_disabled' });
    if (u?.lockedUntil && u.lockedUntil > Date.now()) return json(res, 429, { ok: false, error: 'account_locked' });
    if (!u || !['teacher', 'admin'].includes(u.role) || !verifyPassword(b.password, u.passwordHash)) {
      if (u && ['teacher', 'admin'].includes(u.role)) {
        const failedCount = Number(u.failedCount || 0) + 1;
        const lockedUntil = failedCount >= 5 ? Date.now() + 10 * 60 * 1000 : 0;
        users.update(u.id, { failedCount, lockedUntil });
      }
      return json(res, 401, { ok: false, error: 'bad_login' });
    }
    if (u.failedCount || u.lockedUntil) users.update(u.id, { failedCount: 0, lockedUntil: 0 });
    return json(res, 200, {
      ok: true,
      token: createSession(u),
      user: { id: u.id, name: u.name, role: u.role, mustChangePassword: Boolean(u.mustChangePassword) },
    });
  }

  if (req.method === 'POST' && pathname === '/api/classes') {
    const u = auth(req); if (!u || u.role !== 'teacher') return json(res, 401, { ok: false, error: 'teacher_only' });
    const b = await readBody(req);
    let clsCode = newCode();
    while (classes.byCode(clsCode)) clsCode = newCode();
    const c = classes.add({ id: uid(), teacherId: u.id, name: String(b.name || '未命名班级').slice(0, 40), code: clsCode, active: true, createdAt: now() });
    members.add({ classId: c.id, userId: u.id, role: 'teacher', joinedAt: now() });
    return json(res, 201, { ok: true, class: { id: c.id, name: c.name, code: c.code } });
  }

  if (req.method === 'GET' && /^\/api\/classes\/[^/]+\/roster$/.test(pathname)) {
    const u = auth(req); if (!u || u.role !== 'teacher') return json(res, 401, { ok: false, error: 'teacher_only' });
    const c = classes.byId(pathname.split('/')[3]);
    if (!c || c.teacherId !== u.id) return json(res, 404, { ok: false, error: 'class_not_found' });
    return json(res, 200, { ok: true, roster: ensureRosterCodes(c) });
  }

  if (req.method === 'POST' && /^\/api\/classes\/[^/]+\/roster$/.test(pathname)) {
    const u = auth(req); if (!u || u.role !== 'teacher') return json(res, 401, { ok: false, error: 'teacher_only' });
    const c = classes.byId(pathname.split('/')[3]);
    if (!c || c.teacherId !== u.id) return json(res, 404, { ok: false, error: 'class_not_found' });
    const b = await readBody(req);
    const before = Array.isArray(c.roster) ? c.roster : [];
    const roster = [];
    for (const x of (Array.isArray(b.students) ? b.students : [])) {
      const name = String(x.name || '').trim().slice(0, 40);
      const studentNo = String(x.studentNo || '').trim().slice(0, 30);
      if (!name) continue;
      const prev = before.find((y) => y.name === name && String(y.studentNo || '') === studentNo);
      // 兼容旧数据：旧名单可能没有 userId，但成员关系表已有对应学生。
      const linked = members.forClass(c.id).find((m) => m.role === 'student'
        && m.name === name && String(m.studentNo || '') === studentNo);
      const userId = prev?.userId ?? linked?.userId ?? null;
      const joinCode = prev?.joinCode || newStudentCode(roster);
      roster.push({
        name, studentNo, joinCode,
        usedAt: prev?.usedAt ?? (userId ? now() : null),
        userId,
      });
    }
    // 花名册是该班学生名单的权威来源。被老师移出名单的学生必须同时撤销成员关系、
    // 旧登录会话和 studentKey，否则旧 token/key 仍可能继续访问班级数据。
    const retainedUserIds = new Set(roster.map((x) => x.userId).filter(Boolean));
    for (const member of members.forClass(c.id)) {
      if (member.role !== 'student' || retainedUserIds.has(member.userId)) continue;
      members.remove(c.id, member.userId);
      const student = users.byId(member.userId);
      if (student) {
        const patch = { studentKeyHash: null };
        if (student.classId === c.id) patch.classId = null;
        users.update(student.id, patch);
      }
      destroySessionsForUser(member.userId);
    }
    classes.update(c.id, { roster });
    return json(res, 200, { ok: true, count: roster.length, roster });
  }

  if (req.method === 'GET' && pathname === '/api/classes') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    return json(res, 200, { ok: true, classes: classes.listByTeacher(u.id) });
  }

  if (req.method === 'POST' && /^\/api\/classes\/[^/]+\/roster\/reset$/.test(pathname)) {
    const u = auth(req); if (!u || u.role !== 'teacher') return json(res, 401, { ok: false, error: 'teacher_only' });
    const c = classes.byId(pathname.split('/')[3]);
    if (!c || c.teacherId !== u.id) return json(res, 404, { ok: false, error: 'class_not_found' });
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    const studentNo = String(b.studentNo || '').trim();
    const roster = ensureRosterCodes(c).map((x) => ({ ...x }));
    const hit = roster.find((x) => x.name === name && String(x.studentNo || '') === studentNo);
    if (!hit) return json(res, 404, { ok: false, error: 'student_not_in_roster' });
    hit.joinCode = newStudentCode(roster);
    hit.usedAt = null;
    const target = hit.userId ? users.byId(hit.userId) : findStudent(c.id, name, studentNo);
    if (target) {
      users.update(target.id, { studentKeyHash: null });
      destroySessionsForUser(target.id);
    }
    hit.userId = null;
    classes.update(c.id, { roster });
    return json(res, 200, { ok: true, joinCode: hit.joinCode, name: hit.name, studentNo: hit.studentNo });
  }

  if (req.method === 'POST' && pathname === '/api/student/join') {
    if (joinLimited(clientAddress(req))) return json(res, 429, { ok: false, error: 'too_many_attempts' });
    const b = await readBody(req);
    const joinCode = resolveJoinCode(b.code);
    const c = joinCode ? classes.byCode(joinCode) : null;
    if (!c) return json(res, 404, { ok: false, error: 'bad_class_code' });
    const roster = ensureRosterCodes(c);
    const name = String(b.name || '').trim();
    const studentNo = String(b.studentNo || '').trim();
    const providedKey = String(b.studentKey || '').trim();

    // 已有 studentKey：直接凭 key 回到自己的账号，不需要再报姓名/学号。
    if (providedKey) {
      const kh = studentKeyHash(providedKey);
      const byKey = (snapshot().users || []).find((x) => x.role === 'student' && x.status !== 'disabled' && x.classId === c.id && x.studentKeyHash && sameSecret(x.studentKeyHash, kh));
      if (!byKey) return json(res, 401, { ok: false, error: 'student_key_required' });
      members.add({ classId: c.id, userId: byKey.id, role: 'student', name: byKey.name, studentNo: byKey.studentNo || '', joinedAt: now() });
      return json(res, 200, { ok: true, token: createSession(byKey), user: { id: byKey.id, name: byKey.name, role: byKey.role }, class: { id: c.id, name: c.name } });
    }

    // 名单里的学生：必须持老师发的一次性加入码。
    let entry = null;
    // 只在从未设置过花名册的新班级保留“班级码直接加入”兼容；
    // 一旦老师提交过花名册（即使后来清空），就必须持有效的一次性个人加入码。
    if (Array.isArray(c.roster)) {
      const personal = normalizeCode(b.joinCode);
      entry = roster.find((x) => x.joinCode === personal);
      if (!entry) return json(res, 401, { ok: false, error: personal ? 'bad_join_code' : 'join_code_required' });
      if (entry.usedAt) return json(res, 401, { ok: false, error: 'join_code_used' });
    }
    const finalName = entry?.name || name;
    const finalNo = entry?.studentNo || studentNo;
    if (!finalName) return json(res, 400, { ok: false, error: 'missing_fields' });

    // 学生身份 = 一次性加入码 + 服务端签发、客户端保存的随机 studentKey。
    let u = (entry?.userId && users.byId(entry.userId)) || findStudent(c.id, finalName, finalNo)
      || users.byName(`s:${c.id}:${finalName}:${finalNo}`); // 兼容旧数据
    let issuedKey = '';
    if (u && u.studentKeyHash) return json(res, 401, { ok: false, error: 'student_key_required' });
    issuedKey = randomBytes(24).toString('base64url');
    if (!u) {
      const sid = uid();
      u = users.add({
        id: sid, role: 'student', name: finalName.slice(0, 40), username: 's:' + sid,
        classId: c.id, studentNo: finalNo, passwordHash: null,
        studentKeyHash: studentKeyHash(issuedKey), createdAt: now(),
      });
    } else {
      users.update(u.id, {
        classId: c.id, studentNo: finalNo, studentKeyHash: studentKeyHash(issuedKey),
        username: 's:' + u.id,
      });
    }
    if (entry) {
      entry.usedAt = now();
      entry.userId = u.id;
      classes.update(c.id, { roster });
    }
    members.add({ classId: c.id, userId: u.id, role: 'student', name: finalName, studentNo: finalNo, joinedAt: now() });
    return json(res, 200, {
      ok: true, token: createSession(u),
      user: { id: u.id, name: u.name, role: u.role },
      class: { id: c.id, name: c.name },
      ...(issuedKey ? { studentKey: issuedKey } : {}),
    });
  }

  if (req.method === 'POST' && pathname === '/api/logout') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    destroySession(tokenOf(req));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/account/change-password') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    if (!['teacher', 'admin'].includes(u.role)) return json(res, 403, { ok: false, error: 'teacher_only' });
    const b = await readBody(req);
    const oldPass = String(b.oldPassword || '');
    const newPass = String(b.newPassword || '');
    if (!oldPass || !newPass) return json(res, 400, { ok: false, error: 'missing_fields' });
    if (newPass.length < 8 || /^\d+$/.test(newPass)) return json(res, 400, { ok: false, error: 'weak_password' });
    if (!verifyPassword(oldPass, u.passwordHash)) return json(res, 401, { ok: false, error: 'bad_login' });
    users.update(u.id, {
      passwordHash: hashPassword(newPass),
      mustChangePassword: false,
      failedCount: 0,
      lockedUntil: 0,
    });
    destroySessionsForUser(u.id);
    const updated = users.byId(u.id);
    return json(res, 200, {
      ok: true,
      token: createSession(updated),
      user: { id: updated.id, name: updated.name, role: updated.role, mustChangePassword: false },
    });
  }

  if (req.method === 'GET' && pathname === '/api/me') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    return json(res, 200, { ok: true, user: { id: u.id, name: u.name, role: u.role } });
  }

  return false;
}
