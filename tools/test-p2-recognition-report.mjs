// P2 回归：识别失败不能再被静默吞成一句「没有可用的 OCR 模型」。
// 2026-11-15 实测：8787 没起时 5177 返回 502 backend_unreachable，
// ai/index.js 与 importer/route.js 两层 `catch { return null; }` 把原因全吞掉，
// 老师分不清是后端没起、没配 Key，还是本机没装模型。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import { makeAttempt, attemptFromThrown, explainRecognitionFailure } from '../src/modules/importer/recognition-report.js';
import { explainFailure } from '../src/modules/ai/index.js';

const SRC = (p) => readFileSync(join(process.cwd(), 'src', ...p.split('/')), 'utf8');

await test('makeAttempt 把字段规范成可序列化标量', () => {
  const a = makeAttempt({ engine: 'glm-ocr:latest', ok: true, ms: 12.7, quality: 'good', status: 0, code: '', error: '', tip: '' });
  assert.deepEqual(a, {
    engine: 'glm-ocr:latest', ok: true, ms: 13, quality: 'good', status: 0, code: '', error: '', tip: '',
  });
  assert.equal(makeAttempt().engine, 'unknown');
  assert.equal(makeAttempt({ ok: 0 }).ok, false);
  assert.equal(makeAttempt({ ms: -5 }).ms, 0, '耗时不许为负');
});

await test('attemptFromThrown 从 Error / 字符串取出 status、code、message、tip', () => {
  const e = new Error('云端 502');
  e.status = 502;
  e.upstreamCode = 'backend_unreachable';
  e.tip = '双击 start-app.cmd';
  const a = attemptFromThrown('cloud-vision', e, { ms: 12 });
  assert.equal(a.engine, 'cloud-vision');
  assert.equal(a.ok, false);
  assert.equal(a.status, 502);
  assert.equal(a.code, 'backend_unreachable');
  assert.equal(a.error, '云端 502');
  assert.equal(a.tip, '双击 start-app.cmd');
  assert.equal(a.ms, 12);
  assert.equal(attemptFromThrown('x', '纯字符串异常').error, '纯字符串异常');
  assert.equal(attemptFromThrown('x', null).error, '未知错误');
});

await test('explainRecognitionFailure：云端已翻译好的提示优先，且 summary 保留引擎流水', () => {
  const attempts = [
    makeAttempt({ engine: 'ollama', ok: false, ms: 8, error: '本机 Ollama 未启动' }),
    makeAttempt({ engine: 'server-ocr', ok: false, ms: 20, status: 502, code: 'backend_unreachable', error: '本地后端没启动', tip: '双击 start-app.cmd（一次起好前端和后端）' }),
  ];
  const r = explainRecognitionFailure(attempts);
  assert.match(r.error, /本地后端没启动/);
  assert.match(r.tip, /start-app\.cmd/);
  assert.match(r.summary, /ollama/);
  assert.match(r.summary, /server-ocr/);
});

await test('explainRecognitionFailure：全是本机失败时如实说「没装模型」并给可操作兜底', () => {
  const r = explainRecognitionFailure([
    makeAttempt({ engine: 'pp-page', ok: false, error: 'PP 版面服务未启动（8766）' }),
    makeAttempt({ engine: 'ollama', ok: false, error: '本机 Ollama 未启动或没有已安装模型' }),
  ]);
  assert.match(r.error, /没能识别出文字/);
  assert.match(r.error, /ollama/);
  assert.match(r.tip, /start-app\.cmd/);
  assert.match(r.tip, /按图切题/);
});

await test('explainRecognitionFailure：有状态码却没 tip 也不许再吞成「没有可用的 OCR 模型」', () => {
  const r = explainRecognitionFailure([makeAttempt({ engine: 'cloud-vision', ok: false, status: 503, error: 'service unavailable' })]);
  assert.match(r.error, /503/);
  assert.equal(r.error.includes('没有可用的 OCR 模型'), false);
  assert.ok(r.tip.length > 0);
});

