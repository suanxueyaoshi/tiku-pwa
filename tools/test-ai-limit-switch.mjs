// 「限流换模型弹框」回归：识别限流错误 / 挑备选 / 文案说清同意才换 / 局部配置补丁
// 用户铁律：遇上限流弹框问老师是否同意切换，按实际点击决定切不切；绝不静默换模型。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { isLimitError, pickAltModel, buildSwitchPrompt, buildSwitchPatch, modelLabel, runLimitSwitch } from '../src/modules/ai/limit-switch.js';
import { modelsFor } from '../src/modules/ai/catalog.js';

const read = (p) => readFileSync(p, 'utf8');

await test('isLimitError：限流/额度类认，Key 失效/本机限流/模型不符不认', () => {
  for (const c of ['model_busy', 'ai_quota', 'ocr_quota', 'probe_quota']) {
    assert.equal(isLimitError(c), true, c + ' 应判为限流');
  }
  for (const c of ['ai_key_invalid', 'ocr_key_invalid', 'model_key_invalid',
    'ai_rate_limited', 'need_vendor_key', 'E_MODEL_MISMATCH', 'ai_not_configured', '', 'ai_timeout']) {
    assert.equal(isLimitError(c), false, c + ' 不该弹框换模型');
  }
});

await test('pickAltModel：同 kind、同厂商优先、跳过失败模型、备选都在白名单里', () => {
  // OCR：失败的是免费 4.6v → 推 glm-ocr；失败的是 glm-ocr → 退免费 4.6v
  const o1 = pickAltModel({ kind: 'ocr', failedId: 'glm-4.6v-flash' });
  assert.equal(o1.id, 'glm-ocr');
  assert.match(o1.note, /0\.001/);
  const o2 = pickAltModel({ kind: 'ocr', failedId: 'glm-ocr' });
  assert.equal(o2.id, 'glm-4.6v-flash');
  // chat：失败的是付费 deepseek-flash → 优先免费稳定的 glm-4-flash
  const c1 = pickAltModel({ kind: 'chat', failedId: 'deepseek-flash' });
  assert.equal(c1.id, 'glm-4-flash');
  assert.ok(modelsFor('chat').some((m) => m.id === c1.id), '备选必须在 chat 白名单');
  // 失败的是默认 glm-4-flash → 换下一个免费的 glm-4.7-flash
  const c2 = pickAltModel({ kind: 'chat', failedId: 'glm-4-flash' });
  assert.equal(c2.id, 'glm-4.7-flash');
  // 所有备选都不能等于失败模型
  assert.notEqual(o1.id, 'glm-4.6v-flash');
  assert.notEqual(c1.id, 'deepseek-flash');
});

await test('buildSwitchPrompt：说清切到谁、按实际点击决定、付费如实标注', () => {
  const alt = { id: 'glm-ocr', label: '智谱 · GLM-OCR', note: '约 0.001 元/页' };
  const p = buildSwitchPrompt({ kind: 'ocr', currentId: 'glm-4.6v-flash', alt, error: 'ocr_quota' });
  assert.match(p.message, /访问量过大|额度不足/);
  assert.match(p.message, /智谱 · GLM-OCR/);
  assert.match(p.message, /0\.001 元\/页/, '付费必须写进文案，不能瞒着老师');
  assert.match(p.message, /只有你点「同意切换」才会换/, '必须讲清按点击决定');
  assert.equal(p.okText, '同意切换并重试');
  assert.equal(p.cancelText, '先不换');
  assert.match(modelLabel('glm-ocr'), /GLM-OCR/);
});

await test('buildSwitchPatch：按用途的请求只改那个用途，OCR 改识别位，其余配置不动', () => {
  assert.deepEqual(buildSwitchPatch({ kind: 'chat', task: 'answer', altId: 'glm-4-flash' }),
    { purposeModels: { answer: 'glm-4-flash' } });
  assert.deepEqual(buildSwitchPatch({ kind: 'chat', task: '', altId: 'glm-4.7-flash' }),
    { chatModelId: 'glm-4.7-flash' });
  assert.deepEqual(buildSwitchPatch({ kind: 'ocr', altId: 'glm-ocr' }),
    { ocrModelId: 'glm-ocr' });
});

