// 提库云同步服务：被 app.js 与各 routes/* 共用的工具函数与跨路由共享状态。
// 这里只放「无 HTTP server 生命周期概念」的纯函数与单例状态，方便按业务域拆分路由。
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, renameSync, chmodSync } from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import { sessionUser } from '../store.js';
import { VENDOR_LABEL, DEFAULT_OCR_MODEL, DEFAULT_CHAT_MODEL, resolveModel, resolveCustom, pickModelId, keySlotFor, AI_PURPOSES } from '../ai-models.js';

// routes/ 比 app.js 深一层：routes -> src -> server -> 项目根。
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const DATA_DIR = process.env.DATA_DIR || join(ROOT, 'server', 'data');
// schema.sql 相对 server/src/ 的上级再上级（即 server/），与拆分前 new URL('../schema.sql', import.meta.url) 等价。
export const SCHEMA_PATH = new URL('../../schema.sql', import.meta.url);

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(data) });
  res.end(data);
  return true; // 让各路由的 `return json(...)` 能被 app.js 的「命中即止」分发表识别为已处理
}
function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let done = false;
    req.on('data', (c) => {
      if (done) return;
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      size += buf.length;
      if (size > maxBytes) { done = true; reject(new Error('body_too_large')); req.destroy(); return; }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (done) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}
function tokenOf(req) { return String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''); }
function auth(req) { return sessionUser(tokenOf(req)); }

// 本地试用免登录：只填一把 Key 就能用，不再要求先去云同步页注册。
// 触发条件二选一：显式 AI_LOCAL_OPEN=1，或请求确实来自本机（host=localhost/127.0.0.1）。
// 且必须非 production。线上域名不会命中 isLocal，照旧要求登录。
const AI_LOCAL_OPEN = process.env.AI_LOCAL_OPEN === '1' && process.env.NODE_ENV !== 'production';
function isLoopbackAddress(value) {
  const address = String(value || '').toLowerCase().replace(/^::ffff:/, '');
  if (address === '::1') return true;
  return isIP(address) === 4 && Number(address.split('.')[0]) === 127;
}
function aiAuth(req) {
  const header = String(req.headers.host || '').toLowerCase();
  const host = header.startsWith('[')
    ? header.slice(1, header.indexOf(']'))
    : header.split(':')[0];
  // Host 由请求方控制，不能单凭 Host: localhost 就给远程访问者免登录。
  // 自动本机试用必须同时满足本机 Host 和 TCP 对端确实来自回环地址。
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(host)
    && isLoopbackAddress(req.socket?.remoteAddress);
  if ((AI_LOCAL_OPEN || (isLocal && process.env.NODE_ENV !== 'production'))) return { id: 'local-trial' };
  return auth(req);
}

// 上游 AI 接口的错误必须保留语义：401/403 是「服务器上那把 Key 失效」，
// 不能笼统报成 502「服务商故障」——否则用户会一直以为对方挂了，反复白等。
function aiUpstreamError(r, data, tag) {
  const detail = String(data?.error?.message ?? data?.error ?? '');
  if (r.status === 401 || r.status === 403) return { ok: false, error: tag + '_key_invalid', detail, upstream: r.status };
  if (r.status === 402 || r.status === 429) return { ok: false, error: tag + '_quota', detail, upstream: r.status };
  return { ok: false, error: detail || (tag + '_http_' + r.status), upstream: r.status };
}

/* ---------------- 用户自带 Key（BYOK）：只填一把就能用 ----------------
 * Key 只放服务端 DATA_DIR/ai-setup.json，绝不回传浏览器、不进 localStorage、
 * 不进仓库。前端每次 AI 请求都走本服务同源端点，因此没有 CORS 问题。
 * 模型/Base URL/协议全部由服务端目录决定，前端只传目录里的 id（白名单）。
 */
const AI_SETUP_FILE = join(DATA_DIR, 'ai-setup.json');
const AI_SETUP_KEK_FILE = join(DATA_DIR, '.ai-kek');
const ENC_PREFIX = 'enc:v1:';
// 百度千帆（PaddleOCR-VL）单独一格：它的 Key 是 BCE IAM 格式，
// 不能被「非智谱都塞第二把」的旧规则挤掉——老师常同时用 DeepSeek 做推理。
const KEY_FIELDS = ['apiKey', 'secondaryApiKey', 'paddleApiKey'];

/** 生产必须显式给 KEK；本地/测试用 data 目录里的 .ai-kek 兜底，方便一键跑。 */
function readKek() {
  const raw = String(process.env.AI_SETUP_KEK || '').trim();
  if (raw) {
    const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (buf.length !== 32) throw new Error('AI_SETUP_KEK 必须是 32 字节（base64 或 64 位 hex）');
    return buf;
  }
  if (process.env.NODE_ENV === 'production') throw new Error('生产环境必须设置 AI_SETUP_KEK（32 字节 base64/hex）');
  try {
    const buf = Buffer.from(readFileSync(AI_SETUP_KEK_FILE, 'utf8').trim(), 'base64');
    if (buf.length === 32) return buf;
  } catch { /* 首次启动生成 */ }
  const buf = randomBytes(32);
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(AI_SETUP_KEK_FILE, buf.toString('base64'), { mode: 0o600 });
  try { chmodSync(AI_SETUP_KEK_FILE, 0o600); } catch { /* Windows 上尽力而为 */ }
  return buf;
}
const AI_SETUP_KEK = readKek();

