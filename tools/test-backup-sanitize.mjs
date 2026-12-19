// 手动备份不能带走会话 token / 在线态；文件权限尽力收紧。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';

await test('手动备份剔除 sessions/presence，且备份文件可读', async () => {
  const port = 19350 + Math.floor(Math.random() * 30);
  const dir = mkdtempSync(join(tmpdir(), 'tiku-backup-sanitize-'));
  const child = spawn(process.execPath, ['server/src/app.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir,
      NODE_ENV: 'test', CORS_ORIGIN: '', AI_SETUP_KEK: '44'.repeat(32), ADMIN_BOOTSTRAP_CODE: 'admin-test-123',
    },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      try { if ((await fetch(base + '/health')).ok) up = true; } catch { /* 等 */ }
      await sleep(150);
    }
    assert.ok(up, '服务端没起来');
    const reg = await fetch(base + '/api/teacher/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '备份测试', username: 'backup_' + Date.now().toString(36), password: 'pass12345' }),
    });
    const teacherToken = (await reg.json()).token;
    assert.ok(teacherToken);
    const denied = await fetch(base + '/api/backup', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + teacherToken, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(denied.status, 403, 'teacher 不能整库备份');

    const boot = await fetch(base + '/api/admin/bootstrap', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '管理员', username: 'admin_backup', password: 'pass12345', code: 'admin-test-123' }),
    });
    const token = (await boot.json()).token;
    assert.ok(token, '管理员初始化失败');
    const bak = await fetch(base + '/api/backup', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(bak.status, 201);
    const files = readdirSync(join(dir, 'backups')).filter((f) => f.endsWith('.json'));
    assert.equal(files.length, 1);
    const raw = readFileSync(join(dir, 'backups', files[0]), 'utf8');
    assert.ok(!raw.includes('"sessions"'), '备份里不能有 sessions');
    assert.ok(!raw.includes('"presence"'), '备份里不能有 presence');
    assert.ok(!raw.includes(token), '备份里不能有当前 session token');
  } finally {
    child.kill();
    await sleep(300);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows 文件锁 */ }
  }
});
