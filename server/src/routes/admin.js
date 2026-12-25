// 服务端管理员：账号、班级、审计。仅 admin 可进；不碰老师私有题目。
import { randomBytes } from 'node:crypto';
import { json, readBody, auth } from './shared.js';
import { uid, now, hashPassword, destroySessionsForUser, users, classes, members, snapshot, audit } from '../store.js';

function admin(req, res) {
  const u = auth(req);
  if (!u) { json(res, 401, { ok: false, error: 'login_required' }); return null; }
  if (u.role !== 'admin') { json(res, 403, { ok: false, error: 'admin_only' }); return null; }
  return u;
}
function publicUser(u) {
  return {
    id: u.id, name: u.name, username: u.username, role: u.role,
    status: u.status || 'active', classId: u.classId || null,
    studentNo: u.studentNo || '', mustChangePassword: Boolean(u.mustChangePassword),
    createdAt: u.createdAt || null,
  };
}
function initialPassword() { return randomBytes(9).toString('base64url'); }
function normalizeUsername(value) { return String(value ?? '').normalize('NFKC').trim(); }
function validUsername(value) { return value.length > 0 && value.length <= 60 && !/[\u0000-\u001f\u007f]/.test(value); }
function validPassword(value) { return typeof value === 'string' && value.length >= 8 && !/^\d+$/.test(value); }

export async function handleAdmin(req, res, url) {
  const { pathname } = url;
  if (!pathname.startsWith('/api/admin/')) return false;

  if (req.method === 'GET' && pathname === '/api/admin/overview') {
    const me = admin(req, res); if (!me) return true;
    const list = snapshot().users || [];
    return json(res, 200, {
      ok: true,
      counts: {
        users: list.length,
        teachers: list.filter((u) => u.role === 'teacher').length,
        students: list.filter((u) => u.role === 'student').length,
        admins: list.filter((u) => u.role === 'admin').length,
        classes: (snapshot().classes || []).filter((c) => c.active !== false).length,
      },
      audit: audit.list(20),
    });
  }

  if (req.method === 'GET' && pathname === '/api/admin/users') {
    const me = admin(req, res); if (!me) return true;
    return json(res, 200, { ok: true, users: (snapshot().users || []).map(publicUser) });
  }

  if (req.method === 'POST' && pathname === '/api/admin/users') {
    const me = admin(req, res); if (!me) return true;
    const b = await readBody(req);
    const role = b.role === 'admin' ? 'admin' : 'teacher';
    if (!b.name || !b.username) return json(res, 400, { ok: false, error: 'missing_fields' });
    const username = normalizeUsername(b.username);
    if (!validUsername(username)) return json(res, 400, { ok: false, error: 'invalid_username' });
    const pass = b.password == null || b.password === '' ? initialPassword() : b.password;
    if (!validPassword(pass)) return json(res, 400, { ok: false, error: 'weak_password' });
    if (users.byName(username)) return json(res, 409, { ok: false, error: 'username_taken' });
    const u = users.add({
      id: uid(), role, name: String(b.name).trim().slice(0, 40), username,
      passwordHash: hashPassword(pass), mustChangePassword: true, createdAt: now(),
    });
    audit.add({ action: 'admin.user.create', actorId: me.id, targetId: u.id, role });
    return json(res, 201, { ok: true, user: publicUser(u), initialPassword: pass });
  }

  const statusMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/status$/);
  if (req.method === 'POST' && statusMatch) {
    const me = admin(req, res); if (!me) return true;
    const target = users.byId(statusMatch[1]);
    if (!target) return json(res, 404, { ok: false, error: 'user_not_found' });
    if (target.id === me.id) return json(res, 400, { ok: false, error: 'cannot_disable_self' });
    if (target.role === 'admin') {
      const admins = (snapshot().users || []).filter((u) => u.role === 'admin' && u.status !== 'disabled');
      if (admins.length <= 1) return json(res, 400, { ok: false, error: 'last_admin' });
    }
    const b = await readBody(req);
    const status = b.status === 'disabled' ? 'disabled' : 'active';
    users.update(target.id, status === 'disabled'
      ? { status, ...(target.role === 'student' ? { studentKeyHash: null } : {}) }
      : { status });
    if (status === 'disabled') destroySessionsForUser(target.id);
    audit.add({ action: 'admin.user.status', actorId: me.id, targetId: target.id, status });
    return json(res, 200, { ok: true, user: publicUser(users.byId(target.id)) });
  }

  const resetMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/reset-password$/);
  if (req.method === 'POST' && resetMatch) {
    const me = admin(req, res); if (!me) return true;
    const target = users.byId(resetMatch[1]);
    if (!target) return json(res, 404, { ok: false, error: 'user_not_found' });
    if (target.id === me.id) return json(res, 400, { ok: false, error: 'cannot_reset_self' });
    const pass = initialPassword();
    users.update(target.id, { passwordHash: hashPassword(pass), mustChangePassword: true, failedCount: 0, lockedUntil: 0 });
    destroySessionsForUser(target.id);
    audit.add({ action: 'admin.user.reset_password', actorId: me.id, targetId: target.id });
    return json(res, 200, { ok: true, user: publicUser(users.byId(target.id)), initialPassword: pass });
  }

  if (req.method === 'GET' && pathname === '/api/admin/classes') {
    const me = admin(req, res); if (!me) return true;
    const list = (snapshot().classes || []).map((c) => {
      const teacher = users.byId(c.teacherId);
      return {
        id: c.id, name: c.name, code: c.code, active: c.active !== false,
        teacherId: c.teacherId, teacherName: teacher?.name || '',
        rosterCount: Array.isArray(c.roster) ? c.roster.length : 0,
        memberCount: (snapshot().members || []).filter((m) => m.classId === c.id).length,
        createdAt: c.createdAt || null,
      };
    });
    return json(res, 200, { ok: true, classes: list });
  }

  if (req.method === 'POST' && pathname === '/api/admin/classes') {
    const me = admin(req, res); if (!me) return true;
    const b = await readBody(req);
    const teacher = users.byId(b.teacherId);
    if (!teacher || teacher.role !== 'teacher') return json(res, 404, { ok: false, error: 'teacher_not_found' });
    const { newCode } = await import('../code.js');
    let code = newCode();
    while (classes.byCode(code)) code = newCode();
    const c = classes.add({ id: uid(), teacherId: teacher.id, name: String(b.name || '未命名班级').slice(0, 40), code, active: true, createdAt: now() });
    members.add({ classId: c.id, userId: teacher.id, role: 'teacher', joinedAt: now() });
    audit.add({ action: 'admin.class.create', actorId: me.id, targetId: c.id, teacherId: teacher.id });
    return json(res, 201, { ok: true, class: { id: c.id, name: c.name, code: c.code, teacherId: teacher.id } });
  }

  const archiveMatch = pathname.match(/^\/api\/admin\/classes\/([^/]+)\/archive$/);
  if (req.method === 'POST' && archiveMatch) {
    const me = admin(req, res); if (!me) return true;
    const c = classes.byId(archiveMatch[1]);
    if (!c) return json(res, 404, { ok: false, error: 'class_not_found' });
    classes.update(c.id, { active: false });
    audit.add({ action: 'admin.class.archive', actorId: me.id, targetId: c.id });
    return json(res, 200, { ok: true, class: { id: c.id, name: c.name, active: false } });
  }

  if (req.method === 'GET' && pathname === '/api/admin/audit') {
    const me = admin(req, res); if (!me) return true;
    return json(res, 200, { ok: true, audit: audit.list(Number(url.searchParams.get('limit') || 100)) });
  }

  return false;
}
