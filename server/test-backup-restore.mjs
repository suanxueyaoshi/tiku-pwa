// 备份恢复回归：备份不含会话/在线状态，恢复时应正常补空并撤销旧令牌。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8819;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-backup-restore-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root,
  env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), ADMIN_BOOTSTRAP_CODE: 'backup-test-bootstrap' },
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
  const backup = await call('/api/backup', { method: 'POST', token: boot.data.token, body: {} });
  assert.equal(backup.status, 201, '管理员应能创建备份');

  const teacher = await call('/api/teacher/register', { method: 'POST', body: {
    username: 'after_backup_teacher', password: 'teacher-pass-123', name: '备份后新增老师',
  } });
  assert.equal(teacher.status, 201, '备份后新增老师应成功');

  const restored = await call(`/api/restore/${backup.data.id}`, { method: 'POST', token: boot.data.token, body: {} });
  assert.equal(restored.status, 200, '合法备份必须能够恢复');
  assert.equal((await call('/api/me', { token: boot.data.token })).status, 401, '恢复后旧会话必须失效');

  const relogin = await call('/api/teacher/login', { method: 'POST', body: {
    username: 'backup_admin', password: 'admin-pass-123',
  } });
  assert.equal(relogin.status, 200, '恢复后的管理员应能重新登录');
  const users = await call('/api/admin/users', { token: relogin.data.token });
  assert.equal(users.status, 200);
  assert.deepEqual(users.data.users.map((u) => u.username), ['backup_admin'], '恢复应回到备份时账号状态');

  console.log(JSON.stringify({ ok: true, backupCreated: 201, restore: 200, oldSessionAfterRestore: 401, adminRelogin: 200, restoredUsernames: ['backup_admin'] }, null, 2));
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
