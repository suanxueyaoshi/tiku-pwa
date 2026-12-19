// 模型一致性：选了豆包却用 glm-4-flash 回答必须报错/提示，绝不静默换模型
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import { generateCandidate } from '../src/modules/bank/answer-ai.js';
import { chatText } from '../src/modules/ai/index.js';
import { humanError } from '../src/ui/errors.js';

const SRC = (p) => readFileSync(join(process.cwd(), ...p.split('/')), 'utf8');
const REPLY = '{"answer":"B","solution":"定义域为全体实数","confidence":0.9}';

function withFetch(response, fn) {
  const origLs = globalThis.localStorage, origFetch = globalThis.fetch;
  globalThis.localStorage = {
    getItem: () => JSON.stringify({ server: 'http://127.0.0.1:1', token: 'tok' }),
    setItem: () => {}, removeItem: () => {},
  };
  globalThis.fetch = response;
  return Promise.resolve().then(fn).finally(() => {
    globalThis.localStorage = origLs; globalThis.fetch = origFetch;
  });
}
const q = { subject: 'math', type: 'choice', stem: 'f(x)=x^2-1 定义域', options: ['A', 'B'], parts: [{}] };

await test('选了豆包却返回 glm-4-flash（旧服务端不回显）→ 报错，不生成候选', async () => {
  await withFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, content: REPLY, model: 'glm-4-flash' }) }), async () => {
    await assert.rejects(() => generateCandidate(q, 'doubao-seed'), (e) => {
      assert.equal(e.code, 'E_MODEL_MISMATCH');
      assert.match(e.message, /豆包/);
      assert.match(e.message, /重启服务端/);
      return true;
    });
  });
});

await test('选豆包且服务端如实回显 → 正常生成，模型信息一致', async () => {
  await withFetch(async () => ({ ok: true, status: 200, json: async () => ({
    ok: true, content: REPLY, model: 'doubao-seed-1-6', requestedModel: 'doubao-seed',
  }) }), async () => {
    const c = await generateCandidate(q, 'doubao-seed');
    assert.equal(c.model, 'doubao-seed-1-6');
    assert.equal(c.requestedModel, 'doubao-seed');
    assert.equal(c.answer, 'B');
  });
});

await test('服务端回显换了模型 → 报错，不拿别的模型答案冒充', async () => {
  await withFetch(async () => ({ ok: true, status: 200, json: async () => ({
    ok: true, content: REPLY, model: 'glm-4-flash', requestedModel: 'glm-4-flash',
  }) }), async () => {
    await assert.rejects(() => generateCandidate(q, 'doubao-seed'), (e) => {
      assert.equal(e.code, 'E_MODEL_MISMATCH');
      assert.match(e.message, /没用上/);
      return true;
    });
  });
});

await test('跟随设置页（未显式选模）遇限流降级 → 生成候选但带 fallback 标记', async () => {
  await withFetch(async () => ({ ok: true, status: 200, json: async () => ({
    ok: true, content: REPLY, model: 'glm-4-flash', requestedModel: 'glm-4.7-flash',
    fallback: { from: 'glm-4.7-flash', to: 'glm-4-flash', reason: 'rate_limited' },
  }) }), async () => {
    const c = await generateCandidate(q, '');
    assert.equal(c.fallback.reason, 'rate_limited');
    assert.equal(c.model, 'glm-4-flash');
  });
});

await test('chatText 把模型差异与错误细节透传给上层', async () => {
  await withFetch(async () => ({ ok: false, status: 503, json: async () => ({
    ok: false, error: 'need_vendor_key', vendorLabel: '豆包', requestedModel: 'doubao-seed',
  }) }), async () => {
    await assert.rejects(() => chatText([{ role: 'user', content: 'hi' }], { modelId: 'doubao-seed' }), (e) => {
      assert.equal(e.code, 'need_vendor_key');
      assert.equal(e.requestedModel, 'doubao-seed');
      assert.equal(e.vendorLabel, '豆包');
      return true;
    });
  });
});

await test('错误提示说中文：英文原文只留排查、不当提示，AI 码都有中文', async () => {
  // chatText 遇到带英文 detail 的错误：message 只带 code，英文塞进 e.detail
  await withFetch(async () => ({ ok: false, status: 401, json: async () => ({
    ok: false, error: 'ai_key_invalid', detail: 'The API key format is incorrect. Request id: 0x123',
  }) }), async () => {
    await assert.rejects(() => chatText([{ role: 'user', content: 'hi' }]), (e) => {
      assert.equal(e.message, 'ai_key_invalid', 'message 不能是英文原文');
      assert.match(e.detail, /API key format/, '英文只留作排查');
      return true;
    });
  });
  // 所有中文码 + 兜底：绝不返回英文
  for (const code of ['ai_key_invalid', 'model_key_invalid', 'model_busy', 'ai_quota', 'ai_http_500']) {
    const msg = humanError({ code });
    assert.doesNotMatch(msg, /[A-Za-z]{4,}/, `${code} 应翻成中文，实际: ${msg}`);
  }
});

await test('服务端：显式选模遇 401/403 返回精准中文码 model_key_invalid', () => {
  const route = SRC('server/src/routes/ai.js');
  assert.match(route, /if \(explicit && \(r\.status === 401 \|\| r\.status === 403\)\)/);
  assert.match(route, /error: 'model_key_invalid'/);
});

await test('服务端：显式选模时回传模型对照、限流不静默换、错误带 requestedModel', () => {
  const route = SRC('server/src/routes/ai.js');
  assert.match(route, /const requestedModel = wanted \|\| picked\.id/);
  // 429 分支改成块（要区分「你手选」和「这类任务配的」），但绝不允许静默换模型
  assert.match(route, /if \(explicit\) \{/);
  assert.match(route, /error: 'model_busy'/);
  assert.match(route, /没有换成别的模型/);
  assert.match(route, /fallback = \{ from: usedModel, to: FALLBACK_CHAT_MODEL/);
  assert.match(route, /model: usedModel[\s\S]{0,30}requestedModel/);
  assert.match(route, /need_vendor_key'.*vendorLabel: picked\.vendorLabel, requestedModel/);
});

await test('前端：状态行标注实际模型 + 限流换模型提示，错误码有中文', () => {
  const screen = SRC('src/screens/answer-fill.js');
  const errors = SRC('src/ui/errors.js');
  const ai = SRC('src/modules/ai/index.js');
  // 2026-11-18：候选对照卡删掉，这段文案从卡片挪到状态行，措辞同步改成「所选模型限流，实际」
  assert.match(screen, /所选模型限流，实际/);
  assert.match(screen, /aiState\.textContent = metaText/);
  assert.match(screen, /cand\.fallback \? '你选的模型被限流，已换模型作答，请核对'/);
  assert.match(ai, /e\.requestedModel = String\(j\.requestedModel/);
  for (const code of ['E_MODEL_MISMATCH', 'need_vendor_key', 'model_busy', 'ai_not_configured']) {
    assert.match(errors, new RegExp(code + ':'), `错误码 ${code} 需要汉化`);
  }
});
