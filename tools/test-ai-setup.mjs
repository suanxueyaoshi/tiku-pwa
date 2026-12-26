// 「只填一把 Key 就能用」+ 扩充模型目录自由组合 回归
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import { MODELS, DEFAULT_OCR_MODEL, DEFAULT_CHAT_MODEL, VENDOR_LABEL, modelOptions, modelsFor } from '../src/modules/ai/catalog.js';
import { MODELS as SERVER_MODELS, VENDOR_BASE, DEFAULT_CHAT_MODEL as SERVER_DEFAULT_CHAT, FALLBACK_CHAT_MODEL, resolveModel, resolveCustom } from '../server/src/ai-models.js';
import { saveSetup, clearSetup, explainFailure } from '../src/modules/ai/index.js';

await test('模型目录：14 个模型 / 5 家厂商 / 识别 7 个、推理 7 个，前端与服务端 id 完全一致', () => {
  assert.equal(MODELS.length, 14);
  assert.equal(modelsFor('ocr').length, 7);
  assert.equal(modelsFor('chat').length, 7);
  const vendors = new Set(MODELS.map((m) => m.vendor));
  assert.deepEqual([...vendors].sort(), ['deepseek', 'doubao', 'paddle', 'qwen', 'zhipu']);
  for (const m of MODELS) {
    assert.ok(m.id && m.label && m.kind && m.note, '模型字段不全：' + m.id);
    assert.ok(VENDOR_LABEL[m.vendor], '未知厂商：' + m.vendor);
    assert.ok(VENDOR_BASE[m.vendor], '服务端缺 Base URL：' + m.vendor);
  }
  const a = MODELS.map((m) => m.id).sort();
  const b = SERVER_MODELS.map((m) => m.id).sort();
  assert.deepEqual(a, b, '前端展示目录与服务端白名单必须同步');
});

await test('默认组合：一把智谱 Key 通吃（识别 glm-ocr + 推理 glm-4-flash，稳定免费）', () => {
  assert.equal(DEFAULT_CHAT_MODEL, 'glm-4-flash');
  assert.equal(SERVER_DEFAULT_CHAT, DEFAULT_CHAT_MODEL);
  assert.equal(FALLBACK_CHAT_MODEL, 'glm-4-flash');
  const ocr = resolveModel(DEFAULT_OCR_MODEL, 'ocr');
  const chat = resolveModel(DEFAULT_CHAT_MODEL, 'chat');
  assert.equal(ocr.vendor, 'zhipu');
  assert.equal(chat.vendor, 'zhipu');
  assert.equal(ocr.protocol, 'layout_parsing', 'GLM-OCR 必须走专用端点');
  assert.equal(chat.protocol, 'chat');
  assert.ok(chat.free, '推理默认用免费模型');
  assert.ok(ocr.baseUrl.startsWith('https://open.bigmodel.cn'));
  // 高峰期被限流的旧默认模型仍保留在目录里，供用户自行选择
  assert.ok(resolveModel('glm-4.7-flash', 'chat'));
});

await test('下拉：每个模型一个选项 + 「自定义模型名」，且 kind 串台会被服务端拒绝', () => {
  const opts = modelOptions('ocr', DEFAULT_OCR_MODEL);
  assert.equal((opts.match(/<option /g) || []).length, 8);
  assert.match(opts, /value="glm-ocr" selected/);
  assert.match(opts, /value="custom"/);
  assert.equal(resolveModel(DEFAULT_OCR_MODEL, 'chat'), null, '识别模型不能当推理模型用');
  assert.equal(resolveModel('not-a-model', 'ocr'), null);
  // PaddleOCR-VL 走千帆同步端点，不能用 chat 兼容协议打（会 404）
  assert.equal(resolveModel('paddleocr-vl', 'ocr')?.protocol, 'paddle_ocr');
  assert.match(resolveModel('paddleocr-vl', 'ocr').baseUrl, /qianfan\.baidubce\.com/);
});

