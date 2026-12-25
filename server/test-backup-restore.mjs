// 备份恢复回归：备份不含会话/在线状态，恢复时应正常补空并撤销旧令牌。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8819;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-backup-restore-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root,
  env: { ...process.env, PORT: String(port), DATA_DIR: join(dir, 'data'), STATE_FILE: join(dir, 'state.json'), DB_FILE: join(dir, 'state.db'), ADMIN_BOOTSTRAP_CODE: 'backup-test-bootstrap' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body == null ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/health')).ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('server did not start');
}
try {
  await waitUp();
  const boot = await call('/api/admin/bootstrap', { method: 'POST', body: {
    code: 'backup-test-bootstrap', username: 'backup_admin', password: 'admin-pass-123', name: '备份管理员',
  } });
  assert.equal(boot.status, 201, '首次管理员初始化应成功');
  const beforeBackupTeacher = await call('/api/teacher/register', { method: 'POST', body: {
    username: 'before_backup_teacher', password: 'teacher-pass-123', name: '备份前老师',
  } });
  assert.equal(beforeBackupTeacher.status, 201, '备份前创建老师应成功');
  const beforeBackupClass = await call('/api/classes', {
    method: 'POST', token: beforeBackupTeacher.data.token, body: { name: '备份时已有班级' },
  });
  assert.equal(beforeBackupClass.status, 201, '备份前创建班级应成功');

  const backup = await call('/api/backup', { method: 'POST', token: boot.data.token, body: {} });
  assert.equal(backup.status, 201, '管理员应能创建备份');

  // 模拟备份文件被篡改：当前管理员的密码哈希和角色不能被旧备份覆盖。
  const backupFile = join(dir, 'data', 'backups', backup.data.id + '.json');
  const tampered = JSON.parse(readFileSync(backupFile, 'utf8'));
  const adminRow = tampered.users.find((x) => x.id === boot.data.user.id);
  assert.ok(adminRow, '备份中应包含管理员记录');
  adminRow.passwordHash = 'tampered-password-hash';
  adminRow.role = 'teacher';
  writeFileSync(backupFile, JSON.stringify(tampered), 'utf8');

  // 复用备份前的同一位老师新增班级，避免触发生产环境“多教师时禁止恢复”的保护规则。
  // 这样仍能验证班级列表回滚，同时不改变或绕过恢复保护。
  const afterBackupClass = await call('/api/classes', {
    method: 'POST', token: beforeBackupTeacher.data.token, body: { name: '备份后新增班级' },
  });
  assert.equal(afterBackupClass.status, 201, '备份后新增班级应成功');

  const restored = await call(`/api/restore/${backup.data.id}`, { method: 'POST', token: boot.data.token, body: {} });
  assert.equal(restored.status, 200, '合法备份必须能够恢复');
  assert.equal((await call('/api/me', { token: boot.data.token })).status, 401, '恢复后旧会话必须失效');

  // 重新登录后，结构不完整的备份必须在改动任何数据前被拒绝。
  const currentLogin = await call('/api/teacher/login', { method: 'POST', body: { username: 'backup_admin', password: 'admin-pass-123' } });
  assert.equal(currentLogin.status, 200, '恢复后当前管理员原密码必须仍可登录');
  const validBackupForTampering = JSON.parse(readFileSync(backupFile, 'utf8'));
  const malformed = structuredClone(validBackupForTampering);
  delete malformed.classes;
  writeFileSync(backupFile, JSON.stringify(malformed), 'utf8');
  const rejectedMalformed = await call(`/api/restore/${backup.data.id}`, { method: 'POST', token: currentLogin.data.token, body: {} });
  assert.equal(rejectedMalformed.status, 400, '缺少关键数据表的备份必须被拒绝');
  assert.equal((await call('/api/me', { token: currentLogin.data.token })).status, 200, '拒绝损坏备份后当前会话仍有效');

  const forged = structuredClone(validBackupForTampering);
  forged.users.push({ id: 'forged-admin', username: 'forged', role: 'admin', passwordHash: 'x', status: 'active' });
  writeFileSync(backupFile, JSON.stringify(forged), 'utf8');
  const rejectedForgedAdmin = await call(`/api/restore/${backup.data.id}`, { method: 'POST', token: currentLogin.data.token, body: {} });
  assert.equal(rejectedForgedAdmin.status, 400, '备份不能新增管理员');
  assert.equal((await call('/api/me', { token: currentLogin.data.token })).status, 200, '拒绝伪造管理员后当前会话仍有效');

  const relogin = await call('/api/teacher/login', { method: 'POST', body: {
    username: 'backup_admin', password: 'admin-pass-123',
  } });
  assert.equal(relogin.status, 200, '恢复后的管理员应能重新登录');
  const users = await call('/api/admin/users', { token: relogin.data.token });
  assert.equal(users.status, 200);
  assert.deepEqual(
    users.data.users.map((u) => u.username).sort(),
    ['backup_admin', 'before_backup_teacher'].sort(),
    '恢复应回到备份时账号状态',
  );
  const restoredClasses = await call('/api/admin/classes', { token: relogin.data.token });
  assert.equal(restoredClasses.status, 200, '管理员应能读取恢复后的班级列表');
  assert.deepEqual(
    restoredClasses.data.classes.map((c) => c.name),
    ['备份时已有班级'],
    '恢复后的班级列表必须与备份时一致，备份后新增班级应消失',
  );

  console.log(JSON.stringify({
    ok: true, backupCreated: 201, restore: 200, oldSessionAfterRestore: 401,
    adminRelogin: 200, restoredUsernames: ['backup_admin', 'before_backup_teacher'],
    restoredClasses: ['备份时已有班级'],
  }, null, 2));
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
