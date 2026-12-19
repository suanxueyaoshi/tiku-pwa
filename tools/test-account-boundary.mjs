// 账号边界：老师邀请码 + 学生一次性身份凭证。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';

const INVITE = 'invite-test-123';
const KEY = '55'.repeat(32);

await test('老师注册要邀请码；学生重复加入必须带 studentKey', async () => {
  const port = 19450 + Math.floor(Math.random() * 30);
  const dir = mkdtempSync(join(tmpdir(), 'tiku-account-boundary-'));
  const child = spawn(process.execPath, ['server/src/app.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir,
      NODE_ENV: 'production', CORS_ORIGIN: 'http://127.0.0.1:5177',
      AI_SETUP_KEK: KEY, TEACHER_INVITE_CODE: INVITE,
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

    const noInvite = await call('/api/teacher/register', { method: 'POST', body: { name: '王老师', username: 't1', password: 'pass12345' } });
    assert.equal(noInvite.status, 403);
    assert.equal(noInvite.data.error, 'invalid_invite');

    const reg = await call('/api/teacher/register', { method: 'POST', body: { name: '王老师', username: 't1', password: 'pass12345', inviteCode: INVITE } });
    assert.equal(reg.status, 201);
    const token = reg.data.token;
    assert.ok(token);

    const cls = await call('/api/classes', { method: 'POST', token, body: { name: '高一(1)班' } });
    assert.equal(cls.status, 201);
    const classId = cls.data.class.id;
    const classCode = cls.data.class.code;
    const roster = await call('/api/classes/' + classId + '/roster', {
      method: 'POST', token, body: { students: [{ name: '张三', studentNo: '01' }] },
    });
    assert.equal(roster.status, 200);
    const personal = roster.data.roster[0].joinCode;
    assert.match(personal, /^[0-9A-F]{8}$/);

    const first = await call('/api/student/join', { method: 'POST', body: { code: classCode, joinCode: personal } });
    assert.equal(first.status, 200);
    assert.ok(first.data.studentKey, '第一次加入必须下发 studentKey');
    assert.equal(first.data.user.name, '张三');

    const noKey = await call('/api/student/join', { method: 'POST', body: { code: classCode } });
    assert.equal(noKey.status, 401);
    assert.equal(noKey.data.error, 'join_code_required');

    const wrongKey = await call('/api/student/join', { method: 'POST', body: { code: classCode, studentKey: 'wrong' } });
    assert.equal(wrongKey.status, 401);

    const again = await call('/api/student/join', { method: 'POST', body: { code: classCode, studentKey: first.data.studentKey } });
    assert.equal(again.status, 200);
    assert.equal(again.data.user.id, first.data.user.id);

    const reset = await call('/api/classes/' + classId + '/roster/reset', {
      method: 'POST', token, body: { name: '张三', studentNo: '01' },
    });
    assert.equal(reset.status, 200);
    assert.ok(reset.data.joinCode);
    const second = await call('/api/student/join', { method: 'POST', body: { code: classCode, joinCode: reset.data.joinCode } });
    assert.equal(second.status, 200);
    assert.ok(second.data.studentKey);
  } finally {
    child.kill();
    await sleep(300);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows 文件锁 */ }
  }
});