await test('槽位隔离：百度 Key 自动识别必须落专用位，绝不挤掉老师原来的第二把 Key', async () => {
  const { placementFor } = await import('../server/src/ai-models.js');
  assert.equal(placementFor('zhipu').field, 'apiKey');
  assert.equal(placementFor('deepseek').field, 'secondaryApiKey');
  assert.equal(placementFor('paddle').field, 'paddleApiKey', '百度 Key 必须走专用位，不能覆盖 secondaryApiKey');
  assert.equal(placementFor('not-a-vendor'), null);
});

await test('自定义模型：严格白名单（厂商 + 安全字符），绝不接受前端传 Base URL', () => {
  assert.equal(resolveCustom('zhipu', 'glm-4.5', 'chat')?.model, 'glm-4.5');
  assert.equal(resolveCustom('evil', 'x', 'chat'), null, '未知厂商必须拒绝');
  assert.equal(resolveCustom('zhipu', 'https://evil.example/v1', 'chat'), null, '不能塞 URL');
  assert.equal(resolveCustom('zhipu', '', 'chat'), null);
  assert.equal(resolveCustom('zhipu', 'a b', 'chat'), null);
  assert.equal(resolveCustom('zhipu', 'x'.repeat(81), 'chat'), null);
});

await test('错误翻译：跨厂商模型缺 Key 时给出具体指引', () => {
  const x = explainFailure({ status: 503, upstreamCode: 'need_vendor_key', mode: 'proxy' });
  assert.match(x.error, /对应厂商的 Key/);
  assert.match(x.tip, /想换模型/);
});

// —— 前端：Key 绝不落到 localStorage ——
await test('saveSetup：浏览器本地只留 byok 标记，Key 明文不落盘', async () => {
  const store = new Map();
  store.set('tiku.cloud.config', JSON.stringify({ server: 'http://127.0.0.1:1', token: 'tok' }));
  const origLs = globalThis.localStorage, origFetch = globalThis.fetch;
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  let sent = null;
  globalThis.fetch = async (_url, opt) => {
    sent = JSON.parse(opt.body);
    return { ok: true, status: 200, json: async () => ({ ok: true, hasKey: true, source: 'byok', ocrModelId: 'glm-ocr', chatModelId: 'glm-4.7-flash' }) };
  };
  try {
    const st = await saveSetup({ apiKey: 'SECRET.KEY123', ocrModelId: DEFAULT_OCR_MODEL });
    assert.equal(st.hasKey, true);
    assert.equal(sent.apiKey, 'SECRET.KEY123', 'Key 必须发给服务端');
    const local = store.get('tiku.ai.config') || '';
    assert.ok(!local.includes('SECRET'), 'localStorage 绝不能出现 Key 明文：' + local);
    assert.match(local, /"byok":true/);
    await clearSetup();
    assert.ok(!(store.get('tiku.ai.config') || '').includes('SECRET'));
  } finally {
    if (origLs === undefined) delete globalThis.localStorage; else globalThis.localStorage = origLs;
    globalThis.fetch = origFetch;
  }
});

