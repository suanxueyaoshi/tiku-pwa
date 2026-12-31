// 杂项域路由：健康检查（health）、Schema 调试端点（schema.sql）、Paddle 签名图固化。
import { json, auth, aiAuth, SCHEMA_PATH } from './shared.js';
import { readFileSync } from 'node:fs';
import { now } from '../store.js';

/** 图片固化只代理 Paddle 自家的 BOS 域名，杜绝拿服务端当任意 URL 的跳板（SSRF）。 */
const IMAGE_HOST_ALLOW = /(^|\.)(bcebos\.com|baidu\.com|paddlepaddle\.com|paddleocr\.com)$/i;
export function safeImageUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (!IMAGE_HOST_ALLOW.test(u.hostname)) return '';
    return u.toString();
  } catch { return ''; }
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

  if (pathname === '/health') return json(res, 200, { ok: true, service: 'tiku-sync', store: process.env.STORE || 'sqlite', time: now(), instanceId: process.env.TIKU_EXPERIENCE_INSTANCE_ID || null });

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
      const resp = await fetch(target, { signal: ctrl.signal });
      if (!resp?.ok) return json(res, 502, { ok: false, error: 'upstream', status: resp?.status });
      const buf = Buffer.from(await resp.arrayBuffer());
      if (!buf.length || buf.length > 12 * 1024 * 1024) {
        return json(res, 413, { ok: false, error: 'image_too_large' });
      }
      const mime = imageMime(buf);
      if (!mime) return json(res, 415, { ok: false, error: 'not_image' });
      return json(res, 200, { ok: true, dataUrl: `data:${mime};base64,${buf.toString('base64')}` });
    } catch (e) {
      return json(res, 502, { ok: false, error: 'fetch_failed', detail: String(e?.message || e) });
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
