// Windows Edge 按钮级流程：老师注册→建班→名单→退出→学生加入
// 需要 Edge；非 Windows 环境会失败，不加入默认 test:all。
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 8787;
const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'tiku-ui-flow-'));
const server = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root, env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json') }, stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let up = false;
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) { up = true; break; } } catch {} await sleep(100); }
  if (!up) throw new Error('server did not start');
  const r = spawnSync(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--virtual-time-budget=20000', `--user-data-dir=${join(dir, 'edge')}`, '--dump-dom', 'http://127.0.0.1:5177/server/cloud-flow-test.html'], { encoding: 'utf8', timeout: 40000 });
  const dom = r.stdout || '';
  if (!dom.includes('data-test="flow-ok"')) {
    const err = (dom.match(/flow-fail:([^"]+)/) || [])[1] || 'no flow marker';
    throw new Error(err);
  }
  console.log(JSON.stringify({ ok: true, flow: 'register -> class -> roster -> logout -> student join' }, null, 2));
} finally {
  server.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
