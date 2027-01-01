// 花名册移除学生：必须同步撤销成员关系、登录会话和学生设备密钥。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8817;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-roster-removal-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root,
  env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, { method = 'GET', body, token, localAddress } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : JSON.stringify(body);
    const req = httpRequest(base + path, {
      method,
      ...(localAddress ? { localAddress } : {}),
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
      },
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch {}
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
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
  const suffix = Date.now().toString(36);
  const teacher = await call('/api/teacher/register', {
    method: 'POST',
    body: { name: '花名册老师', username: 'roster_' + suffix, password: 'pass12345' },
  });
  assert.equal(teacher.status, 201);
  const cls = await call('/api/classes', { method: 'POST', token: teacher.data.token, body: { name: '花名册测试班' } });
  assert.equal(cls.status, 201);
  const classId = cls.data.class.id;
  const rosterSet = await call(`/api/classes/${classId}/roster`, {
    method: 'POST', token: teacher.data.token,
    body: { students: [{ name: '小明', studentNo: '001' }, { name: '小红', studentNo: '002' }] },
  });
  assert.equal(rosterSet.status, 200);
  const aliceCode = rosterSet.data.roster.find((x) => x.name === '小明').joinCode;
  const bobCode = rosterSet.data.roster.find((x) => x.name === '小红').joinCode;

  const alice = await call('/api/student/join', {
    method: 'POST', body: { code: cls.data.class.code, joinCode: aliceCode },
  });
  const bob = await call('/api/student/join', {
    method: 'POST', body: { code: cls.data.class.code, joinCode: bobCode },
  });
  assert.equal(alice.status, 200);
  assert.equal(bob.status, 200);
  assert.ok(alice.data.studentKey && bob.data.studentKey);

  // 两名学生都能先正常使用自己的登录凭据。
  assert.equal((await call('/api/me', { token: alice.data.token })).status, 200);
  assert.equal((await call('/api/me', { token: bob.data.token })).status, 200);

  // 老师只保留小红：小明必须同时失去成员关系、旧 token 和旧 studentKey。
  const reduced = await call(`/api/classes/${classId}/roster`, {
    method: 'POST', token: teacher.data.token,
    body: { students: [{ name: '小红', studentNo: '002' }] },
  });
  assert.equal(reduced.status, 200);
  assert.equal(reduced.data.count, 1);
  assert.equal((await call('/api/me', { token: alice.data.token })).status, 401, '被移出学生的旧会话必须失效');
  assert.equal((await call('/api/me', { token: bob.data.token })).status, 200, '仍在名单的学生会话不能被误伤');

  const aliceRejoin = await call('/api/student/join', {
    method: 'POST', body: { code: cls.data.class.code, studentKey: alice.data.studentKey },
  });
  assert.equal(aliceRejoin.status, 401, '被移出学生的旧 studentKey 不能重新加入');
  const bobRejoin = await call('/api/student/join', {
    method: 'POST', body: { code: cls.data.class.code, studentKey: bob.data.studentKey },
  });
  assert.equal(bobRejoin.status, 200, '仍在名单的学生应能用自己的 studentKey 恢复登录');

  // 老师把花名册全部清空后，不能因 roster.length===0 而退化成“只凭班级码随便加入”。
  const emptied = await call(`/api/classes/${classId}/roster`, {
    method: 'POST', token: teacher.data.token, body: { students: [] },
  });
  assert.equal(emptied.status, 200);
  assert.equal((await call('/api/me', { token: bob.data.token })).status, 401, '清空名单后原学生会话也应失效');
  const bobOldKey = await call('/api/student/join', {
    method: 'POST', body: { code: cls.data.class.code, studentKey: bob.data.studentKey },
  });
  assert.equal(bobOldKey.status, 401, '清空名单后旧 studentKey 不能重新加入');
  // 使用第二个本机回环地址，避免前面五次正常加入/恢复请求触发同 IP 限流；
  // 这样本断言真正进入花名册权限判断，而不是只测到 429 限流。
  const stranger = await call('/api/student/join', {
    method: 'POST', body: { code: cls.data.class.code, name: '陌生人', studentNo: '999' },
    localAddress: '127.0.0.2',
  });
  assert.equal(stranger.status, 401, '曾设置过花名册的班级，清空后也不能只凭班级码加入');

  // 从未设置过花名册的新班级仍保留原有的班级码加入方式。
  const openClass = await call('/api/classes', { method: 'POST', token: teacher.data.token, body: { name: '未设置花名册的新班' } });
  const openJoin = await call('/api/student/join', {
    method: 'POST', body: { code: openClass.data.class.code, name: '自由加入学生', studentNo: '100' },
    localAddress: '127.0.0.2',
  });
  assert.equal(openJoin.status, 200, '从未设置花名册的新班级仍可按原方式加入');

  console.log(JSON.stringify({ ok: true, removedStudentOldSession: 401, retainedStudentSession: 200, removedStudentOldKey: 401, retainedStudentKey: 200, emptyRosterJoin: 401, neverConfiguredRosterJoin: 200 }, null, 2));
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
