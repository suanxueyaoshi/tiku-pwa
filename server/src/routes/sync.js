// 同步域路由：题目 push/pull、在线状态、文件分片上传、备份与恢复。
import { json, readBody, auth, DATA_DIR } from './shared.js';
import { mkdirSync, statSync, createWriteStream, createReadStream, readFileSync, writeFileSync, chmodSync, truncateSync, existsSync, unlinkSync, copyFileSync, rmSync } from 'node:fs';
import { join, basename, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { uid, now, pushChanges, pullChanges, touchPresence, presenceCount, files, backups, settings, snapshot, restoreState, validSnapshot, audit, classes, members } from '../store.js';

// 同一进程内同一文件的分片串行写入，避免相同 offset 的并发请求交错 append。
async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
const fileUploadLocks = new Map();
const INCOMPLETE_UPLOAD_TTL_MS = process.env.NODE_ENV === 'test' && Number(process.env.FILE_UPLOAD_TTL_MS) > 0
  ? Number(process.env.FILE_UPLOAD_TTL_MS) : 24 * 60 * 60 * 1000;
function safeMime(value) {
  const mime = typeof value === 'string' ? value.trim() : '';
  return /^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/i.test(mime)
    ? mime.toLowerCase()
    : 'application/octet-stream';
}
async function withFileUploadLock(id, task) {
  const previous = fileUploadLocks.get(id) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  fileUploadLocks.set(id, current);
  await previous;
  try { return await task(); }
  finally {
    release();
    if (fileUploadLocks.get(id) === current) fileUploadLocks.delete(id);
  }
}

// 只清理超过 24 小时仍未完成的上传；完成文件不会因 TTL 被删除。
// 同一进程内先取得该文件锁，再删磁盘残片和元数据，避免与分片写入交错。
async function cleanupExpiredUploads(nowMs = Date.now()) {
  const root = resolve(DATA_DIR, 'files');
  for (const row of (snapshot().files ?? []).slice()) {
    if (row.status !== 'uploading') continue;
    const created = Date.parse(row.createdAt || '');
    if (!Number.isFinite(created) || nowMs - created < INCOMPLETE_UPLOAD_TTL_MS) continue;
    await withFileUploadLock(row.id, async () => {
      const current = files.get(row.id);
      if (!current || current.status !== 'uploading') return;
      const file = resolve(current.storageKey || '');
      if (!file.startsWith(root + sep)) return;
      try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') return; }
      files.remove(current.id);
    });
  }
}
const uploadCleanupTimer = setInterval(() => { cleanupExpiredUploads().catch(() => {}); }, 60 * 60 * 1000);
uploadCleanupTimer.unref?.();

export async function handleSync(req, res, url) {
  const { pathname } = url;

  if (req.method === 'POST' && pathname === '/api/sync/push') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const b = await readBody(req);
    let changes = Array.isArray(b.changes) ? b.changes : [];
    // 学生只读的边界是「题目/作业」——不能往班级题库注入题目、不能替老师布置作业。
    // 但学生必须能写自己的作答与提交（换设备交作业、老师看成绩的前提）。
    // pushChanges 内 canWrite 会逐条再验一遍 owner，这里是第一道闸，也是安全基线。
    if (u.role === 'student') {
      const forbidden = changes.some((c) => {
        const e = String(c?.entity || 'question');
        return e !== 'attempt' && e !== 'assignmentSubmission';
      });
      if (forbidden) return json(res, 403, { ok: false, error: 'student_read_only' });
    }
    return json(res, 200, { ok: true, ...pushChanges(u, changes) });
  }

  if (req.method === 'GET' && pathname === '/api/sync/pull') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    return json(res, 200, { ok: true, ...pullChanges(u, Number(url.searchParams.get('cursor') || 0)) });
  }

  // 试题篮云同步：按云端 userId 隔离，LWW 乐观锁（rev），只存题 id + 顺序，不碰题目本体。
  if (req.method === 'GET' && pathname === '/api/cart') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const row = settings.get(u.id, 'cart');
    return json(res, 200, { ok: true, ids: row?.payload?.ids ?? [], rev: row?.rev ?? 0, updatedAt: row?.updatedAt ?? null });
  }
  if (req.method === 'POST' && pathname === '/api/cart') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const b = await readBody(req);
    const ids = Array.isArray(b.ids) ? b.ids.filter((x) => typeof x === 'string' && x.length < 200).slice(0, 5000) : [];
    const r = settings.put(u.id, 'cart', { ids }, b.baseRev);
    if (r.conflict) return json(res, 409, { ok: false, error: 'cart_conflict', ids: r.cloud.ids ?? [], rev: r.cloudRev, updatedAt: r.updatedAt });
    return json(res, 200, { ok: true, rev: r.rev, updatedAt: r.updatedAt });
  }

  if (req.method === 'POST' && pathname === '/api/presence') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const b = await readBody(req);
    touchPresence(u, String(b.deviceId || 'unknown').slice(0, 80));
    return json(res, 200, { ok: true, ...presenceCount() });
  }
  if (req.method === 'GET' && pathname === '/api/presence') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    return json(res, 200, { ok: true, ...presenceCount() });
  }

  if (req.method === 'POST' && pathname === '/api/files/init') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    await cleanupExpiredUploads();
    const b = await readBody(req);
    const size = Number(b.size || 0);
    const name = String(b.name || '');
    if (!name || !Number.isSafeInteger(size) || size < 1 || size > 300 * 1024 * 1024) return json(res, 400, { ok: false, error: 'bad_file_or_over_300mb' });
    // classId 是客户端提供的归属信息，不能原样信任后写入文件记录。
    // 教师只能把文件挂到自己名下的有效班级；学生只能挂到当前在籍班级；
    // 管理员可管理有效班级。未提供 classId 的个人文件仍允许上传。
    let classId = null;
    if (b.classId != null && b.classId !== '') {
      classId = String(b.classId);
      const targetClass = classes.byId(classId);
      if (!targetClass || targetClass.active === false) return json(res, 404, { ok: false, error: 'class_not_found' });
      if (u.role === 'teacher' && targetClass.teacherId !== u.id) return json(res, 403, { ok: false, error: 'class_forbidden' });
      if (u.role === 'student' && !members.isMember(classId, u.id)) return json(res, 403, { ok: false, error: 'class_forbidden' });
      if (!['admin', 'teacher', 'student'].includes(u.role)) return json(res, 403, { ok: false, error: 'class_forbidden' });
    }
    const ext = name.split('.').pop().toLowerCase();
    if (!['pdf', 'docx', 'doc', 'xlsx', 'xls', 'csv', 'png', 'jpg', 'jpeg', 'webp'].includes(ext)) return json(res, 400, { ok: false, error: 'bad_file_type' });
    const used = (snapshot().files ?? []).filter((x) => x.ownerId === u.id).reduce((n, x) => n + Number(x.size || 0), 0);
    if (used + size > 1024 * 1024 * 1024) return json(res, 413, { ok: false, error: 'file_quota_exceeded' });
    const id = uid();
    const dir = join(DATA_DIR, 'files'); mkdirSync(dir, { recursive: true });
    files.add({ id, ownerId: u.id, classId, name: name.slice(0, 120), size, mime: safeMime(b.mime), storageKey: join(dir, id), status: 'uploading', createdAt: now() });
    return json(res, 201, { ok: true, id, chunkSize: 8 * 1024 * 1024 });
  }

  if (req.method === 'PUT' && /^\/api\/files\/[^/]+\/chunk$/.test(pathname)) {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const id = pathname.split('/')[3];
    const result = await withFileUploadLock(id, async () => {
      const f = files.get(id);
      if (!f || f.ownerId !== u.id) return { status: 404, body: { ok: false, error: 'file_not_found' } };
      if (f.status !== 'uploading') return { status: 409, body: { ok: false, error: 'file_not_uploading' } };
      const rawOffset = url.searchParams.get('offset');
      const offset = rawOffset == null || rawOffset === '' ? 0 : Number(rawOffset);
      if (!Number.isSafeInteger(offset) || offset < 0) return { status: 400, body: { ok: false, error: 'bad_offset' } };
      let current = 0; try { current = statSync(f.storageKey).size; } catch { /* new */ }
      if (offset !== current) return { status: 409, body: { ok: false, error: 'bad_offset', expected: current } };
      let received = 0;
      req.on('data', (chunk) => { received += chunk.length; if (received > 8 * 1024 * 1024 || current + received > f.size) req.destroy(); });
      try { await pipeline(req, createWriteStream(f.storageKey, { flags: 'a' })); }
      catch {
        try { truncateSync(f.storageKey, current); } catch { /* ignore */ }
        return { status: 413, body: { ok: false, error: 'too_large' } };
      }
      const size = statSync(f.storageKey).size;
      if (size > f.size) {
        try { truncateSync(f.storageKey, current); } catch { /* ignore */ }
        return { status: 413, body: { ok: false, error: 'too_large' } };
      }
      files.update(id, { status: size >= f.size ? 'ready' : 'uploading' });
      return { status: 200, body: { ok: true, received: size, ready: size >= f.size } };
    });
    return json(res, result.status, result.body);
  }

  if (req.method === 'POST' && /^\/api\/files\/[^/]+\/complete$/.test(pathname)) {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const id = pathname.split('/')[3];
    // complete 与分片写入使用同一把锁，避免“检查大小”和“标记 ready”之间
    // 插入另一个分片请求，造成状态判断与磁盘内容不一致。
    const result = await withFileUploadLock(id, async () => {
      const f = files.get(id);
      if (!f || f.ownerId !== u.id) return { status: 404, body: { ok: false, error: 'file_not_found' } };
      if (f.status !== 'uploading' && f.status !== 'ready') return { status: 409, body: { ok: false, error: 'file_not_uploading' } };
      let actualSize = 0;
      try { actualSize = statSync(f.storageKey).size; } catch { /* 尚未收到文件内容 */ }
      if (actualSize !== f.size) return { status: 409, body: { ok: false, error: 'file_incomplete', expected: f.size, received: actualSize } };
      files.update(f.id, { status: 'ready' });
      return { status: 200, body: { ok: true, file: { id: f.id, name: f.name, size: f.size } } };
    });
    return json(res, result.status, result.body);
  }

  if (req.method === 'GET' && /^\/api\/files\/[^/]+$/.test(pathname)) {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const f = files.get(pathname.split('/')[3]); if (!f || f.ownerId !== u.id) return json(res, 404, { ok: false, error: 'file_not_found' });
    let actualSize = 0;
    try { actualSize = statSync(f.storageKey).size; } catch { /* 文件不存在 */ }
    if (f.status !== 'ready' || actualSize !== f.size) return json(res, 409, { ok: false, error: 'file_not_ready' });
    res.writeHead(200, { 'content-type': safeMime(f.mime), 'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(f.name) });
    const stream = createReadStream(f.storageKey);
    stream.on('error', () => { if (!res.headersSent) json(res, 500, { ok: false, error: 'read_failed' }); else res.destroy(); });
    return stream.pipe(res);
  }

  if (req.method === 'POST' && pathname === '/api/backup') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    if (u.role !== 'admin') return json(res, 403, { ok: false, error: 'admin_only' });
    const id = uid(); const dir = join(DATA_DIR, 'backups'); mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch { /* Windows 上尽力而为 */ }
    const file = join(dir, id + '.json');
    const attachmentDir = join(dir, id + '.files');
    // 备份只保留已完成附件；未完成上传本身不属于可恢复资料。
    // 每个附件单独保存原始字节，不把大文件转成 base64 塞进 JSON。
    const clean = { ...snapshot() };
    delete clean.sessions;
    delete clean.presence;
    clean.files = [];
    let attachmentBytes = 0;
    try {
      const filesRoot = resolve(DATA_DIR, 'files');
      mkdirSync(attachmentDir, { recursive: true, mode: 0o700 });
      for (const row of (snapshot().files ?? [])) {
        if (row.status !== 'ready') continue;
        if (typeof row.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id)) throw new Error('backup_attachment_bad_id');
        const source = resolve(String(row.storageKey || ''));
        if (!source.startsWith(filesRoot + sep)) throw new Error('backup_attachment_bad_path');
        const actual = statSync(source).size;
        if (actual !== Number(row.size)) throw new Error('backup_attachment_size_mismatch');
        copyFileSync(source, join(attachmentDir, row.id));
        attachmentBytes += actual;
        clean.files.push({ ...row, storageKey: 'files/' + row.id, backupSha256: await sha256File(source) });
      }
      const data = JSON.stringify(clean, null, 2);
      writeFileSync(file, data, { encoding: 'utf8', mode: 0o600 });
      try { chmodSync(file, 0o600); } catch { /* Windows 上尽力而为 */ }
      const b = backups.add({ id, file, size: Buffer.byteLength(data) + attachmentBytes, attachmentBytes, createdAt: now(), by: u.id });
      audit.add({ action: 'admin.backup.create', actorId: u.id, targetId: b.id });
      return json(res, 201, { ok: true, id: b.id, size: b.size, attachmentBytes });
    } catch (error) {
      try { rmSync(attachmentDir, { recursive: true, force: true }); } catch {}
      try { unlinkSync(file); } catch {}
      const code = String(error?.message || '');
      return json(res, 409, { ok: false, error: code.startsWith('backup_attachment_') ? code : 'backup_attachment_unavailable' });
    }
  }
  if (req.method === 'GET' && pathname === '/api/backups') {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    if (u.role !== 'admin') return json(res, 403, { ok: false, error: 'admin_only' });
    return json(res, 200, { ok: true, backups: backups.listBy(u.id).map(({ id, size, createdAt }) => ({ id, size, createdAt })) });
  }
  if (req.method === 'POST' && /^\/api\/restore\/[^/]+$/.test(pathname)) {
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    if (u.role !== 'admin') return json(res, 403, { ok: false, error: 'admin_only' });
    const b = backups.get(pathname.split('/')[3]); if (!b || b.by !== u.id) return json(res, 404, { ok: false, error: 'backup_not_found' });
    const teachers = new Set(snapshot().users.filter((x) => x.role === 'teacher').map((x) => x.id));
    if (teachers.size > 1) return json(res, 409, { ok: false, error: 'restore_disabled_multi_teacher' });
    const dir = resolve(DATA_DIR, 'backups');
    const file = resolve(dir, basename(b.file));
    if (!file.startsWith(dir + sep)) return json(res, 400, { ok: false, error: 'bad_backup_path' });
    // 备份刻意不保存会话与在线状态；恢复时补为空数组，确保旧令牌全部失效，
    // 同时满足快照结构校验，避免合法备份因缺少这两项而无法恢复。
    const restored = JSON.parse(readFileSync(file, 'utf8'));
    if (!restored || typeof restored !== 'object' || Array.isArray(restored)) {
      return json(res, 400, { ok: false, error: 'bad_backup_structure' });
    }
    if (!Array.isArray(restored.users)) return json(res, 400, { ok: false, error: 'bad_backup_users' });
    // 先补回备份刻意省略的易失字段，再检查整份快照结构；不能等到管理员记录处理完才发现
    // 缺少班级、作答或同步变更列表等关键表，避免把损坏备份误当成可恢复数据。
    restored.sessions = [];
    restored.presence = [];
    if (!validSnapshot(restored)) return json(res, 400, { ok: false, error: 'bad_backup_structure' });
    const currentUsers = snapshot().users || [];
    const currentAdmins = currentUsers.filter((x) => x?.role === 'admin');
    const currentAdmin = currentAdmins.find((x) => x.id === u.id && x.status !== 'disabled');
    if (!currentAdmin) return json(res, 403, { ok: false, error: 'restore_admin_changed' });
    const knownAdminIds = new Set(currentAdmins.map((x) => x.id));
    const incomingIds = new Set();
    for (const user of restored.users) {
      if (!user || typeof user !== 'object' || typeof user.id !== 'string' || !user.id.trim()
          || !['admin', 'teacher', 'student'].includes(user.role) || incomingIds.has(user.id)) {
        return json(res, 400, { ok: false, error: 'bad_backup_user_record' });
      }
      incomingIds.add(user.id);
      if (user.role === 'admin' && !knownAdminIds.has(user.id)) {
        return json(res, 400, { ok: false, error: 'backup_cannot_add_admin' });
      }
    }
    // 当前管理员记录以正在运行的服务端数据为准，防止旧备份回滚密码或角色。
    restored.users = [
      ...restored.users.filter((x) => !knownAdminIds.has(x.id)),
      ...currentAdmins,
    ];
    // 旧备份索引只保存相对来源机器的文件路径；恢复到当前 DATA_DIR 时重新定位。
    if ((restored.backups ?? []).some((item) => !item || typeof item.id !== 'string'
        || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.id))) {
      return json(res, 400, { ok: false, error: 'bad_backup_index' });
    }
    restored.backups = (restored.backups ?? []).map((item) => ({
      ...item, file: join(dir, item.id + '.json'),
    }));
    // 附件字节与 JSON 备份同目录保存。恢复时逐个核对 ID、实际字节数，再把路径
    // 改写到当前 DATA_DIR；不能把旧服务器的绝对路径带到新机器。
    const attachmentDir = join(dir, b.id + '.files');
    const filesRoot = join(DATA_DIR, 'files');
    // 老版本备份可能包含未完成上传记录，但没有可恢复字节；这类临时记录不恢复。
    restored.files = restored.files.filter((row) => row?.status === 'ready');
    try {
      mkdirSync(filesRoot, { recursive: true });
      for (const row of restored.files) {
        if (!row || typeof row.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id) || row.status !== 'ready') {
          return json(res, 400, { ok: false, error: 'bad_backup_file_record' });
        }
        const source = join(attachmentDir, row.id);
        const actual = statSync(source).size;
        if (actual !== Number(row.size)) return json(res, 400, { ok: false, error: 'bad_backup_attachment_size' });
        if (!/^[0-9a-f]{64}$/i.test(String(row.backupSha256 || '')) || await sha256File(source) !== row.backupSha256) {
          return json(res, 400, { ok: false, error: 'bad_backup_attachment_checksum' });
        }
        const destination = join(filesRoot, row.id);
        copyFileSync(source, destination);
        row.storageKey = destination;
        delete row.backupSha256;
      }
    } catch {
      return json(res, 400, { ok: false, error: 'backup_attachment_missing' });
    }
    restoreState(restored);
    // restoreState 会整体替换快照状态；保留本次实际使用的备份索引，
    // 否则下一次校验同一份备份时会错误返回 backup_not_found。
    backups.add(b);
    audit.add({ action: 'admin.backup.restore', actorId: u.id, targetId: b.id });
    return json(res, 200, { ok: true, restored: b.id });
  }

  return false;
}
