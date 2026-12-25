// 文件上传边界与同 offset 并发回归测试。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8817;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-file-security-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root,
  env: { ...process.env, PORT: String(port), NODE_ENV: 'test', FILE_UPLOAD_TTL_MS: '2000', DATA_DIR: join(dir, 'data'), STATE_FILE: join(dir, 'state.json'), DB_FILE: join(dir, 'state.db') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp() {
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/health')).ok) return; } catch {} await sleep(100); }
  throw new Error('server did not start');
}
async function request(path, { method = 'GET', body, token, raw = false } = {}) {
  return fetch(base + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(raw ? { 'content-type': 'application/octet-stream' } : { 'content-type': 'application/json' }) },
    body: body == null ? undefined : raw ? body : JSON.stringify(body),
  });
}
try {
  await waitUp();
  const suffix = Date.now().toString(36);
  const reg = await request('/api/teacher/register', { method: 'POST', body: { name: '上传安全测试', username: 'upload_' + suffix, password: 'Pass12345' } });
  assert.equal(reg.status, 201, '测试教师注册成功');
  const teacher = await reg.json();
  for (const size of [-1, 0, 1.5, 2.25, 300 * 1024 * 1024 + 1]) {
    const bad = await request('/api/files/init', { method: 'POST', token: teacher.token, body: { name: 'bad.pdf', size } });
    assert.equal(bad.status, 400, `非法文件大小 ${size} 必须拒绝`);
  }

  const foreignClassTeacher = await request('/api/teacher/register', { method: 'POST', body: { name: '另一位老师', username: 'upload_other_' + suffix, password: 'Pass12345' } });
  assert.equal(foreignClassTeacher.status, 201);
  const other = await foreignClassTeacher.json();
  const ownClassRes = await request('/api/classes', { method: 'POST', token: teacher.token, body: { name: '上传归属班' } });
  assert.equal(ownClassRes.status, 201);
  const ownClass = (await ownClassRes.json()).class;
  const otherClassRes = await request('/api/classes', { method: 'POST', token: other.token, body: { name: '他人班级' } });
  assert.equal(otherClassRes.status, 201);
  const otherClass = (await otherClassRes.json()).class;
  const unknownClassFile = await request('/api/files/init', { method: 'POST', token: teacher.token, body: { name: 'unknown.pdf', size: 1, classId: 'not-a-real-class' } });
  assert.equal(unknownClassFile.status, 404, '不存在的班级不能写入文件归属');
  const foreignClassFile = await request('/api/files/init', { method: 'POST', token: teacher.token, body: { name: 'foreign.pdf', size: 1, classId: otherClass.id } });
  assert.equal(foreignClassFile.status, 403, '教师不能把文件挂到其他教师的班级');
  const ownClassFile = await request('/api/files/init', { method: 'POST', token: teacher.token, body: { name: 'own.pdf', size: 1, classId: ownClass.id } });
  assert.equal(ownClassFile.status, 201, '教师可以把文件挂到自己有效班级');

  const unsafeMimeInit = await request('/api/files/init', { method: 'POST', token: teacher.token, body: { name: 'mime.pdf', size: 1, mime: 'application/pdf\r\nX-Injected: yes' } });
  assert.equal(unsafeMimeInit.status, 201, '异常 MIME 不应破坏上传流程');
  const unsafeMimeFile = await unsafeMimeInit.json();
  const mimeChunk = await request(`/api/files/${unsafeMimeFile.id}/chunk?offset=0`, { method: 'PUT', token: teacher.token, body: Buffer.from([7]), raw: true });
  assert.equal(mimeChunk.status, 200);
  const mimeComplete = await request(`/api/files/${unsafeMimeFile.id}/complete`, { method: 'POST', token: teacher.token, body: {} });
  assert.equal(mimeComplete.status, 200);
  const mimeDownload = await request(`/api/files/${unsafeMimeFile.id}`, { token: teacher.token });
  assert.equal(mimeDownload.status, 200);
  assert.equal(mimeDownload.headers.get('content-type'), 'application/octet-stream', '危险 MIME 必须降级为安全默认类型');
  assert.equal(mimeDownload.headers.get('x-injected'), null, '上传时的 MIME 不能注入下载响应头');

  const init = await request('/api/files/init', { method: 'POST', token: teacher.token, body: { name: 'race.pdf', size: 8 } });
  assert.equal(init.status, 201);
  const { id } = await init.json();
  const first = Buffer.from([1, 2, 3, 4]);
  const second = Buffer.from([5, 6, 7, 8]);
  const sameOffset = await Promise.all([
    request(`/api/files/${id}/chunk?offset=0`, { method: 'PUT', token: teacher.token, body: first, raw: true }),
    request(`/api/files/${id}/chunk?offset=0`, { method: 'PUT', token: teacher.token, body: second, raw: true }),
  ]);
  const statuses = sameOffset.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409], '相同 offset 并发上传只能一个成功，另一个必须收到冲突');
  const accepted = sameOffset.find((r) => r.status === 200);
  const acceptedBody = await accepted.json();
  assert.equal(acceptedBody.received, 4);
  const tail = await request(`/api/files/${id}/chunk?offset=4`, { method: 'PUT', token: teacher.token, body: Buffer.from([9, 10, 11, 12]), raw: true });
  assert.equal(tail.status, 200);
  const complete = await request(`/api/files/${id}/complete`, { method: 'POST', token: teacher.token, body: {} });
  assert.equal(complete.status, 200);
  const download = await request(`/api/files/${id}`, { token: teacher.token });
  assert.equal(download.status, 200);
  const actual = Buffer.from(await download.arrayBuffer());
  assert.equal(actual.length, 8);
  assert.deepEqual([...actual.slice(4)], [9, 10, 11, 12], '并发写入不能把第二个请求的数据混入文件尾部');

  // 未完成上传会计入配额；超过 TTL 后，下次上传触发清理并释放记录与磁盘空间。
  for (let i = 0; i < 3; i++) {
    const abandoned = await request('/api/files/init', { method: 'POST', token: teacher.token,
      body: { name: `abandoned-${i}.pdf`, size: 300 * 1024 * 1024 } });
    assert.equal(abandoned.status, 201, '未完成上传记录应可创建');
  }
  const quotaFull = await request('/api/files/init', { method: 'POST', token: teacher.token,
    body: { name: 'quota-full.pdf', size: 200 * 1024 * 1024 } });
  assert.equal(quotaFull.status, 413, '未完成上传应暂时计入配额');
  await sleep(2150);
  const afterExpiry = await request('/api/files/init', { method: 'POST', token: teacher.token,
    body: { name: 'after-expiry.pdf', size: 300 * 1024 * 1024 } });
  assert.equal(afterExpiry.status, 201, '超过 TTL 后应清理未完成上传并释放配额');

  console.log(JSON.stringify({ ok: true, invalidSizes: 'PASS (5 cases)', sameOffsetRace: 'PASS (one 200, one 409)', finalSizeAndDownload: 'PASS', abandonedUploadExpiry: 'PASS' }, null, 2));
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 250));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
