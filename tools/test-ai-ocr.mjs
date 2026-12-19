// AI 选型落地回归（2026-11-09 定稿）：
//   ① cleanMd：GLM-OCR 整页 Markdown 输出必须清洗后才能喂切题管线（实测不洗切 0 题）
//   ② ocrConfig：识别块留空回退推理块（开放自定义组合的回退约定）
//   ③ 推荐预设：glm-ocr + deepseek-flash / 智谱全家桶，地址模型预填、Key 绝不预置
//   ④ 服务端 /api/ai/ocr-page 路由接线（未登录 401）
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import { cleanMd, ocrConfig, isGlmOcr, isReady, presetOf, config, explainFailure, testConnection, lastTest, setTestResult, PRESETS, ZHIPU_BASE, DEEPSEEK_BASE } from '../src/modules/ai/index.js';
import { splitPaper } from '../src/modules/importer/index.js';

await test('cleanMd：剥 ## 标题装饰（GLM-OCR 会把「一、英语知识运用」排成 ## 标题）', () => {
  assert.equal(cleanMd('## 一、英语知识运用：本题共 25 小题'), '一、英语知识运用：本题共 25 小题');
  assert.equal(cleanMd('### B'), 'B'); // 裸篇章字母行（阅读分篇的切割点，必须保留）
});

await test('cleanMd：剥 <div> 居中块与 ![](page=N,bbox=…) 图片占位，保留正文', () => {
  const md = [
    '<div align=center>',
    '2025—2026 年度山东省职教高考',
    '</div>',
    '一、单项选择（本大题共 25 小题）',
    '![](page=0,bbox=[50,60,200,80])',
    '1. The teacher asked us ______ so much noise.',
  ].join('\n');
  const out = cleanMd(md);
  assert.ok(!out.includes('<div'), '不应残留 div');
  assert.ok(!out.includes('![]('), '不应残留图片占位');
  assert.ok(out.includes('2025—2026 年度山东省职教高考'), '标题正文保留');
  assert.ok(out.includes('1. The teacher asked us'), '题目行保留');
});

await test('cleanMd：$…$ LaTeX 公式原样保留（数学卷公式识别的关键约束）', () => {
  const out = cleanMd('已知集合 $A=\\{x \\mid x^{3}=x\\}$，则 $A\\cap B=$');
  assert.ok(out.includes('$A=\\{x \\mid x^{3}=x\\}$'), '公式 1 原样保留');
  assert.ok(out.includes('$A\\cap B=$'), '公式 2 原样保留');
});

await test('cleanMd：连续空行折叠、普通纯文本不受影响', () => {
  assert.equal(cleanMd('a\n\n\n\nb'), 'a\n\nb');
  assert.equal(cleanMd('普通一行文字'), '普通一行文字');
});

await test('cleanMd 版面纠错①：错位的「卷一（选择题…）」侧栏行丢弃（否则英语切块 0 题）', () => {
  const out = cleanMd('## 一、英语知识运用（共25分）\n\n## 卷一（选择题，共55分）\n\n1. To most people, home___love.');
  assert.ok(out.includes('一、英语知识运用'), '大题标题保留');
  assert.ok(!out.includes('卷一（选择题'), '错位卷标记移除');
});

await test('cleanMd 版面纠错②：粘连在标题行尾的首题题号还给下一题', () => {
  const out = cleanMd('一、英语知识运用（本题25个小题，共25分）1\n\n. --Mum, I set a new record!\n\n2. To most people, home___love.');
  assert.ok(out.includes('共25分）\n\n1. --Mum'), '应还原成 1. --Mum：' + out.slice(0, 100));
  assert.ok(out.includes('2. To most people'), '第二题不受影响');
});

const GLMOCR_RAW = readFileSync(new URL('./fixtures/英语春考2025-GLMOCR.txt', import.meta.url), 'utf-8');

await test('真实 GLM-OCR 整卷回归：清洗后切出 55 题 / 5 材料组（不清洗会切 0 题）', () => {
  const text = cleanMd(GLMOCR_RAW);
  const sp = splitPaper(text, { subject: 'english' });
  const by = {};
  for (const q of sp.questions) by[q.type] = (by[q.type] || 0) + 1;
  assert.equal(sp.questions.length, 55, `应 55 题，实际 ${sp.questions.length}`);
  assert.equal(sp.materialGroups.length, 5);
  assert.deepEqual(by, { choice: 25, reading: 14, dialogue: 5, grammar: 10, writing: 1 });
});

