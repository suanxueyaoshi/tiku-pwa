// 杂项域路由：健康检查（health）、Schema 调试端点（schema.sql）、Paddle 签名图固化。
import { json, auth, aiAuth, SCHEMA_PATH } from './shared.js';
import { readFileSync } from 'node:fs';
import { now } from '../store.js';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** 图片固化只代理 Paddle 自家的 BOS 域名，杜绝拿服务端当任意 URL 的跳板（SSRF）。 */
const IMAGE_HOST_ALLOW = /(^|\.)(bcebos\.com|baidu\.com|paddlepaddle\.com|paddleocr\.com)$/i;
export function safeImageUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.username || u.password || !IMAGE_HOST_ALLOW.test(u.hostname)) return '';
    return u.toString();
  } catch { return ''; }
}

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

function isPublicAddress(address) {
  const ipVersion = isIP(address);
  if (ipVersion === 4) {
    const p = address.split('.').map(Number);
    const [a, b, c] = p;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2))) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (ipVersion === 6) {
    const v = address.toLowerCase();
    if (v.startsWith('::ffff:')) return isPublicAddress(v.slice(7));
    // 仅允许全球单播 2000::/3，排除文档保留段。
    return /^[23][0-9a-f]{3}:/i.test(v) && !/^2001:db8:/i.test(v);
  }
  return false;
}

async function assertPublicHost(hostname, lookupImpl = dnsLookup) {
  const records = await lookupImpl(hostname, { all: true, verbatim: true });
  if (!records.length || records.some((r) => !isPublicAddress(r.address))) {
    throw new Error('图片地址解析到非公网 IP，已拒绝访问');
  }
}

/** 手动逐跳跟随重定向：每一跳重新检查域名和公网地址，并在读取时限制实际字节数。 */
export async function fetchAllowedImage(raw, {
  fetchImpl = fetch, lookupImpl = dnsLookup, maxBytes = MAX_IMAGE_BYTES, maxRedirects = 3,
} = {}) {
  let target = safeImageUrl(raw);
  if (!target) throw Object.assign(new Error('invalid_image_url'), { status: 400 });
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = new URL(target);
    await assertPublicHost(parsed.hostname, lookupImpl);
    const resp = await fetchImpl(target, { redirect: 'manual' });
    if (REDIRECT_CODES.has(resp.status)) {
      const location = resp.headers.get('location');
      if (!location || hop === maxRedirects) throw new Error('图片重定向次数过多或缺少目标地址');
      await resp.body?.cancel().catch(() => {});\n      target = safeImageUrl(new URL(location, target).toString());
      if (!target) throw new Error('图片重定向目标不在允许的图片域名范围内');
      continue;
    }
    if (!resp.ok) throw Object.assign(new Error('upstream'), { status: 502, upstream: resp.status });
    const declared = Number(resp.headers.get('content-length') || 0);
    if (declared > maxBytes) {
      await resp.body?.cancel().catch(() => {});
      throw Object.assign(new Error('image_too_large'), { status: 413 });
    }
    if (!resp.body?.getReader) throw new Error('图片响应没有可读取的数据流');
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw Object.assign(new Error('image_too_large'), { status: 413 });
        }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
    return Buffer.concat(chunks, total);
  }
  throw new Error('图片重定向次数过多');
}

/** 按文件头认图，不信上游 content-type（BOS 常把 jpg 回成 octet-stream）。 */
export function imageMime(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii') === 'GIF87a') return 'image/gif';
  if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii') === 'GIF89a') return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return '';
}

export async function handleMisc(req, res, url) {
  const { pathname } = url;

  if (pathname === '/health') return json(res, 200, { ok: true, service: 'tiku-sync', store: process.env.STORE || 'sqlite', time: now() });

  // 把 PaddleOCR-VL 结果 JSON 里的签名图片链接固化成 data URL。
  // 为什么放服务端：BOS 签名链接没有 CORS 头，浏览器 JS fetch() 必被拦；<img> 能显示但
  // JS 读不到像素。服务端同源转发没有跨域问题，链接过期后草稿里的图也不会跟着裂。
  if (req.method === 'GET' && pathname === '/api/ai/fetch-image') {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const target = safeImageUrl(String(url.searchParams.get('url') || ''));
    if (!target) return json(res, 400, { ok: false, error: 'invalid_image_url' });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const buf = await fetchAllowedImage(target, {
        fetchImpl: (input, options) => fetch(input, { ...options, signal: ctrl.signal }),
      });
      const mime = imageMime(buf);
      if (!mime) return json(res, 415, { ok: false, error: 'not_image' });
      return json(res, 200, { ok: true, dataUrl: `data:${mime};base64,${buf.toString('base64')}` });
    } catch (e) {
      const status = e.status || 502;
      return json(res, status, { ok: false, error: e.message === 'image_too_large' ? 'image_too_large' : 'fetch_failed' });
    } finally { clearTimeout(timer); }
  }

  if (pathname === '/schema.sql') {
    if (process.env.NODE_ENV === 'production') return json(res, 404, { ok: false, error: 'not_found' });
    const u = auth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const sql = readFileSync(SCHEMA_PATH, 'utf8');
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(sql);
  }

  return false;
}
