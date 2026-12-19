// 服务端 admin：账号、班级、审计；teacher 不能进管理接口。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';

await test('admin 可管账号/班级/审计，teacher 被拒', async () => {
  const port = 19550 + Math.floor(Math.random() * 30);
  const dir = mkdtempSync(join(tmpdir(), 'tiku-admin-panel-'));
  const child = spawn(process.execPath, ['server/src/app.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir,
      NODE_ENV: 'test', ADMIN_BOOTSTRAP_CODE: 'admin-panel-code', AI_SETUP_KEK: '66'.repeat(32),
    },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const call = async (path, { method = 'GET', body, token } = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body == null ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      try { if ((await fetch(base + '/health')).ok) up = true; } catch { /* 等 */ }
      await sleep(150);
    }
    assert.ok(up, '服务端没起来');
    const boot = await call('/api/admin/bootstrap', { method: 'POST', body: { name: '管理员', username: 'admin1', password: 'pass12345', code: 'admin-panel-code' } });
    assert.equal(boot.status, 201);
    const adminToken = boot.data.token;

    const created = await call('/api/admin/users', { method: 'POST', token: adminToken, body: { name: '李老师', username: 'teacher1', password: '', role: 'teacher' } });
    assert.equal(created.status, 201);
    assert.ok(created.data.initialPassword);
    const teacherId = created.data.user.id;

    const users = await call('/api/admin/users', { token: adminToken });
    assert.equal(users.status, 200);
    assert.ok(users.data.users.some((u) => u.id === teacherId));

    const cls = await call('/api/admin/classes', { method: 'POST', token: adminToken, body: { name: '高二(2)班', teacherId } });
    assert.equal(cls.status, 201);
    const classId = cls.data.class.id;

    const classes = await call('/api/admin/classes', { token: adminToken });
    assert.ok(classes.data.classes.some((c) => c.id === classId && c.teacherName === '李老师'));

    const disabled = await call('/api/admin/users/' + teacherId + '/status', { method: 'POST', token: adminToken, body: { status: 'disabled' } });
    assert.equal(disabled.status, 200);
    const disabledLogin = await call('/api/teacher/login', { method: 'POST', body: { username: 'teacher1', password: created.data.initialPassword } });
    assert.equal(disabledLogin.status, 403);
    const enabled = await call('/api/admin/users/' + teacherId + '/status', { method: 'POST', token: adminToken, body: { status: 'active' } });
    assert.equal(enabled.status, 200);

    const reset = await call('/api/admin/users/' + teacherId + '/reset-password', { method: 'POST', token: adminToken, body: {} });
    assert.equal(reset.status, 200);
    assert.ok(reset.data.initialPassword);

    const archived = await call('/api/admin/classes/' + classId + '/archive', { method: 'POST', token: adminToken, body: {} });
    assert.equal(archived.status, 200);
    const audit = await call('/api/admin/audit?limit=50', { token: adminToken });
    assert.equal(audit.status, 200);
    assert.ok(audit.data.audit.some((a) => a.action === 'admin.user.create'));
    assert.ok(audit.data.audit.some((a) => a.action === 'admin.class.archive'));

    const teacherLogin = await call('/api/teacher/login', { method: 'POST', body: { username: 'teacher1', password: reset.data.initialPassword } });
    assert.equal(teacherLogin.status, 200);
    const denied = await call('/api/admin/users', { token: teacherLogin.data.token });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.error, 'admin_only');
  } finally {
    child.kill();
    await sleep(300);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows 文件锁 */ }
  }
});