await test('ocrConfig：识别块三项留空 → 整体回退推理块（单供应商场景）', () => {
  const c = { mode: 'openai', baseUrl: DEEPSEEK_BASE, apiKey: 'sk-a', model: 'deepseek-flash', ocrBaseUrl: '', ocrApiKey: '', ocrModel: '' };
  assert.deepEqual(ocrConfig(c), { baseUrl: DEEPSEEK_BASE, apiKey: 'sk-a', model: 'deepseek-flash' });
});

await test('ocrConfig：识别块独立配置 → 不回退（智谱识别 + DeepSeek 推理的推荐组合）', () => {
  const c = { mode: 'openai', baseUrl: DEEPSEEK_BASE, apiKey: 'sk-ds', model: 'deepseek-flash', ocrBaseUrl: ZHIPU_BASE, ocrApiKey: 'sk-zp', ocrModel: 'glm-ocr' };
  assert.deepEqual(ocrConfig(c), { baseUrl: ZHIPU_BASE, apiKey: 'sk-zp', model: 'glm-ocr' });
});

await test('isReady：只配识别块（推理块留空）也算就绪', () => {
  const c = { mode: 'openai', baseUrl: '', apiKey: '', model: '', ocrBaseUrl: ZHIPU_BASE, ocrApiKey: 'k', ocrModel: 'glm-ocr' };
  assert.ok(isReady(c), '只配 OCR 也应可用');
  const none = { mode: 'openai', baseUrl: '', apiKey: '', model: '', ocrBaseUrl: '', ocrApiKey: '', ocrModel: '' };
  assert.ok(!isReady(none));
});

await test('isGlmOcr：glm-ocr（含大小写变体）为专用通道，其它模型走 chat', () => {
  assert.ok(isGlmOcr('glm-ocr'));
  assert.ok(isGlmOcr('GLM-OCR'));
  assert.ok(!isGlmOcr('deepseek-flash'));
  assert.ok(!isGlmOcr('glm-4.6v-flash'));
  assert.ok(!isGlmOcr(''));
  assert.ok(!isGlmOcr(undefined));
});

await test('推荐预设：glm-ocr + deepseek-flash（两供应商）与智谱全家桶（单供应商）', () => {
  assert.equal(PRESETS.recommended.ocr.model, 'glm-ocr');
  assert.equal(PRESETS.recommended.ocr.baseUrl, ZHIPU_BASE);
  assert.equal(PRESETS.recommended.chat.model, 'deepseek-flash');
  assert.equal(PRESETS.recommended.chat.baseUrl, DEEPSEEK_BASE);
  // 全家桶：识别与推理同供应商，一个 Key 两处填
  assert.equal(PRESETS.zhipu.ocr.baseUrl, PRESETS.zhipu.chat.baseUrl);
  assert.equal(PRESETS.zhipu.ocr.model, 'glm-ocr');
  // 预设只预填地址和模型，任何字段不含 Key
  for (const p of Object.values(PRESETS)) {
    for (const blk of [p.ocr, p.chat]) assert.ok(!blk.apiKey, '预设绝不预置 Key');
  }
});

await test('presetOf：命中推荐组合回显「推荐」、任意其它组合回显「自定义」', () => {
  const rec = {
    ocrBaseUrl: PRESETS.recommended.ocr.baseUrl, ocrModel: PRESETS.recommended.ocr.model,
    baseUrl: PRESETS.recommended.chat.baseUrl, model: PRESETS.recommended.chat.model,
  };
  assert.equal(presetOf(rec), 'recommended');
  assert.equal(presetOf({ ...rec, ocrModel: 'my-own-ocr' }), 'custom');
  assert.equal(presetOf({
    ocrBaseUrl: ZHIPU_BASE, ocrModel: 'glm-ocr', baseUrl: ZHIPU_BASE, model: 'glm-4.7-flash',
  }), 'zhipu');
  assert.equal(presetOf({ ocrBaseUrl: '', ocrModel: '', baseUrl: '', model: '' }), 'custom');
});