// —— 服务端：setup 端点 ——
await test('服务端 /api/ai/setup：脱敏、白名单、清除、缺 Key 提示（不发外部请求）', async () => {
  const port = 18950 + Math.floor(Math.random() * 40);
  const dir = mkdtempSync(join(tmpdir(), 'tiku-setup-'));
  const child = spawn(process.execPath, ['server/src/app.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir,
      AI_API_KEY: 'platform.fakekey', OCR_API_KEY: '', OCR_MODEL: '', AI_BASE_URL: '', AI_LOCAL_OPEN: '',
      NODE_ENV: 'production', CORS_ORIGIN: 'http://127.0.0.1:5177',
      AI_SETUP_KEK: '11'.repeat(32) },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function call(path, { method = 'GET', body, token } = {}) {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body == null ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  }
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(base + '/health')).ok) up = true; } catch {} await sleep(150); }
    assert.ok(up, '服务端没起来');
    assert.equal((await call('/api/ai/setup')).status, 401, '未登录必须 401');
    const t = await call('/api/teacher/register', { method: 'POST', body: { name: '一把Key测试', username: 'key_' + Date.now().toString(36), password: 'Pass12345' } });
    const token = t.data.token;
    assert.ok(token, '注册失败');

    // 只填一把 Key：其余全用默认，服务端自动配好
    const saved = await call('/api/ai/setup', { method: 'POST', token, body: {
      apiKey: 'aaa.bbbbbbbb', paddleApiKey: 'bce-v3/SECRET.paddle',
      ocrModelId: 'glm-ocr', chatModelId: 'glm-4.7-flash',
    } });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.hasKey, true);
    assert.equal(saved.data.hasPaddleKey, true, '百度专用槽位状态要能回显（只回布尔）');
    assert.equal(saved.data.source, 'byok');
    assert.match(saved.data.ocrLabel, /智谱/);
    assert.ok(!JSON.stringify(saved.data).includes('aaa.bbbbbbbb'), 'GET/响应绝不能回传 Key 明文');
    assert.ok(!JSON.stringify(saved.data).includes('SECRET.paddle'), '百度 Key 同样不能回传');
    const onDisk = readFileSync(join(dir, 'ai-setup.json'), 'utf8');
    assert.ok(!onDisk.includes('aaa.bbbbbbbb'), 'ai-setup.json 绝不能落明文 Key');
    assert.ok(!onDisk.includes('SECRET.paddle'), '百度 Key 也必须加密落盘');
    assert.ok(onDisk.includes('enc:v1:'), 'ai-setup.json 必须是 AES-GCM 密文');

    const state = await call('/api/ai/setup', { token });
    assert.equal(state.data.hasKey, true);
    assert.ok(!JSON.stringify(state.data).includes('aaa.bbbbbbbb'));
    // 空字符串绝不能误清已保存的 Key（只有 clear:true 才清）
    const keep = await call('/api/ai/setup', { method: 'POST', token, body: { apiKey: '' } });
    assert.equal(keep.data.hasKey, true, '误传空串把 Key 清掉了');

    // 模型白名单：未知 id / 串台 / 自定义 URL 都拒绝
    assert.equal((await call('/api/ai/setup', { method: 'POST', token, body: { ocrModelId: 'evil' } })).data.error, 'unknown_model');
    assert.equal((await call('/api/ai/setup', { method: 'POST', token, body: { chatModelId: 'glm-ocr' } })).data.error, 'unknown_model');
    assert.equal((await call('/api/ai/setup', { method: 'POST', token, body: { chatModelId: 'custom', chatCustom: { vendor: 'zhipu', name: 'https://x' } } })).data.error, 'invalid_custom_model');

    // 按用途配模型：只收白名单推理模型、回显齐全、空串 = 跟全局
    const pOk = await call('/api/ai/setup', { method: 'POST', token, body: { purposeModels: { advice: 'glm-4.6', answer: 'glm-4-flash' } } });
    assert.equal(pOk.status, 200);
    assert.equal(pOk.data.purposeModels.advice, 'glm-4.6');
    assert.equal(pOk.data.purposeModels.answer, 'glm-4-flash');
    assert.equal(pOk.data.purposeModels.assistant, '', '没配的用途回空串（跟全局），前端下拉靠它回填');
    assert.equal((await call('/api/ai/setup', { method: 'POST', token, body: { purposeModels: { advice: 'glm-ocr' } } })).data.error, 'unknown_model', '识别模型不能当用途模型');
    assert.equal((await call('/api/ai/setup', { method: 'POST', token, body: { purposeModels: { advice: 'custom' } } })).data.error, 'unknown_model', '用途里不许塞自定义模型名');
    const pClear = await call('/api/ai/setup', { method: 'POST', token, body: { purposeModels: { advice: '' } } });
    assert.equal(pClear.data.purposeModels.advice, '', '清空某用途 = 回到跟全局，不能留脏值');

    // 换 DeepSeek 模型但没自带 Key → 明确提示，且不会发外部请求
    await call('/api/ai/setup', { method: 'POST', token, body: { clear: true } });
    const cross = await call('/api/ai/setup', { method: 'POST', token, body: { chatModelId: 'deepseek-flash' } });
    assert.equal(cross.status, 200);
    assert.equal(cross.data.hasKey, false);
    const need = await call('/api/ai/chat', { method: 'POST', token, body: { messages: [{ role: 'user', content: 'hi' }] } });
    assert.equal(need.data.error, 'need_vendor_key');
    assert.equal(need.data.vendorLabel, 'DeepSeek');

    const cleared = await call('/api/ai/setup', { method: 'POST', token, body: { clear: true } });
    assert.equal(cleared.data.hasKey, false);
    assert.equal(cleared.data.ocrModelId, DEFAULT_OCR_MODEL, '清除后回到默认组合');
  } finally {
    child.kill();
    await sleep(300);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
});

