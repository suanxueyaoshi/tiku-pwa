// 零依赖静态服务器。用途：本地预览（浏览器 ES 模块不能走 file://，必须起个服务）
// 用法：npm run dev        → http://127.0.0.1:5177
//      PORT=6000 npm run dev
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.env.APP_ROOT || fileURLToPath(new URL('..', import.meta.url)));
const PORT = Number(process.env.PORT || 5177);
const HOST = process.env.HOST || '127.0.0.1';
// 本地预览把 /api/* 同源转发到后端，避免 5177 → 8787 的跨域预检失败。
// 线上部署时前后端本来就同域，行为一致。
const BACKEND = process.env.AI_BACKEND || 'http://127.0.0.1:8787';

// 本地运行环境诊断（只读）：网页服务不读写数据库，只报自身进程/目录/端口。
// 与同步后端同一套门槛：本机回环 + 本地 Host + 无转发头 + 非 production，不回任何密钥。
const DIAG_PATH = '/__diag/runtime';
const OTHER_PROXY_HEADERS = new Set(['forwarded', 'via', 'x-real-ip', 'x-client-ip', 'x-cluster-client-ip', 'true-client-ip', 'cf-connecting-ip']);
function hasProxyHeaders(req) {
  return Object.keys(req.headers).some((h) => h.startsWith('x-forwarded-') || OTHER_PROXY_HEADERS.has(h));
}
function hostOf(req) {
  const h = String(req.headers.host || '').trim().toLowerCase();
  if (!h) return '';
  // IPv6 只接受 [::1] 或 [::1]:合法端口(1-65535，无前导 0)；] 后多任何字符一律拒绝。
  const m = /^(\[::1\]|127\.0\.0\.1|localhost)(?::([1-9]\d{0,4}))?$/.exec(h);
  if (!m) return '';
  if (m[2] !== undefined && Number(m[2]) > 65535) return '';
  return m[1];
}
function isLocalDiag(req) {
  const remote = String(req.socket?.remoteAddress || '').toLowerCase();
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (!loopback) return false;
  const host = hostOf(req);
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return false;
  if (hasProxyHeaders(req)) return false;
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production') return false;
  return true;
}
function webDiagPayload() {
  const addr = server.address();
  return {
    ok: true,
    pid: process.pid,
    role: 'web',
    projectRoot: ROOT,
    dataDir: null,
    storageType: null,
    dbFile: null,
    stateFile: null,
    aiConfigExists: null,
    port: typeof addr === 'object' && addr ? addr.port : PORT,
  };
}

async function proxyApi(req, res, pathAndQuery) {
  // 先按 URL 规范归一化再决定转发目标：`/api/../__diag/runtime` 这类路径穿越
  // 归一化后已不在 /api/ 下，必须直接 404，不能借代理打到后端本机诊断端点。
  let target = null;
  try {
    const base = new URL(BACKEND);
    target = new URL(pathAndQuery, base);
    if (target.origin !== base.origin || !target.pathname.startsWith('/api/')) target = null;
  } catch { target = null; }
  if (!target) {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'not_found' }));
    return;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const headers = { ...req.headers };
  delete headers.host;
  delete headers['content-length'];
  try {
    const r = await fetch(target, {
      method: req.method,
      headers,
      body: (req.method === 'GET' || req.method === 'HEAD') ? undefined : body,
    });
    const buf = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json; charset=utf-8' });
    res.end(buf);
  } catch {
    res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'backend_unreachable' }));
  }
}

// 空闲自动退出：没人用就自己关掉，别在这儿跑一整天（以前会跑 22 小时）
// 2026-10-24 改：90 分钟太短，老师白天用电脑时常被"踢下线"；改成 8 小时。
//   · 想改：设环境变量 IDLE_MIN=<分钟>；设 0 = 永不自动退出
const IDLE_MIN = Number(process.env.IDLE_MIN ?? 480);
const IDLE_MS = IDLE_MIN === 0 ? Infinity : IDLE_MIN * 60 * 1000;
let lastHit = Date.now();
let hits = 0;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const PUBLIC_FILES = new Set(['/index.html', '/manifest.webmanifest', '/sw.js', '/version.json', '/server/browser-test.html', '/server/cloud-ui-test.html', '/server/cloud-flow-test.html', '/server/test-math.docx', '/server/formula-import-test.html', '/server/formula-one-test.html', '/icons/test-formula.png', '/favicon.ico', '/apple-touch-icon.png']);
function isPublic(relPath) {
  const p = '/' + relPath.replaceAll('\\', '/');
  return PUBLIC_FILES.has(p) || p.startsWith('/src/') || p.startsWith('/icons/');
}

function safeJoin(root, urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  const p = resolve(root, '.' + (clean.startsWith('/') ? clean : '/' + clean));
  const rel = relative(root, p);
  // 防目录穿越：结果必须仍在 root 内
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  return p;
}

const server = createServer(async (req, res) => {
  try {
    const rawPath = (req.url || '/').split(/[?#]/)[0] || '/';
    if (rawPath === DIAG_PATH) {
      if (!isLocalDiag(req)) {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'not_found' }));
        return;
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'method_not_allowed' }));
        return;
      }
      const body = JSON.stringify(webDiagPayload());
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(body);
      return;
    }
    if (rawPath.startsWith('/api/')) {
      lastHit = Date.now();
      hits++;
      await proxyApi(req, res, req.url || rawPath);
      return;
    }
    let target = safeJoin(ROOT, rawPath === '/' ? '/index.html' : rawPath);
    if (!target) { res.writeHead(403).end('forbidden'); return; }
    const rel = relative(ROOT, target).replaceAll('\\', '/');
    if (!isPublic(rel)) { res.writeHead(403).end('forbidden'); return; }

    let info = await stat(target).catch(() => null);
    if (info && info.isDirectory()) {
      target = join(target, 'index.html');
      info = await stat(target).catch(() => null);
    }
    // SPA 兜底：找不到的路径回 index.html（后续接路由）
    if (!info) {
      target = join(ROOT, 'index.html');
      info = await stat(target).catch(() => null);
      if (!info) { res.writeHead(404).end('not found'); return; }
    }

    lastHit = Date.now();
    hits++;

    const body = await readFile(target);
    res.writeHead(200, {
      'Content-Type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; child-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    res.end(body);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('server error: ' + err.message);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`\n  端口 ${PORT} 已经被占用。`);
    console.log(`  多半是已经有一个预览在跑了 —— 直接在浏览器打开：`);
    console.log(`  http://${HOST}:${PORT}/\n`);
    console.log(`  如果你确实要重启：先关掉那个黑窗口，再双击「启动预览.cmd」。\n`);
  } else {
    console.log(`\n  启动失败：${err.message}\n`);
  }
  process.exitCode = 1;
});

// 每分钟看一眼：太久没人访问就自己退出
setInterval(() => {
  const idle = Date.now() - lastHit;
  if (idle >= IDLE_MS) {
    console.log('\n  已经 ' + Math.round(idle / 60000) + ' 分钟没人访问，自动退出（省得一直占着资源）。');
    console.log('  下次用：双击「启动预览.cmd」\n');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  }
}, 60 * 1000).unref();

server.listen(PORT, HOST, () => {
  console.log(`\n  提库 · 老师的智能题库 · 本地预览\n  http://${HOST}:${PORT}/\n`);
  console.log(`  停止：Ctrl + C（或直接关掉这个窗口）`);
  console.log(IDLE_MIN === 0 ? '  空闲也不会自动退出（IDLE_MIN=0）\n' : `  空闲 ${IDLE_MIN} 分钟没人用会自己退出\n`);
});
