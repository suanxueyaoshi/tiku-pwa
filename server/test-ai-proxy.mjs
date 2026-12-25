// AI 代理接口冒烟：未配置 key 必须 503，未登录必须 401
// （含 2026-11-09 新增的 /api/ai/ocr-page 整页识别代理）
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 8802;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-ai-'));
const root = join(import.meta.dirname, '..');
const child = spawn(process.execPath, [join(import.meta.dirname, 'src/app.js')], {
  cwd: root, env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'),
    // 冒烟测的是「未配置 / 未登录」，显式清空外部可能存在的 key，
    // 并模拟生产环境（本机 localhost 会自动免登录，线上必须登录）
    AI_API_KEY: '', OCR_API_KEY: '', OCR_MODEL: '', OCR_BASE_URL: '', AI_LOCAL_OPEN: '',
    // 生产模式启动要求 KEK：测试用一次性随机值，不落盘、不打印、不是真实密钥
    AI_SETUP_KEK: randomBytes(32).toString('base64'),
    NODE_ENV: 'production', CORS_ORIGIN: 'http://127.0.0.1:5177' }, stdio: ['ignore', 'pipe', 'pipe'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
async function waitUp() { for (let i = 0; i < 40; i++) { try { if ((await fetch(base + '/health')).ok) return; } catch {} await sleep(100); } throw new Error('server did not start'); }
async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
try {
  await waitUp();
  const suffix = Date.now().toString(36);
  const t = await call('/api/teacher/register', { method: 'POST', body: { name: 'AI老师', username: 'ai_' + suffix, password: 'Pass12345' } });
  const noAuth = await call('/api/ai/chat', { method: 'POST', body: { messages: [{ role: 'user', content: 'hi' }] } });
  assert(noAuth.status === 401, '未登录必须 401');
  const noKey = await call('/api/ai/chat', { method: 'POST', token: t.data.token, body: { messages: [{ role: 'user', content: 'hi' }] } });
  assert(noKey.status === 503 && noKey.data.error === 'ai_not_configured', '未配置 key 必须 503');
  const noAuthFormula = await call('/api/ai/formula', { method: 'POST', body: { image: 'data:image/png;base64,AA==' } });
  assert(noAuthFormula.status === 401, '公式 OCR 未登录必须 401');
  const noKeyFormula = await call('/api/ai/formula', { method: 'POST', token: t.data.token, body: { image: 'data:image/png;base64,AA==' } });
  assert(noKeyFormula.status === 503 && noKeyFormula.data.error === 'ocr_not_configured', '公式 OCR 未配置必须 503');
  const noAuthOcrPage = await call('/api/ai/ocr-page', { method: 'POST', body: { image: 'data:image/png;base64,AA==' } });
  assert(noAuthOcrPage.status === 401, '整页 OCR 未登录必须 401');
  const noKeyOcrPage = await call('/api/ai/ocr-page', { method: 'POST', token: t.data.token, body: { image: 'data:image/png;base64,AA==' } });
  assert(noKeyOcrPage.status === 503 && noKeyOcrPage.data.error === 'ocr_not_configured', '整页 OCR 未配置必须 503');
  console.log(JSON.stringify({ ok: true, noAuth: noAuth.status, noKey: noKey.status, formulaAuth: noAuthFormula.status, formulaKey: noKeyFormula.status, ocrPageAuth: noAuthOcrPage.status, ocrPageKey: noKeyOcrPage.status }, null, 2));
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