await test('本地试用免登录：本机访问自动放行；生产环境仍必须登录', async () => {
  const port = 18990 + Math.floor(Math.random() * 9);
  const dir = mkdtempSync(join(tmpdir(), 'tiku-local-trial-'));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const base = `http://127.0.0.1:${port}`;
  async function run(openMode, prod = false) {
    const child = spawn(process.execPath, ['server/src/app.js'], {
      cwd: process.cwd(),
      env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir,
        AI_API_KEY: '', OCR_API_KEY: '', NODE_ENV: prod ? 'production' : '',
        AI_SETUP_KEK: '22'.repeat(32),
        CORS_ORIGIN: prod ? 'http://127.0.0.1:5177' : '', AI_LOCAL_OPEN: openMode ? '1' : '' },
      stdio: 'ignore',
    });
    try {
      let up = false;
      for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(base + '/health')).ok) up = true; } catch {} await sleep(150); }
      assert.ok(up, '服务端没起来');
      const r = await fetch(base + '/api/ai/setup', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: 'local.keyvalue' }),
      });
      const j = await r.json().catch(() => ({}));
      // 轻量探活端点存在且不会拿小图去打 OCR（无 Key 时给出明确错误，不发外部请求）
      const p = await fetch(base + '/api/ai/probe', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const pj = await p.json().catch(() => ({}));
      return { status: r.status, data: j, probe: { status: p.status, error: pj.error } };
    } finally { child.kill(); await sleep(350); }
  }
  try {
    const open = await run(true);
    assert.equal(open.status, 200, '本地试用不该要求登录');
    assert.equal(open.data.hasKey, true);
    assert.ok(!JSON.stringify(open.data).includes('local.keyvalue'), '响应不能回传 Key');
    assert.notEqual(open.probe.error, 'not_found', '/api/ai/probe 端点必须存在');
    const localDefault = await run(false);
    assert.equal(localDefault.status, 200, '本机访问即使没设 AI_LOCAL_OPEN 也应免登录');
    assert.equal(localDefault.data.hasKey, true);
    const prod = await run(false, true);
    assert.equal(prod.status, 401, '生产环境仍必须登录，本地免登录不能外溢到线上');
  } finally {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
});

await test('默认 BYOK：平台不代付，服务端不再读取环境 Key 付钱', () => {
  const shared = readFileSync('server/src/routes/shared.js', 'utf8');
  assert.match(shared, /默认 BYOK：只用老师自己贴的 Key/);
  assert.match(shared, /平台不代付/);
  assert.doesNotMatch(shared, /process\.env\.AI_API_KEY/, '服务端不能拿环境 Key 代付');
  assert.doesNotMatch(shared, /process\.env\.OCR_API_KEY/, '识别也不能拿环境 Key 代付');
  assert.match(shared, /source: 'byok'/, '老师自己的 Key 仍正常走 byok');
  const envTpl = readFileSync('deploy/tiku.env.example', 'utf8');
  assert.match(envTpl, /默认 BYOK/);
  assert.match(envTpl, /平台不代付/);
  assert.doesNotMatch(envTpl, /平台代付（推荐）/);
  const readme = readFileSync('deploy/README.md', 'utf8');
  assert.match(readme, /平台不代付、只记账/);
  const settings = readFileSync('src/screens/settings.js', 'utf8');
  assert.match(settings, /默认 BYOK/);
  assert.doesNotMatch(settings, /不填也能用/);
  assert.doesNotMatch(settings, /平台代付 · 已就绪/);
});
