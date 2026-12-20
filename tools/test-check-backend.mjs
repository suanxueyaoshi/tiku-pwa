// 录题前体检脚本回归：确保它抓得住「端口没人监听」和「端口被冒牌服务占着」两种坑。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import { test } from './lib/harness.mjs';

const execFileAsync = promisify(execFile);

// 必须异步跑子进程：假服务起在本进程里，同步 spawn 会阻塞事件循环，假服务无法应答，
// 探测方只能等到超时，把「被冒牌服务占着」误判成「没人监听」。
async function runCheck(env) {
  try {
    const { stdout } = await execFileAsync(process.execPath, ['tools/check-backend.mjs', '--json'], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
    return { code: 0, stdout };
  } catch (e) {
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '' };
  }
}

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

await test('体检脚本：认出自家后端（/api/ai/pricing 返回 ok:true），不是只看端口通不通', async () => {
  const front = await serve((_req, res) => { res.writeHead(200); res.end('{}'); });
  const back = await serve((req, res) => {
    if (req.url === '/api/ai/pricing') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }
    else { res.writeHead(404); res.end('not_found'); }
  });
  try {
    const r = await runCheck({ FRONT_PORT: String(front.port), BACK_PORT: String(back.port) });
    assert.equal(r.code, 0, '自家前后端都在跑时体检应通过');
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, true);
    assert.ok(out.findings.some((f) => f.level === 'ok' && /是本项目服务/.test(f.msg)), '要确认端口上是自家后端');
    assert.ok(!out.findings.some((f) => /不是本项目的后端/.test(f.msg)), '自家后端不能被判成冒牌服务');
  } finally {
    await front.close();
    await back.close();
  }
});

await test('体检脚本：/api/ai/pricing 有响应但 ok 不是 true → 仍判为冒牌服务', async () => {
  // 光「有响应」不算自家后端：旧实现只认 ok:true，这条把该语义钉成行为断言。
  const back = await serve((req, res) => {
    if (req.url === '/api/ai/pricing') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":false}'); }
    else { res.writeHead(404); res.end('not_found'); }
  });
  try {
    const r = await runCheck({ FRONT_PORT: '58994', BACK_PORT: String(back.port) });
    assert.equal(r.code, 1, '不是自家后端就必须非零退出');
    const out = JSON.parse(r.stdout);
    assert.ok(out.findings.some((f) => f.level === 'bad' && /不是本项目的后端/.test(f.msg)), 'ok 不为 true 时不能当成自家后端');
  } finally {
    await back.close();
  }
});

await test('体检脚本：端口没人监听 → 报问题且退出码 1', async () => {
  const r = await runCheck({ FRONT_PORT: '58991', BACK_PORT: '58992' });
  assert.equal(r.code, 1, '有问题必须非零退出，方便别的脚本判断');
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.ok(out.findings.some((f) => f.level === 'bad' && /没有服务在监听/.test(f.msg)), '要明确指出后端没起');
  assert.ok(out.findings.some((f) => /启动提库/.test(f.msg)), '要给处理建议');
});

await test('体检脚本：端口被占用但不是自家后端 → 报 502 根因', async () => {
  // 临时起一个「在监听但没有 AI 路由」的假服务，模拟占用 8787 的冒牌进程。
  const fake = await serve((_req, res) => { res.writeHead(404); res.end('not_found'); });
  try {
    const r = await runCheck({ FRONT_PORT: '58993', BACK_PORT: String(fake.port) });
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, false, '冒牌服务必须判为问题');
    const hit = out.findings.find((f) => f.level === 'bad' && /不是本项目的后端/.test(f.msg));
    assert.ok(hit, '要指出端口被冒牌服务占');
    assert.match(hit.msg, /502/, '要保留 502 根因提示');
  } finally {
    await fake.close();
  }
});

await test('双击入口存在且调用体检脚本', () => {
  const cmd = readFileSync('体检-录题前检查.cmd', 'utf8');
  assert.match(cmd, /check-backend\.mjs/, '入口要调用体检脚本');
  assert.match(cmd, /chcp 65001/, '中文不乱码');
});

console.log('\n后端体检脚本回归通过\n');
