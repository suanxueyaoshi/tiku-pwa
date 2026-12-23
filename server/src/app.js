// 提库云同步服务入口：只负责「创建 HTTP server + CORS/OPTIONS/异常兜底」与按业务域分发。
// 所有具体路由实现见 ./routes/{auth-classes,sync,ai,misc}.js，共享工具与状态见 ./routes/shared.js。
import { createServer } from 'node:http';
import { writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { assertCorsConfig, resolveCorsOrigin } from './cors.js';
import { snapshot } from './store.js';
import { json, DATA_DIR } from './routes/shared.js';
import { handleAuthClasses } from './routes/auth-classes.js';
import { handleSync } from './routes/sync.js';
import { handleAi } from './routes/ai.js';
import { handleMisc } from './routes/misc.js';
import { handleAdmin } from './routes/admin.js';
import { handleDiag } from './routes/diag.js';

const port = Number(process.env.PORT || 8787);
const CORS_CONFIGURED = process.env.CORS_ORIGIN || '';
// 生产漏配 CORS_ORIGIN 时直接拒绝启动，避免「忘了配」悄悄变成通配放行。
assertCorsConfig({ configured: CORS_CONFIGURED, isProd: process.env.NODE_ENV === 'production' });

// 各业务域处理器的分发表：命中即止（返回 true 表示已处理）。
// 顺序与拆分前一致，但各分支 URL/方法互不重叠，顺序不影响结果。
const HANDLERS = [handleAuthClasses, handleAdmin, handleSync, handleAi, handleMisc];

const server = createServer(async (req, res) => {
  const corsOrigin = resolveCorsOrigin({ configured: CORS_CONFIGURED, requestOrigin: String(req.headers.origin || '') });
  res.setHeader('access-control-allow-origin', corsOrigin);
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-headers', 'authorization,content-type');
  res.setHeader('access-control-allow-methods', 'GET,POST,PUT,OPTIONS');
  const url = new URL(req.url || '/', 'http://localhost');
  try {
    // 本地运行环境诊断先于全局 OPTIONS：诊断端点非 GET（含 OPTIONS）统一回 405；
    // 非本机 / production 访问 handleDiag 返回 false，继续走原有 OPTIONS 与路由流程。
    if (handleDiag(req, res, url, { port: server.address()?.port ?? port })) return;
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    for (const h of HANDLERS) {
      if (await h(req, res, url)) return;
    }
    return json(res, 404, { ok: false, error: 'not_found' });
  } catch (e) {
    return json(res, 400, { ok: false, error: String(e.message || e) });
  }
});

function autoSnapshot() {
  try {
    const dir = join(DATA_DIR, 'auto-backups');
    mkdirSync(dir, { recursive: true });
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const snap = { ...snapshot(), sessions: [], presence: [] };
    writeFileSync(join(dir, `state-${stamp}.json`), JSON.stringify(snap, null, 2), 'utf8');
    const files = readdirSync(dir).filter((x) => x.startsWith('state-')).sort();
    for (const old of files.slice(0, Math.max(0, files.length - 14))) unlinkSync(join(dir, old));
  } catch (e) { console.error('auto backup failed:', e.message); }
}
setInterval(autoSnapshot, 24 * 60 * 60 * 1000).unref?.();

// 与 server/DEPLOY.md 的承诺一致：默认只听本机，公网访问走 Caddy 反代。
// 需要临时远程调试时显式设置 HOST=0.0.0.0，日志会打印实际绑定地址。
const listenHost = process.env.HOST || '127.0.0.1';
server.listen(port, listenHost, () => console.log(`tiku-sync listening on http://${listenHost}:${port}`));
