// 录题前体检脚本回归：确保它抓得住「端口没人监听」和「端口被冒牌服务占着」两种坑。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { test } from './lib/harness.mjs';

const src = readFileSync('tools/check-backend.mjs', 'utf8');

await test('体检脚本：探测自家后端独有路由，而不是只看端口通不通', () => {
  assert.match(src, /\/api\/ai\/pricing/, '用 AI 路由判定是不是本项目后端');
  assert.match(src, /"ok"/, '要校验 ok 字段，光有响应不算');
  assert.match(src, /netstat/, '端口被占时要能查出是谁占的');
});

await test('体检脚本：端口没人监听 → 报问题且退出码 1', () => {
  const r = spawnSync(process.execPath, ['tools/check-backend.mjs', '--json'], {
    env: { ...process.env, FRONT_PORT: '58991', BACK_PORT: '58992' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 1, '有问题必须非零退出，方便别的脚本判断');
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.ok(out.findings.some((f) => f.level === 'bad' && /没有服务在监听/.test(f.msg)), '要明确指出后端没起');
  assert.ok(out.findings.some((f) => /启动提库/.test(f.msg)), '要给处理建议');
});

await test('体检脚本：端口被占用但不是自家后端 → 报 502 根因', async () => {
  // 临时起一个「在监听但没有 AI 路由」的假服务，模拟占用 8787 的冒牌进程。
  const fake = http.createServer((_req, res) => { res.writeHead(404); res.end('not_found'); });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const port = fake.address().port;
  try {
    const r = spawnSync(process.execPath, ['tools/check-backend.mjs', '--json'], {
      env: { ...process.env, FRONT_PORT: '5177', BACK_PORT: String(port) },
      encoding: 'utf8',
    });
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, false, '冒牌服务必须判为问题');
    assert.ok(out.findings.some((f) => f.level === 'bad' && /不是本项目的后端/.test(f.msg)), '要指出端口被冒牌服务占');
  } finally {
    await new Promise((resolve) => fake.close(resolve));
  }
});

await test('双击入口存在且调用体检脚本', () => {
  const cmd = readFileSync('体检-录题前检查.cmd', 'utf8');
  assert.match(cmd, /check-backend\.mjs/, '入口要调用体检脚本');
  assert.match(cmd, /chcp 65001/, '中文不乱码');
});

console.log('\n后端体检脚本回归通过\n');