await test('explainRecognitionFailure：全部成功时返回空错误', () => {
  const r = explainRecognitionFailure([
    makeAttempt({ engine: 'ollama', ok: false, error: '本机没模型' }),
    makeAttempt({ engine: 'server-ocr', ok: true, quality: 'good', ms: 1024 }),
  ]);
  assert.equal(r.error, '');
  assert.equal(r.tip, '');
  assert.match(r.summary, /server-ocr：成功（good）/);
});

await test('explainFailure 把后端没起 / 未登录 / 没配 Key 翻成可操作提示', () => {
  const a = explainFailure({ status: 502, mode: 'proxy', upstreamCode: 'backend_unreachable' });
  assert.match(a.error, /本地后端没启动/);
  assert.match(a.tip, /start-app\.cmd/);
  const b = explainFailure({ mode: 'proxy', upstreamCode: 'login_required' });
  assert.match(b.error, /登录|旧版/);
  const c = explainFailure({ status: 503, mode: 'proxy' });
  assert.match(c.error, /AI 还没配置好/);
  assert.match(c.tip, /默认 BYOK/);
  assert.match(c.tip, /平台不代付/);
});

await test('静态：route.js 不再把云端异常吞成 return null', () => {
  const s = SRC('modules/importer/route.js');
  assert.doesNotMatch(s, /catch\s*\{\s*return null;\s*\}/, '不允许再出现静默 catch');
  assert.doesNotMatch(s, /catch\s*\{\s*\/\*\s*换下一个模型/, '本机每个模型的失败也要记下来');
  assert.match(s, /explainRecognitionFailure/, '必须汇总成人话');
  assert.match(s, /attempts/, '必须返回结构化尝试记录');
});

await test('静态：ai/index.js 的专用识别通道 catch 不再吞空', () => {
  const s = SRC('modules/ai/index.js');
  assert.doesNotMatch(s, /落回 chat 通道/, '旧的静默 catch 注释不该还在');
  assert.match(s, /e\.attempts\s*=\s*channels/, '抛出的错误要带两条通道记录');
  assert.match(s, /explainFailure/, '要复用统一的人话翻译');
});

await test('真实：mock 502 backend_unreachable 时 ocrPage 抛出带 attempts 的可解释错误', async () => {
  const ai = await import('../src/modules/ai/index.js');
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage };
  globalThis.localStorage = {
    getItem: (k) => (k === 'tiku.cloud.config' ? JSON.stringify({ server: 'http://127.0.0.1:8787' }) : null),
    setItem: () => {},
  };
  globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => ({ error: 'backend_unreachable' }) });
  try {
    let caught = null;
    try { await ai.ocrPage('data:image/png;base64,AAAA'); } catch (e) { caught = e; }
    assert.ok(caught, '必须抛出错误，不能静默返回');
    assert.match(caught.message, /本地后端没启动/);
    assert.match(String(caught.tip), /start-app\.cmd/);
    assert.ok(Array.isArray(caught.attempts) && caught.attempts.length === 2, '专用通道 + 通用视觉通道都要有记录');
    assert.deepEqual(caught.attempts.map((a) => a.engine), ['server-ocr', 'proxy-chat']);
    assert.equal(caught.attempts[0].code, 'backend_unreachable');
    assert.equal(caught.attempts[1].status, 502);
  } finally {
    globalThis.fetch = saved.fetch;
    globalThis.localStorage = saved.localStorage;
  }
});

await test('真实：mock 专用通道成功时返回形状不变（不破坏既有调用）', async () => {
  const ai = await import('../src/modules/ai/index.js');
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage };
  globalThis.localStorage = {
    getItem: (k) => (k === 'tiku.cloud.config' ? JSON.stringify({ server: 'http://127.0.0.1:8787' }) : null),
    setItem: () => {},
  };
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, text: '1. 求定义域\nA. x>0', model: 'glm-ocr' }) });
  try {
    const r = await ai.ocrPage('data:image/png;base64,AAAA');
    assert.equal(r.model, 'glm-ocr');
    assert.match(r.text, /求定义域/);
    for (const key of ['text', 'model', 'requestId', 'latencyMs', 'costCNY']) {
      assert.ok(key in r, `成功返回缺 ${key}`);
    }
  } finally {
    globalThis.fetch = saved.fetch;
    globalThis.localStorage = saved.localStorage;
  }
});
