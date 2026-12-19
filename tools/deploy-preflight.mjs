// 上线预检：一条命令确认「这份代码能不能上服务器」。
// 用法：node tools/deploy-preflight.mjs   （或 npm run deploy:preflight）
// 它只做检查和构建，不改生产配置、不联网部署；最后打印「运维还需要你提供什么」。
import { spawnSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NODE = process.execPath;
let failed = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => { console.error(`  ✗ ${m}`); failed += 1; };
const warn = (m) => console.log(`  ! ${m}`);

function checkNode() {
  console.log('\n[1/6] 运行时版本');
  const v = process.versions.node.split('.').map(Number);
  if (v[0] >= 22 && (v[0] > 22 || v[1] >= 5)) ok(`Node ${process.versions.node}（≥22.5，支持内置 node:sqlite）`);
  else bad(`Node ${process.versions.node} 过低：需要 ≥22.5（后端用内置 node:sqlite）`);
}

function checkFiles() {
  console.log('\n[2/6] 部署必需文件');
  for (const f of [
    'package.json', 'server/src/app.js', 'server/src/store.js', 'server/schema.sql',
    'deploy/README.md', 'deploy/tiku.service', 'deploy/Caddyfile.example', 'deploy/tiku.env.example',
  ]) {
    if (existsSync(join(ROOT, f))) ok(f); else bad(`缺文件：${f}`);
  }
}

function build() {
  console.log('\n[3/6] 构建 dist/');
  const r = spawnSync(NODE, ['tools/build-dist.mjs'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) { bad(`构建失败：\n${(r.stderr || r.stdout || '').slice(-600)}`); return; }
  ok('构建成功');
}

function checkDist() {
  console.log('\n[4/6] dist/ 产物');
  for (const f of ['dist/index.html', 'dist/sw.js', 'dist/manifest.webmanifest', 'dist/version.json']) {
    if (existsSync(join(ROOT, f))) ok(f); else bad(`缺产物：${f}`);
  }
  try {
    const ver = JSON.parse(readFileSync(join(ROOT, 'dist/version.json'), 'utf8'));
    const sw = readFileSync(join(ROOT, 'dist/sw.js'), 'utf8');
    if (ver.id && sw.includes(ver.id)) ok(`版本一致：${ver.id}（version.json 与 sw.js 同步）`);
    else bad(`版本不一致：version.json=${ver.id}，但 sw.js 里没找到该版本（会导致更新不生效）`);
  } catch (e) { bad(`读取版本失败：${e.message}`); }
  // PWA 根路径铁律：不能在 /tiku/ 子目录
  const html = readFileSync(join(ROOT, 'dist/index.html'), 'utf8');
  if (/src="\/src\//.test(html) || /href="\/src\//.test(html)) ok('index.html 用 /src/ 根路径（必须部署在域名根目录）');
  else warn('index.html 未见 /src/ 根路径引用，请人工确认部署在根目录');
}

function checkServerSyntax() {
  console.log('\n[5/6] 后端语法');
  for (const f of ['server/src/app.js', 'server/src/store.js', 'server/src/cors.js', 'server/src/code.js']) {
    const r = spawnSync(NODE, ['--check', f], { cwd: ROOT, encoding: 'utf8' });
    if (r.status === 0) ok(`${f} 语法 OK`); else bad(`${f} 语法错误：${(r.stderr || '').slice(-300)}`);
  }
}

async function bootServer() {
  console.log('\n[6/6] 真实启动后端并探活');
  const port = 8799;
  const dir = mkdtempSync(join(tmpdir(), 'tiku-preflight-'));
  const env = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: dir,
    STATE_FILE: join(dir, 'state.json'),
    // 不设 NODE_ENV=production：走开发默认 CORS（localhost），只为验证进程能起、/health 通
    NODE_ENV: 'development',
  };
  const child = spawn(NODE, ['server/src/app.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const cleanup = () => { try { child.kill(); } catch { /* ignore */ } try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };
  try {
    let health = null;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`);
        if (res.ok) { health = await res.json(); break; }
      } catch { /* 还没起来 */ }
      if (child.exitCode != null) break;
    }
    if (health?.service === 'tiku-sync') ok(`后端启动成功，/health → ${JSON.stringify(health)}`);
    else bad(`后端 /health 未通（exit=${child.exitCode}）\n${log.slice(-600)}`);
  } finally { cleanup(); }
}

(async () => {
  console.log('═══ 提库 PWA 上线预检 ═══');
  checkNode();
  checkFiles();
  build();
  checkDist();
  checkServerSyntax();
  await bootServer();

  console.log('\n═══ 运维还需要你提供 / 做的（代码之外）═══');
  console.log(`
  1. 一台 Linux 服务器（Ubuntu 22.04/24.04，2核2G 起，Node 22 已装）
  2. 一个域名，DNS 的 A 记录解析到服务器公网 IP
  3. 大陆机房需要 ICP 备案（7~20 个工作日，未备案会被拦）
  4. 把 dist/ + server/ + package.json 传到 /opt/tiku-pwa
  5. cp deploy/tiku.env.example /etc/tiku.env 并按你的域名/密钥填好
  6. cp deploy/tiku.service /etc/systemd/system/ && systemctl enable --now tiku
  7. cp deploy/Caddyfile.example /etc/caddy/Caddyfile（改域名）→ systemctl reload caddy（自动 HTTPS）
  8. （可选）AI 拆题/公式 OCR：在 /etc/tiku.env 填 AI_API_KEY / OCR_* ；不填则这两项降级为 503
  9. 验收：curl -I https://你的域名/ ；curl -s https://你的域名/api/me 应回 401 login_required
  `);
  console.log(failed ? `\n❌ 预检未通过：${failed} 项需要修\n` : '\n✅ 代码侧预检全绿，可以上服务器部署\n');
  process.exit(failed ? 1 : 0);
})();
