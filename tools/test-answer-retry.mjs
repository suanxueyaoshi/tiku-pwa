// AI 补答案抗抖动：可恢复错误用同一模型重试 1 次，配置错/模型对不上绝不重试。
// 铁律锁：任何重试路径都不许换模型、不许静默降级。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import { generateCandidate } from '../src/modules/bank/answer-ai.js';

const SRC = (p) => readFileSync(join(process.cwd(), ...p.split('/')), 'utf8');
const Q = { subject: 'math', type: 'choice', stem: '解方程 2x=4', options: ['A. x=1', 'B. x=2'], parts: [{}] };
const GOOD = '{"answer":"$x=2$","solution":"移项求解","confidence":0.86}';

/** 装一套可控的 fetch：按调用次数依次返回应答；记录每次发出去的 modelId。 */
function mockApi(replies) {
  const store = new Map([['tiku.cloud.config', JSON.stringify({ server: 'http://127.0.0.1:1', token: 'tok' })]]);
  const origLs = globalThis.localStorage, origFetch = globalThis.fetch;
  const sent = [];
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.fetch = async (_url, opt) => {
    const body = JSON.parse(opt.body);
    sent.push(body.modelId || '');
    const r = replies[Math.min(sent.length - 1, replies.length - 1)];
    if (typeof r === 'function') return r(body);
    // 让 okReply 的 json() 能拿到本次 body，用于按请求的 modelId 回显
    if (r && r.json) {
      const original = r.json;
      return { ok: r.ok, status: r.status, json: () => original(body) };
    }
    return r;
  };
  return {
    sent,
    restore() { globalThis.localStorage = origLs; globalThis.fetch = origFetch; },
  };
}
const errReply = (code) => ({ ok: false, status: 502, json: async () => ({ ok: false, error: code }) });
// 默认按请求的 modelId 回显，避免误触发「模型对不上」校验；第二个参数可覆盖来专门测不一致
const okReply = (content, model = '__REQUESTED__') => ({
  ok: true, status: 200,
  json: async (body) => {
    const m = model === '__REQUESTED__' ? (body.modelId || 'glm-4-flash') : model;
    return { ok: true, content, model: m, requestedModel: m };
  },
});

await test('限流后同一模型重试一次成功：调用 2 次、modelId 全程不变、attempts=2', async () => {
  const api = mockApi([errReply('model_busy'), okReply(GOOD)]);
  try {
    const retries = [];
    const c = await generateCandidate(Q, 'glm-4.6', (r) => retries.push(r));
    assert.equal(c.answer, '$x=2$');
    assert.equal(c.attempts, 2, '第二次才成功要如实回报');
    assert.deepEqual(api.sent, ['glm-4.6', 'glm-4.6'], '重试必须还是老师选的模型');
    assert.equal(retries.length, 1, '只提示一次重试');
    assert.equal(retries[0].max, 2);
  } finally { api.restore(); }
});

await test('空答案（解析失败）也重试同一模型，两次都坏则抛 E_BAD_CANDIDATE', async () => {
  const api = mockApi([okReply('模型说它不会'), okReply('还是不会')]);
  try {
    await assert.rejects(() => generateCandidate(Q, 'glm-4.6'), (e) => e.code === 'E_BAD_CANDIDATE');
    assert.deepEqual(api.sent, ['glm-4.6', 'glm-4.6']);
  } finally { api.restore(); }
});

await test('模型对不上 / 没配置 Key：一次就报错，绝不重试、绝不换模型', async () => {
  for (const code of ['E_MODEL_MISMATCH', 'need_vendor_key', 'unknown_model']) {
    const api = mockApi([errReply(code), okReply(GOOD)]);
    try {
      await assert.rejects(() => generateCandidate(Q, 'doubao-seed'), (e) => e.code === code);
      assert.deepEqual(api.sent, ['doubao-seed'], `${code} 不该重试（只发 1 次）`);
    } finally { api.restore(); }
  }
});

await test('显式选模拿到别的模型答案：立即报错，重试也不放过', async () => {
  // 服务端说 request 的是 glm-4-flash，但老师选的是 doubao-seed → 判不一致
  const bad = { ok: true, status: 200, json: async () => ({ ok: true, content: GOOD, model: 'glm-4-flash', requestedModel: 'glm-4-flash' }) };
  const api = mockApi([bad, okReply(GOOD)]);
  try {
    await assert.rejects(() => generateCandidate(Q, 'doubao-seed'), (e) => e.code === 'E_MODEL_MISMATCH');
    assert.equal(api.sent.length, 1, '模型不一致直接失败，不重试');
  } finally { api.restore(); }
});

await test('静态锁：重试白名单/黑名单、同一模型、服务端超时与限流参数都在', () => {
  const mod = SRC('src/modules/bank/answer-ai.js');
  const route = SRC('server/src/routes/ai.js');
  const screen = SRC('src/screens/answer-fill.js');
  assert.match(mod, /RETRYABLE_CODES = new Set\(\[/);
  assert.match(mod, /NON_RETRYABLE_CODES = new Set\(\[/);
  assert.match(mod, /'E_MODEL_MISMATCH'/, '模型不一致在不可重试名单');
  assert.match(mod, /timeoutMs: CALL_TIMEOUT_MS/);
  assert.match(mod, /attempt < maxAttempts && shouldRetry\(e, spent\)/, '最多重试 1 次');
  assert.match(mod, /onRetry\(\{ attempt, max: maxAttempts, error: e \}\)/, '重试有界面回调');
  assert.match(screen, /正在用同一模型重试/, '界面明说没换模型');
  assert.match(route, /aiLimited\(u\.id, 30\)/, '补答案限流放宽到 30 次/分');
  assert.match(route, /hasImage \? 180000 : 90000/, '纯文本超时 90 秒');
});
