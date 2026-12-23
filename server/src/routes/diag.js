// 本地运行环境诊断（只读）：在服务进程内取实际生效配置，只回安全字段。
// 仅本机回环 + Host 为 localhost/127.0.0.1/[::1] + 无转发头 + 非 production 才响应；
// 不返回 API Key / AI_SETUP_KEK / 令牌 / 密码 / 数据库内容。
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { json, ROOT, DATA_DIR, AI_SETUP_FILE } from './shared.js';
import { runtimeStorage } from '../store.js';

export const DIAG_PATH = '/__diag/runtime';

// 反向代理 / 隧道 / 负载均衡 / CDN 可能带来的代理标记：出现任一就当作「不是直接本机访问」。
// 所有 x-forwarded-*（含 port/server 及任意变体）按前缀全拒，另加常见单头。
const OTHER_PROXY_HEADERS = new Set(['forwarded', 'via', 'x-real-ip', 'x-client-ip', 'x-cluster-client-ip', 'true-client-ip', 'cf-connecting-ip']);
function hasProxyHeaders(req) {
  return Object.keys(req.headers).some((h) => h.startsWith('x-forwarded-') || OTHER_PROXY_HEADERS.has(h));
}

// Host 只取主机部分且严格校验：
// IPv6 只接受 [::1] 或 [::1]:合法数字端口(1-65535，无前导 0)；右括号后多任何字符一律拒绝。
// 非 IPv6 只接受 127.0.0.1 或 localhost（可带同样严格的端口）。
function hostOf(req) {
  const h = String(req.headers.host || '').trim().toLowerCase();
  if (!h) return '';
  const m = /^(\[::1\]|127\.0\.0\.1|localhost)(?::([1-9]\d{0,4}))?$/.exec(h);
  if (!m) return '';
  if (m[2] !== undefined && Number(m[2]) > 65535) return '';
  return m[1];
}

export function isLocalDiagAllowed(req) {
  const remote = String(req.socket?.remoteAddress || '').toLowerCase();
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (!loopback) return false;
  const host = hostOf(req);
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return false;
  if (hasProxyHeaders(req)) return false;
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production') return false;
  return true;
}

// 移除服务端全局设置的全部 access-control-* 响应头（成功与 405 响应都不带）。
function stripAccessControlHeaders(res) {
  for (const name of res.getHeaderNames()) {
    if (String(name).toLowerCase().startsWith('access-control-')) res.removeHeader(name);
  }
}

export function buildSyncDiag({ port, aiConfigExists } = {}) {
  const st = runtimeStorage();
  return {
    ok: true,
    pid: process.pid,
    role: 'sync-backend',
    projectRoot: ROOT,
    dataDir: resolve(DATA_DIR),
    storageType: st.storageType,
    dbFile: st.dbFile,
    stateFile: st.stateFile,
    aiConfigExists: typeof aiConfigExists === 'boolean' ? aiConfigExists : existsSync(AI_SETUP_FILE),
    port: Number(port) || 0,
  };
}

export function handleDiag(req, res, url, { port } = {}) {
  if (url.pathname !== DIAG_PATH) return false;
  // 生产环境 / 非直接本机访问：当作没有这个端点，不暴露存在性
  if (!isLocalDiagAllowed(req)) return false;
  // 诊断不缓存、不带任何 CORS 响应头（避免 CORS_ORIGIN=* 时被任意网页读走）；非 GET（含 OPTIONS）统一 405。
  stripAccessControlHeaders(res);
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'method_not_allowed' });
  return json(res, 200, buildSyncDiag({ port }));
}
