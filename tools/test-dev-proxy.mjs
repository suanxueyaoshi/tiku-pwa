// 本地预览的 /api/* 同源转发回归（解决 5177 → 8787 的 CORS 预检失败）
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from './lib/harness.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await test('dev-server 把 /api/* 同源转发到后端：方法、body、Authorization 都保留', async () => {
  const mockPort = 18970 + Math.floor(Math.random() * 9);
  const devPort = 18980 + Math.floor(Math.random() * 9);
  let seen = null;
  const mock = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen = { url: req.url, method: req.method, body, auth: req.headers.authorization || '' };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, forwarded: true, path: req.url }));
    });
  });
  await new Promise((r) => mock.listen(mockPort, '127.0.0.1', r));

  const child = spawn(process.execPath, ['tools/dev-server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(devPort), AI_BACKEND: `http://127.0.0.1:${mockPort}`, IDLE_MIN: '0' },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${devPort}`;
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      try { if ((await fetch(base + '/')).ok) up = true; } catch {}
      await sleep(150);
    }
    assert.ok(up, 'dev-server 没起来');

    const html = await (await fetch(base + '/')).text();
    assert.ok(html.includes('<html'), '静态首页不能被代理破坏');

    const r = await fetch(base + '/api/ai/setup?from=test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer tok123' },
      body: JSON.stringify({ apiKey: 'abc.def' }),
    });
    const j = await r.json().catch(() => ({}));
    assert.equal(r.status, 200);
    assert.equal(j.forwarded, true, '应该拿到后端 JSON，而不是 SPA 兜底的 index.html');
    assert.equal(seen.method, 'POST');
    assert.equal(seen.url, '/api/ai/setup?from=test', 'query 也要转发');
    assert.equal(JSON.parse(seen.body).apiKey, 'abc.def');
    assert.equal(seen.auth, 'Bearer tok123');
  } finally {
    child.kill();
    mock.close();
    await sleep(300);
  }
});

await test('后端没启动时，/api/* 返回明确的 backend_unreachable，不再伪装成 index.html', async () => {
  const devPort = 18990 + Math.floor(Math.random() * 8);
  const child = spawn(process.execPath, ['tools/dev-server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(devPort), AI_BACKEND: 'http://127.0.0.1:1', IDLE_MIN: '0' },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${devPort}`;
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(base + '/')).ok) up = true; } catch {} await sleep(150); }
    assert.ok(up);
    const r = await fetch(base + '/api/ai/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const j = await r.json().catch(() => ({}));
    assert.equal(r.status, 502);
    assert.equal(j.error, 'backend_unreachable');
  } finally { child.kill(); await sleep(300); }
});
