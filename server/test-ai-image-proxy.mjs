import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const dir = mkdtempSync(join(tmpdir(), 'tiku-ai-image-'));
process.env.DATA_DIR = dir;
process.env.NODE_ENV = 'test';
process.env.AI_LOCAL_OPEN = '0';
process.env.STATE_FILE = join(dir, 'state.json');
process.env.DB_FILE = join(dir, 'state.db');
process.env.AI_SETUP_KEK = randomBytes(32).toString('base64');

let closeStorage = () => {};
try {
  const { closeStorage: close } = await import('./src/store.js');
  closeStorage = close;
  const { safeImageUrl, fetchAllowedImage, imageMime } = await import('./src/routes/misc.js');
  const { aiAuth } = await import('./src/routes/shared.js');
  assert.equal(aiAuth({ headers: { host: 'localhost:5177' }, socket: { remoteAddress: '203.0.113.9' } }), null,
    '远程请求不能伪造 Host: localhost 获得免登录权限');
  assert.equal(aiAuth({ headers: { host: 'localhost:5177' }, socket: { remoteAddress: '127.0.0.1' } })?.id, 'local-trial',
    '真实本机回环请求仍可使用本机试用');
  assert.equal(safeImageUrl('https://cdn.bcebos.com/a.png'), 'https://cdn.bcebos.com/a.png');
  assert.equal(safeImageUrl('https://evil.example/a.png'), '');
  assert.equal(safeImageUrl('file:///etc/passwd'), '');

  const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }];
  let calls = 0;
  const bytes = await fetchAllowedImage('https://cdn.bcebos.com/a.png', {
    lookupImpl: publicLookup,
    fetchImpl: async () => {
      calls++;
      return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
        status: 200, headers: { 'content-length': '8' },
      });
    },
  });
  assert.equal(calls, 1);
  assert.equal(imageMime(bytes), 'image/png');

  await assert.rejects(() => fetchAllowedImage('https://cdn.bcebos.com/a.png', {
    lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
    fetchImpl: async () => { throw new Error('private address should be rejected before fetch'); },
  }), /非公网 IP/);

  let redirectCalls = 0;
  await assert.rejects(() => fetchAllowedImage('https://cdn.bcebos.com/a.png', {
    lookupImpl: publicLookup,
    fetchImpl: async () => {
      redirectCalls++;
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
    },
  }), /重定向目标/);
  assert.equal(redirectCalls, 1, '拒绝跳转后不能继续请求目标地址');

  await assert.rejects(() => fetchAllowedImage('https://cdn.bcebos.com/a.png', {
    lookupImpl: publicLookup, maxBytes: 3,
    fetchImpl: async () => new Response(Buffer.from([1, 2, 3, 4]), { status: 200 }),
  }), (e) => e.status === 413);

  // DNS 重绑定回归：第一次解析给公网地址，若连接阶段重新解析则会得到回环地址。
  // 生产路径必须只用第一次验证通过的地址建连，不能命中本机服务。
  let localHits = 0;
  const localServer = createServer((_req, res) => { localHits++; res.end('local-secret'); });
  await new Promise((resolve, reject) => {
    localServer.once('error', reject);
    localServer.listen(0, '127.0.0.1', resolve);
  });
  const port = localServer.address().port;
  let lookupCalls = 0;
  const rebindingLookup = async () => {
    lookupCalls++;
    return [{ address: lookupCalls === 1 ? '8.8.8.8' : '127.0.0.1', family: 4 }];
  };
  const abort = new AbortController();
  const abortTimer = setTimeout(() => abort.abort(), 1200);
  try {
    await assert.rejects(() => fetchAllowedImage(`http://cdn.bcebos.com:${port}/a.png`, {
      lookupImpl: rebindingLookup, signal: abort.signal,
    }));
    assert.equal(lookupCalls, 1, '连接时不得再次查询域名');
    assert.equal(localHits, 0, 'DNS 第二次返回回环地址时不能连接本机服务');
  } finally {
    clearTimeout(abortTimer);
    await new Promise((resolve) => localServer.close(resolve));
  }

  console.log(JSON.stringify({ ok: true, allowlist: 'PASS', privateIp: 'PASS', redirect: 'PASS', streamedSizeLimit: 'PASS', dnsPinning: 'PASS' }, null, 2));
} finally {
  closeStorage();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