await test('runLimitSwitch：点「同意」才改配置+用新模型重试，结果带切换标记', async () => {
  const calls = [];
  const fail = new Error('限流'); fail.code = 'model_busy';
  const alt = { id: 'glm-4-flash', label: '智谱 · GLM-4-Flash', note: '免费' };
  const result = await runLimitSwitch(
    { kind: 'chat', task: 'answer', currentId: 'deepseek-flash', alt, error: 'model_busy' },
    {
      ask: async (p) => { calls.push(['ask', p.okText]); return true; },
      save: async (patch) => { calls.push(['save', patch]); },
      retry: async (id) => { calls.push(['retry', id]); return { content: '答案', model: id }; },
    },
    fail,
  );
  assert.deepEqual(calls, [
    ['ask', '同意切换并重试'],
    ['save', { purposeModels: { answer: 'glm-4-flash' } }],
    ['retry', 'glm-4-flash'],
  ], '必须弹框→同意→改配置→重试，顺序与参数都要对');
  assert.equal(result.content, '答案');
  assert.equal(result.switchedFrom, 'deepseek-flash');
  assert.equal(result.switchedTo, 'glm-4-flash');
});

await test('runLimitSwitch：点「先不换」绝不改配置、不重试，原错打标记上抛', async () => {
  const calls = [];
  const fail = new Error('限流'); fail.code = 'ocr_quota';
  const alt = { id: 'glm-ocr', label: '智谱 · GLM-OCR', note: '约 0.001 元/页' };
  let thrown = null;
  try {
    await runLimitSwitch(
      { kind: 'ocr', currentId: 'glm-4.6v-flash', alt, error: 'ocr_quota' },
      {
        ask: async () => { calls.push('ask'); return false; },
        save: async () => { calls.push('save'); },
        retry: async () => { calls.push('retry'); return {}; },
      },
      fail,
    );
  } catch (e) { thrown = e; }
  assert.equal(thrown, fail, '要把原始错误原样抛出去');
  assert.equal(thrown.switchDeclined, true, '打拒绝标记让上层停止重试');
  assert.deepEqual(calls, ['ask'], '拒绝后绝不能 save / retry');
});

await test('runLimitSwitch：没有备选模型时直接抛原错，不弹框', async () => {
  const fail = new Error('限流');
  let asked = false;
  await assert.rejects(
    runLimitSwitch({ alt: null }, { ask: async () => { asked = true; return true; }, save: async () => {}, retry: async () => ({}) }, fail),
    (e) => e === fail,
  );
  assert.equal(asked, false);
});

await test('接入点：chatText/ocrPage 两个出口都接了弹框，且带防死循环标记', () => {
  const aiClient = read('src/modules/ai/index.js');
  assert.equal((aiClient.match(/export async function chatText\(/g) || []).length, 1, 'chatText 应只有一个导出包装');
  assert.equal((aiClient.match(/export async function ocrPage\(/g) || []).length, 1, 'ocrPage 应只有一个导出包装');
  assert.ok(aiClient.includes('chatTextOnce') && aiClient.includes('ocrPageOnce'), '原逻辑应改为私有 Once 函数');
  assert.ok(aiClient.includes('isLimitError'), '两个出口都要判限流');
  assert.ok(aiClient.includes('askConfirm'), '两个出口都要弹框');
  assert.ok(aiClient.includes('noSwitch'), '必须有防二次弹框/死循环的标记');
  assert.ok(aiClient.includes('switchDeclined'), '拒绝要有标记供上层停止重试');
  assert.ok(aiClient.includes('switchedTo'), '同意切换要有标记供上层放行一致性检查');
});

await test('补答案：认老师同意的切换、尊重拒绝、透传切换标记', () => {
  const src = read('src/modules/bank/answer-ai.js');
  assert.ok(src.includes('userApprovedSwitch'), '要认 r.switchedTo 是老师点头的切换');
  assert.ok(src.includes('switchDeclined'), '拒绝后不再同模型重试');
  assert.ok(src.includes('if (modelId && !userApprovedSwitch)'), '老师同意的切换要放行 E_MODEL_MISMATCH 检查');
  assert.ok(src.includes('switchedTo: r.switchedTo'), '切换标记要透传给界面提示');
});