await test('服务端 /api/ai/ocr-page 路由已接线：未登录 401 login_required', async () => {
  const port = 18900 + Math.floor(Math.random() * 90);
  const dir = mkdtempSync(join(tmpdir(), 'tiku-ai-test-'));
  const child = spawn(process.execPath, ['server/src/app.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir, STORE: 'sqlite',
      NODE_ENV: 'production', CORS_ORIGIN: 'http://127.0.0.1:5177', AI_LOCAL_OPEN: '',
      AI_SETUP_KEK: '11'.repeat(32) },
    stdio: 'ignore',
  });
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) up = true; } catch { /* 启动中 */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(up, '服务端测试实例没起来');
    const r = await fetch(`http://127.0.0.1:${port}/api/ai/ocr-page`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }),
    });
    assert.equal(r.status, 401);
    const j = await r.json();
    assert.equal(j.error, 'login_required');
  } finally {
    child.kill();
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 句柄延迟，忽略 */ }
  }
});

/* ---- 「测试连接」：把「已配置」和「真接通」区分开 ---- */

await test('explainFailure：401 / 404 / 503 / 超时 / 额度 都给出人话 + 下一步', () => {
  assert.match(explainFailure({ status: 401 }).error, /Key 无效或已失效/);
  assert.match(explainFailure({ status: 401 }).tip, /重建 Key/);
  assert.match(explainFailure({ status: 404 }).error, /模型名不对/);
  // 503 不能被 >=500 的服务商故障分支抢先
  assert.match(explainFailure({ status: 503 }).error, /AI 还没配置好/);
  assert.match(explainFailure({ status: 503 }).tip, /默认 BYOK.*自己的 API Key/);
  assert.match(explainFailure({ status: 503 }).tip, /平台不代付/);
  assert.match(explainFailure({ status: 500 }).error, /服务商返回/);
  assert.match(explainFailure({ thrown: { name: 'AbortError' } }).error, /超时/);
  assert.match(explainFailure({ status: 402 }).error, /额度不足/);
  assert.match(explainFailure({ missingKey: true }).error, /还没填 API Key/);
});

await test('explainFailure：本机防刷 429 不冒充「模型限流」', () => {
  const r = explainFailure({ status: 429, upstreamCode: 'ai_rate_limited' });
  assert.match(r.error, /点得太快/);
  assert.doesNotMatch(r.error, /模型当前访问量过大/);
  assert.match(r.tip, /不是模型限流/);
  assert.match(r.tip, /等 1 分钟/);
  // 上游真限流仍按原话术走，两者不能混
  assert.match(explainFailure({ status: 429 }).error, /模型当前访问量过大/);
});

await test('explainFailure：浏览器跨域被拦时区分直连 / 代理两种修法', () => {
  const direct = explainFailure({ status: 0, thrown: { name: 'TypeError', message: 'Failed to fetch' }, mode: 'openai' });
  assert.match(direct.error, /跨域拦截/);
  assert.match(direct.tip, /服务端代理/);
  const proxy = explainFailure({ status: 0, thrown: { name: 'TypeError' }, mode: 'proxy' });
  assert.match(proxy.error, /云端服务没连上/);
  assert.match(proxy.tip, /start-app\.cmd/);
  assert.doesNotMatch(proxy.tip, /127\.0\.0\.1:8787/, '不该再让用户去连端口');
});

await test('explainFailure：服务端上游 401 要报「Key 失效」而不是「服务商故障」', () => {
  const bad = explainFailure({ status: 502, upstreamCode: 'ocr_key_invalid', mode: 'proxy' });
  assert.match(bad.error, /服务器上的 API Key 无效或已失效/);
  assert.match(bad.tip, /新建了 Key/);
  assert.match(bad.tip, /npm run ai:proxy/);
  const quota = explainFailure({ status: 502, upstreamCode: 'ai_quota' });
  assert.match(quota.error, /额度不足/);
  // 普通 502 仍按服务商故障处理，不能误伤
  assert.match(explainFailure({ status: 502 }).error, /服务商返回/);
});

await test('explainFailure：识别额度不足（ocr_quota）给充值/换 Key 的具体做法，不冒充服务商故障', () => {
  const r = explainFailure({ status: 502, upstreamCode: 'ocr_quota', mode: 'proxy' });
  assert.match(r.error, /识别额度不足/);
  assert.match(r.error, /余额不足/);
  assert.doesNotMatch(r.error, /服务商返回/);
  assert.match(r.tip, /充值/);
  assert.match(r.tip, /换一把有额度的 Key/);
  assert.match(r.tip, /只重导失败页/);
});