function keyAad(userId, field) { return Buffer.from(`${userId}:${field}:v1`, 'utf8'); }
function encryptKey(plain, userId, field) {
  if (!plain) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', AI_SETUP_KEK, iv);
  cipher.setAAD(keyAad(userId, field));
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `${ENC_PREFIX}${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`;
}
function decryptKey(value, userId, field) {
  if (typeof value !== 'string' || !value.startsWith(ENC_PREFIX)) return value;
  const parts = value.slice(ENC_PREFIX.length).split('.');
  if (parts.length !== 3) throw new Error('Key 密文格式不对');
  const [iv, tag, ct] = parts.map((x) => Buffer.from(x, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', AI_SETUP_KEK, iv);
  decipher.setAAD(keyAad(userId, field));
  decipher.setAuthTag(tag);
  try { return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8'); }
  catch { throw new Error('AI_SETUP_KEK 不正确或 ai-setup.json 已损坏'); }
}
function encryptRecord(userId, record) {
  const out = { ...record };
  for (const field of KEY_FIELDS) if (out[field]) out[field] = encryptKey(out[field], userId, field);
  return out;
}
function decryptRecord(userId, record) {
  const out = { ...record };
  for (const field of KEY_FIELDS) if (out[field]) out[field] = decryptKey(out[field], userId, field);
  return out;
}

let aiSetups = {};
let needsMigration = false;
try {
  const raw = JSON.parse(readFileSync(AI_SETUP_FILE, 'utf8'));
  for (const [userId, record] of Object.entries(raw || {})) {
    const hasPlain = KEY_FIELDS.some((field) => record?.[field] && !String(record[field]).startsWith(ENC_PREFIX));
    if (hasPlain) needsMigration = true;
    aiSetups[userId] = decryptRecord(userId, record || {});
  }
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
  aiSetups = {};
}

const KEY_HISTORY_FILE = join(DATA_DIR, '.key-history.jsonl');

/** 换 Key 前留一份旧密文快照（不解密、不回传），防止误覆盖后找不回来。
 *  存的是原密文 + 原 AAD 所需的 userId/field，随时可用同一把 KEK 解回。
 *  只记录「值真的变了」的字段，空值→有值不算覆盖，不记。 */
function archiveReplacedKeys(nextPayload) {
  let prev = {};
  try { prev = JSON.parse(readFileSync(AI_SETUP_FILE, 'utf8')) || {}; } catch { return; }
  const lines = [];
  for (const [userId, record] of Object.entries(nextPayload)) {
    const old = prev[userId] || {};
    for (const field of KEY_FIELDS) {
      const before = old[field], after = record?.[field];
      if (before && after && before !== after) {
        lines.push(JSON.stringify({ at: new Date().toISOString(), userId, field, cipher: before }));
      }
    }
  }
  if (!lines.length) return;
  try { appendFileSync(KEY_HISTORY_FILE, lines.join('\n') + '\n', { mode: 0o600 }); }
  catch (e) { console.warn('[ai] Key 历史快照写入失败（不影响主流程）:', e.message); }
}

function persistAiSetups() {
  mkdirSync(DATA_DIR, { recursive: true });
  const payload = {};
  for (const [userId, record] of Object.entries(aiSetups)) payload[userId] = encryptRecord(userId, record);
  archiveReplacedKeys(payload);
  const tmp = AI_SETUP_FILE + '.tmp';
  writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* Windows 上尽力而为 */ }
  renameSync(tmp, AI_SETUP_FILE);
}

// 旧明文只在新文件写成功后才被替换；失败会直接报错，不会静默退回明文。
// 安全启动器额外设运行时防线：即使预检后文件被替换，也不允许导入阶段隐式迁移。
if (needsMigration) {
  if (process.env.TIKU_SAFE_LAUNCHER === '1') {
    throw new Error('检测到旧版明文 AI 配置；安全启动器不会自动迁移或改写密钥文件，请先完成独立备份与显式迁移。');
  }
  persistAiSetups();
}

function setupOf(userId) { return aiSetups[userId] || {}; }
function lockAiKey(userId) {
  if (!aiSetups[userId]) return false;
  aiSetups[userId] = { ...aiSetups[userId], locked: true };
  persistAiSetups();
  return true;
}
function safeKey(v) {
  const s = String(v ?? '').trim();
  return (s.length >= 8 && s.length <= 200 && !/[\s"'`]/.test(s)) ? s : '';
}
/**
 * 解析模型。
 * modelId 是「本次请求指定」的白名单 id（AI 补答案的「本次模型」）：
 *  - 不传（绝大多数老调用）→ 先看用途默认（task），再回落设置页全局选择；
 *  - 传了且不在目录里 → 返回 null，上层按 unknown_model 400 拒绝。
 * task 是「用途」（answer/assistant/advice/polish），只决定默认值，永远低于本次显式选模。
 * 只接受 id，不接受 URL / 原始模型名；custom 只能来自已保存的 setup。
 */
function pickedModel(setup, kind, modelId = '', task = '') {
  const pick = pickModelId(setup, kind, modelId, task);
  if (!pick) return null;
  if (pick.id === 'custom') return resolveCustom(pick.custom.vendor, pick.custom.name, kind);
  const m = resolveModel(pick.id, kind);
  if (!m) return null;
  return pick.purposeApplied ? { ...m, purposeApplied: pick.purposeApplied } : m;
}

/** 解析某次 AI 请求真正该用的 Key / 地址 / 模型 / 协议 */
function resolveAi(u, kind, modelId = '', task = '') {
  const s = setupOf(u.id);
  if (s.locked) return { error: 'ai_key_locked' };
  const m = pickedModel(s, kind, modelId, task);
  if (!m) return { error: 'unknown_model' };
  // 默认 BYOK：只用老师自己贴的 Key，费用走老师自己的账号。
  // 平台不代付——即使服务器环境里配了 AI_API_KEY 也不拿来付钱，平台只按 ai-usage.jsonl 记账。
  // 跨厂商自由组合：第二把 Key 优先；否则用主 Key。
  // 专用槽位优先：百度千帆 Key 只从 paddleApiKey 取，绝不拿 DeepSeek 那把去撞百度的门。
  const userKey = keySlotFor(m.vendor, s);
  if (userKey) return { ...m, key: userKey, source: 'byok' };
  // 一把 Key 都没填：跨厂商场景给具体厂商提示，默认厂商给统一未配置错误码。
  // 保持 ai_not_configured / ocr_not_configured 不变，别破坏前端既有降级逻辑和测试契约。
  if (m.vendor !== 'zhipu') return { ...m, error: 'need_vendor_key', vendorLabel: VENDOR_LABEL[m.vendor] };
  return { ...m, error: kind === 'ocr' ? 'ocr_not_configured' : 'ai_not_configured' };
}

/** 用途级配置：只回传已知用途，空串 = 跟全局默认（前端下拉据此回填） */
function purposeModelMap(s) {
  const src = s.purposeModels && typeof s.purposeModels === 'object' ? s.purposeModels : {};
  const out = {};
  for (const p of AI_PURPOSES) out[p.id] = String(src[p.id] || '');
  return out;
}

/** 脱敏后的当前配置（GET 用，永不回传 Key 明文） */
function setupStatus(u) {
  const s = setupOf(u.id);
  const ocr = pickedModel(s, 'ocr');
  const chat = pickedModel(s, 'chat');
  return {
    ok: true,
    hasKey: Boolean(s.apiKey), hasSecondary: Boolean(s.secondaryApiKey),
    hasPaddleKey: Boolean(s.paddleApiKey), paddleAppId: String(s.paddleAppId || ''),
    locked: Boolean(s.locked),
    ocrModelId: s.ocrModelId || DEFAULT_OCR_MODEL,
    chatModelId: s.chatModelId || DEFAULT_CHAT_MODEL,
    purposeModels: purposeModelMap(s),
    ocrLabel: ocr ? `${VENDOR_LABEL[ocr.vendor]} · ${ocr.label}` : '未知',
    chatLabel: chat ? `${VENDOR_LABEL[chat.vendor]} · ${chat.label}` : '未知',
    source: s.apiKey ? 'byok' : 'platform',
  };
}

const JOIN_HITS = new Map();
const AI_HITS = new Map();
const LOGIN_HITS = new Map();
function limited(map, key, limit = 10) {
  const t = Date.now(); const hits = (map.get(key) || []).filter((x) => t - x < 60000);
  hits.push(t); map.set(key, hits); return hits.length > limit;
}
function aiLimited(userId, limit = 10) {
  const t = Date.now(); const hits = (AI_HITS.get(userId) || []).filter((x) => t - x < 60000);
  hits.push(t); AI_HITS.set(userId, hits);
  return hits.length > limit;
}
function joinLimited(ip) {
  const t = Date.now(); const hits = (JOIN_HITS.get(ip) || []).filter((x) => t - x < 60000);
  hits.push(t); JOIN_HITS.set(ip, hits);
  return hits.length > 5;
}

export {
  json, readBody, tokenOf, auth,
  AI_LOCAL_OPEN, aiAuth, aiUpstreamError,
  AI_SETUP_FILE, aiSetups, persistAiSetups, setupOf, lockAiKey, safeKey, pickedModel, resolveAi, setupStatus,
  JOIN_HITS, AI_HITS, LOGIN_HITS, limited, aiLimited, joinLimited,
};
