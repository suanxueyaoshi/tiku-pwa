// AI 补答案（方案A）：候选只入草稿、人工确认才入库、本次模型走服务端白名单
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import { candidateModelOptions, parseCandidate, generateCandidate } from '../src/modules/bank/answer-ai.js';
import { chatText } from '../src/modules/ai/index.js';

const SRC = (p) => readFileSync(join(process.cwd(), ...p.split('/')), 'utf8');

await test('候选解析：剥围栏、截首尾文字、坏 JSON 不编答案、置信度收进 0~1', () => {
  const ok = parseCandidate('```json\n{"answer":"A. {1}","solution":"先解方程再取交集","confidence":0.91}\n```');
  assert.deepEqual(ok, { answer: 'A. {1}', solution: '先解方程再取交集', confidence: 0.91 });
  const wrapped = parseCandidate('好的：{"answer":"B","solution":"略","confidence":2} 希望有用');
  assert.equal(wrapped.answer, 'B');
  assert.equal(wrapped.confidence, 1, '超过 1 要夹住');
  assert.equal(parseCandidate('{"solution":"没答案"}'), null, '没有 answer 视为失败');
  assert.equal(parseCandidate('不是 JSON'), null);
  assert.equal(parseCandidate(''), null);
  assert.equal(parseCandidate('{"answer":"C","confidence":-5}').confidence, 0);
});

await test('本次模型下拉：只列 7 个推理白名单 id，不含 custom / 识别模型', () => {
  const opts = candidateModelOptions('deepseek-flash');
  assert.equal((opts.match(/<option /g) || []).length, 7);
  assert.match(opts, /value="deepseek-flash" selected/);
  assert.doesNotMatch(opts, /value="custom"/);
  assert.doesNotMatch(opts, /value="glm-ocr"/, '识别模型不能拿来补答案');
});

await test('chatText：传了 modelId 就发出去，不传就完全不出现这个字段', async () => {
  const store = new Map([['tiku.cloud.config', JSON.stringify({ server: 'http://127.0.0.1:1', token: 'tok' })]]);
  const origLs = globalThis.localStorage, origFetch = globalThis.fetch;
  let sent = null;
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.fetch = async (_url, opt) => {
    sent = JSON.parse(opt.body);
    return { ok: true, status: 200, json: async () => ({ ok: true, content: '{"answer":"A","solution":"解","confidence":0.9}', model: 'deepseek-flash' }) };
  };
  try {
    const r = await chatText([{ role: 'user', content: '回复' }], { modelId: 'deepseek-flash' });
    assert.equal(sent.modelId, 'deepseek-flash');
    assert.equal(r.model, 'deepseek-flash');
    await chatText([{ role: 'user', content: '回复' }]);
    assert.equal('modelId' in sent, false, '不传就不能带模型字段，老调用零影响');
  } finally {
    globalThis.localStorage = origLs; globalThis.fetch = origFetch;
  }
});

await test('generateCandidate：成功返回草稿（含实际模型），失败不编答案', async () => {
  const store = new Map([['tiku.cloud.config', JSON.stringify({ server: 'http://127.0.0.1:1', token: 'tok' })]]);
  const origLs = globalThis.localStorage, origFetch = globalThis.fetch;
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  let reply = '{"answer":"$x=2$","solution":"移项求解","confidence":0.86}';
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, content: reply, model: 'glm-4-flash' }) });
  try {
    const q = { subject: 'math', type: 'choice', stem: '解方程 2x=4', options: ['A. x=1', 'B. x=2'], parts: [{}] };
    const c = await generateCandidate(q, 'glm-4-flash');
    assert.equal(c.answer, '$x=2$');
    assert.equal(c.confidence, 0.86);
    assert.equal(c.model, 'glm-4-flash');
    reply = '模型说它不会';
    await assert.rejects(() => generateCandidate(q), (e) => e.code === 'E_BAD_CANDIDATE');
  } finally {
    globalThis.localStorage = origLs; globalThis.fetch = origFetch;
  }
});

await test('服务端：本次模型只认白名单 id，用途默认低于手选，老调用与 429 降级都不变', () => {
  const shared = SRC('server/src/routes/shared.js');
  const route = SRC('server/src/routes/ai.js');
  const models = SRC('server/src/ai-models.js');
  assert.match(shared, /function pickedModel\(setup, kind, modelId = '', task = ''\)/);
  assert.match(shared, /pickModelId\(setup, kind, modelId, task\)/, '裁定只走一个纯函数，优先级不会两处走偏');
  assert.match(models, /export function pickModelId/, '裁定必须是可单测的纯函数');
  // custom 只能来自已保存的设置；单次请求塞 'custom' 一律拒绝
  assert.match(shared, /if \(pick\.id === 'custom'\) return resolveCustom\(/);
  assert.match(route, /typeof b\.modelId === 'string' && b\.modelId\.length <= 80/);
  assert.match(route, /resolveAi\(u, 'chat', wanted, task\)/);
  assert.match(route, /if \(r\.status === 429 && picked\.vendor === 'zhipu'/, '限流降级保留');
});

await test('页面与入库：AI 只填草稿，唯一入库闸门记来源/模型/核实人', () => {
  const aiMod = SRC('src/modules/bank/answer-ai.js');
  const screen = SRC('src/screens/answer-fill.js');
  const bank = SRC('src/modules/bank/index.js');
  assert.doesNotMatch(aiMod, /await data\.put|bank\.applyAnswer/, 'AI 模块绝不写题库');
  assert.match(aiMod, /if \(!ai\.isReady\(\)\)/, '没接入就报错，不编答案');
  assert.match(screen, /data-ai-gen/);
  assert.match(screen, /AI 候选 · 未入库/);
  assert.match(screen, /source: meta \? 'ai-verified' : 'manual'/);
  assert.match(screen, /bank\.applyAnswer\(q\.id/, '入库只有这一个入口');
  assert.match(bank, /source === 'ai-verified'/);
  assert.match(bank, /answerReview/);
  assert.match(bank, /byName: me\.user\.name/);
  assert.match(bank, /model: String\(aiMeta\?\.model/);
});

await test('2026-11-18：AI 候选对照卡删掉，预览上位；限流/置信度信息挪到状态行不丢', () => {
  const screen = SRC('src/screens/answer-fill.js');
  assert.doesNotMatch(screen, /data-ai-draft/, '紫色 AI 候选对照卡要删干净');
  assert.doesNotMatch(screen, /候选只作对照/, '卡片里那句灰字也一起删掉');
  assert.doesNotMatch(screen, /data-d-meta|data-d-answer|data-d-solution/, '对照卡的三个内钩不能留');
  assert.match(screen, /实时预览/, '下面的实时预览区仍在，且不再被对照卡挤走');
  // 信息搬家：模型/置信度/重试/限流原来写在对照卡里，删卡后必须在状态行露出来
  assert.match(screen, /aiState\.textContent = metaText/, '模型与置信度要写进状态行');
  assert.match(screen, /所选模型限流，实际/, '限流降级提示要留在状态行');
  assert.match(screen, /自动重试/, '重试次数提示要留在状态行');
  assert.doesNotMatch(screen, /draft\.hidden/, '别留已删卡片的显隐操作');
});