await test('ocrPage：识别通道确定性错误（额度/Key）不被备用通道的报错盖掉', () => {
  const src = readFileSync(new URL('../src/modules/ai/index.js', import.meta.url), 'utf-8');
  // 白名单要在；命中时用 throwExplained 直接抛，且抛前会把已记录的通道带出去
  assert.match(src, /DEFINITIVE_OCR_ERRORS\.has\(code\)/);
  assert.match(src, /if \(DEFINITIVE_OCR_ERRORS\.has\(code\)\) throwExplained\(\[ocrFailure\], r\.status, code, null\)/);
  // catch 里要把这类已解释的错误原样抛出去，别再包一层通用错
  assert.match(src, /if \(thrown\?\.attempts\) throw thrown;\s*ocrFailure/);
});

await test('默认零配置：mode 恒为 proxy；老配置里的直连模式与明文 Key 会被自动抹掉', () => {
  const store = new Map();
  const orig = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    assert.equal(config().mode, 'proxy', '默认应走服务端代理');
    store.set('tiku.ai.config', JSON.stringify({
      mode: 'openai', baseUrl: ZHIPU_BASE, apiKey: 'OLD.SECRET', model: 'glm-4.7-flash',
      ocrBaseUrl: ZHIPU_BASE, ocrApiKey: 'OLD.SECRET', ocrModel: 'glm-ocr',
    }));
    const c = config();
    assert.equal(c.mode, 'proxy', '老的浏览器直连模式必须迁移成服务端代理');
    assert.equal(c.apiKey, '', '旧明文 Key 必须清掉');
    assert.equal(c.ocrApiKey, '');
    assert.equal(c.baseUrl, '');
    assert.ok(!(store.get('tiku.ai.config') || '').includes('OLD.SECRET'), 'localStorage 里也不能残留');
  } finally {
    if (orig === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = orig;
  }
});

await test('testConnection：手动关闭模式时提示改回代理，不再要求老师填 Key', async () => {
  const r = await testConnection({ mode: 'none', baseUrl: '', apiKey: '', model: '', ocrBaseUrl: '', ocrApiKey: '', ocrModel: '' });
  assert.equal(r.ok, false);
  assert.match(r.ocr.error, /手动关闭/);
  assert.match(r.ocr.tip, /高级设置/);
  assert.match(r.chat.error, /手动关闭/);
});

await test('testConnection：代理模式未登录 → 只提示登录，不要求任何 Key', async () => {
  const r = await testConnection({ mode: 'proxy', baseUrl: '', apiKey: '', model: '', ocrBaseUrl: '', ocrApiKey: '', ocrModel: '' });
  assert.equal(r.ok, false);
  assert.match(r.ocr.error, /还没登录云同步/);
  assert.match(r.ocr.tip, /登录.*自动可用/);
  assert.match(r.chat.error, /还没登录云同步/);
});

await test('testConnection：模式已开但字段没填齐 → 报「配置没填齐」而不是笼统的没启用', async () => {
  const r = await testConnection({ mode: 'openai', baseUrl: '', apiKey: '', model: '', ocrBaseUrl: '', ocrApiKey: '', ocrModel: '' });
  assert.equal(r.ok, false);
  assert.match(r.ocr.error, /配置没填齐/);
  assert.match(r.ocr.tip, /高级选项/);
});

await test('testConnection：只配识别块、推理块没 Key → 推理明确报缺 Key（不误报已接通）', async () => {
  const orig = globalThis.fetch;
  // 识别探活给个成功响应，推理因缺 Key 应直接本地拦截，全程不联网
  globalThis.fetch = async () => ({ status: 200, json: async () => ({ ok: true, model: 'glm-ocr', md_results: '' }) });
  try {
    const c = {
      mode: 'openai', baseUrl: '', apiKey: '', model: '',
      ocrBaseUrl: ZHIPU_BASE, ocrApiKey: 'k', ocrModel: 'glm-ocr',
    };
    const r = await testConnection(c);
    assert.equal(r.ocr.ok, true, '识别应通');
    assert.equal(r.chat.ok, false, '推理没 Key 不能算通');
    assert.match(r.chat.error, /还没填 API Key/);
    assert.equal(r.ok, false);
  } finally {
    globalThis.fetch = orig;
  }
});

await test('lastTest / setTestResult：测试结果可持久化，也可被清除（改配置后不残留绿标）', () => {
  const store = new Map();
  const orig = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    assert.equal(lastTest(), null);
    setTestResult({ ok: true, mode: 'proxy', ocr: { ok: true }, chat: { ok: true } });
    assert.equal(lastTest().ok, true);
    setTestResult(null);
    assert.equal(lastTest(), null);
  } finally {
    if (orig === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = orig;
  }
});
