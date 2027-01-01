// 安全回归：退出后 token 失效、未登录写接口 401
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8803;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-sec-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root, env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), ADMIN_BOOTSTRAP_CODE: 'security-bootstrap-test' }, stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
async function waitUp() { for (let i = 0; i < 40; i++) { try { if ((await fetch(base + '/health')).ok) return; } catch {} await sleep(100); } throw new Error('server did not start'); }
async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
try {
  await waitUp();
  const suffix = Date.now().toString(36);
  const weak = await call('/api/teacher/register', { method: 'POST', body: { name: '弱密码老师', username: 'weak_' + suffix, password: '12345678' } });
  assert(weak.status === 400 && weak.data.error === 'weak_password', '纯数字弱密码必须拒绝');
  const objectPassword = await call('/api/teacher/register', { method: 'POST', body: { name: '异常密码老师', username: 'weak_object_' + suffix, password: { value: 'pass12345' } } });
  assert(objectPassword.status === 400 && objectPassword.data.error === 'weak_password', '注册密码必须是字符串，不能把对象自动转换成密码');
  const t = await call('/api/teacher/register', { method: 'POST', body: { name: '安全老师', username: ' sec_' + suffix + ' ', password: 'pass12345' } });
  assert(t.status === 201 && t.data.token && t.data.user, '注册应成功');
  const duplicate = await call('/api/teacher/register', { method: 'POST', body: { name: '重复账号', username: 'sec_' + suffix, password: 'pass12345' } });
  assert(duplicate.status === 409, '用户名去除首尾空格后必须按同一账号查重');
  const badBootstrapPassword = await call('/api/admin/bootstrap', { method: 'POST', body: { name: '异常管理员', username: 'bad_admin_' + suffix, password: { value: 'adminpass123' }, code: 'security-bootstrap-test' } });
  assert(badBootstrapPassword.status === 400 && badBootstrapPassword.data.error === 'weak_password', '管理员引导密码必须是字符串');
  const admin = await call('/api/admin/bootstrap', { method: 'POST', body: { name: '安全管理员', username: ' admin_' + suffix + ' ', password: 'adminpass123', code: 'security-bootstrap-test' } });
  assert(admin.status === 201 && admin.data.token, '测试管理员引导应成功');
  const badAdminCreate = await call('/api/admin/users', { method: 'POST', token: admin.data.token, body: { name: '异常密码账号', username: 'bad_created_' + suffix, password: { value: 'pass12345' } } });
  assert(badAdminCreate.status === 400 && badAdminCreate.data.error === 'weak_password', '管理员创建账号时密码必须是字符串');
  const me1 = await call('/api/me', { token: t.data.token });
  assert(me1.status === 200, '登录后 /api/me 应 200');
  const cp = await call('/api/account/change-password', {
    method: 'POST', token: t.data.token,
    body: { oldPassword: 'pass123', newPassword: 'NewPass456' },
  });
  assert(cp.status === 200 && cp.data.token, '修改密码应成功并返回新 token');
  const oldAfterCp = await call('/api/me', { token: t.data.token });
  assert(oldAfterCp.status === 401, '修改密码后旧 token 必须失效');
  const newAfterCp = await call('/api/me', { token: cp.data.token });
  assert(newAfterCp.status === 200, '修改密码后新 token 应 200');
  const out = await call('/api/logout', { method: 'POST', token: cp.data.token, body: {} });
  assert(out.status === 200, '退出应成功');
  const me2 = await call('/api/me', { token: cp.data.token });
  assert(me2.status === 401, '退出后 token 必须失效');
  const write = await call('/api/sync/push', { method: 'POST', body: { changes: [] } });
  assert(write.status === 401, '未登录写接口必须 401');
  const t2 = await call('/api/teacher/register', { method: 'POST', body: { name: '待停用老师', username: 'sec_disabled_' + suffix, password: 'pass12345' } });
  assert(t2.status === 201 && t2.data.token, '第二个测试教师注册应成功');
  const disabled = await call('/api/admin/users/' + t2.data.user.id + '/status', { method: 'POST', token: admin.data.token, body: { status: 'disabled' } });
  assert(disabled.status === 200, '管理员停用教师应成功');
  const disabledMe = await call('/api/me', { token: t2.data.token });
  assert(disabledMe.status === 401, '停用账号后旧会话必须失效');
  console.log(JSON.stringify({ ok: true, before: me1.status, logout: out.status, after: me2.status, writeNoAuth: write.status, disabled: disabled.status, disabledOldSession: disabledMe.status }, null, 2));
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
