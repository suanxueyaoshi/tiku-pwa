// 「按用途配模型」回归：裁定优先级 / 用途清单两边一致 / 各调用点真的带上用途
// 铁律：显式选模 > 用途默认 > 全局默认；配了用途就不许静默换模型。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { AI_PURPOSES, PURPOSE_RECOMMEND, purposeModelOptions, sessionModelOptions, modelById } from '../src/modules/ai/catalog.js';
import { AI_PURPOSES as SERVER_PURPOSES, pickModelId, resolveModel } from '../server/src/ai-models.js';

const read = (p) => readFileSync(p, 'utf8');
const shared = read('server/src/routes/shared.js');
const aiRoute = read('server/src/routes/ai.js');
const settingsSrc = read('src/screens/settings.js');
const assistantSrc = read('src/screens/assistant.js');
const aiClient = read('src/modules/ai/index.js');

await test('用途清单：前端与服务端 id/顺序完全一致，且每个用途都有说明和推荐模型', () => {
  assert.deepEqual(AI_PURPOSES.map((p) => p.id), SERVER_PURPOSES.map((p) => p.id),
    '前端展示副本必须与服务端 AI_PURPOSES 同步');
  assert.deepEqual(AI_PURPOSES.map((p) => p.id), ['answer', 'assistant', 'advice', 'polish', 'reason', 'content', 'split', 'find']);
  for (const p of AI_PURPOSES) {
    assert.ok(p.label && p.note, '用途缺中文名或说明：' + p.id);
    const rec = modelById(PURPOSE_RECOMMEND[p.id]);
    assert.ok(rec, `用途 ${p.id} 的推荐模型不在目录里：${PURPOSE_RECOMMEND[p.id]}`);
    assert.equal(rec.kind, 'chat', '用途只能推荐推理层模型');
  }
});

await test('裁定优先级：显式选模 > 用途默认 > 全局默认，且用途只作用于推理层', () => {
  const setup = { chatModelId: 'glm-4-flash', purposeModels: { advice: 'glm-4.6' } };
  // 1) 用途命中
  const byPurpose = pickModelId(setup, 'chat', '', 'advice');
  assert.equal(byPurpose.id, 'glm-4.6');
  assert.equal(byPurpose.purposeApplied, 'advice');
  // 2) 本次显式选模覆盖用途
  const explicit = pickModelId(setup, 'chat', 'deepseek-chat', 'advice');
  assert.equal(explicit.id, 'deepseek-chat');
  assert.equal(explicit.purposeApplied, undefined, '显式选模时不能再标用途，否则会误判为「用途固定」');
  // 3) 用途没配 / 用途不认识 → 全局兜底，绝不因脏 task 换模型
  assert.equal(pickModelId({ chatModelId: 'deepseek-chat' }, 'chat', '', 'advice').id, 'deepseek-chat');
  assert.equal(pickModelId(setup, 'chat', '', 'no-such-task').id, 'glm-4-flash');
  assert.equal(pickModelId(setup, 'chat', '', '').id, 'glm-4-flash');
  // 4) 用途里塞了非法值（识别模型 / custom / 不存在）→ 回落全局，不报错也不换错
  assert.equal(pickModelId({ chatModelId: 'glm-4-flash', purposeModels: { advice: 'glm-ocr' } }, 'chat', '', 'advice').id, 'glm-4-flash');
  assert.equal(pickModelId({ chatModelId: 'glm-4-flash', purposeModels: { advice: 'custom' } }, 'chat', '', 'advice').id, 'glm-4-flash');
  assert.equal(pickModelId({ chatModelId: 'glm-4-flash', purposeModels: { advice: 'nope' } }, 'chat', '', 'advice').id, 'glm-4-flash');
  // 5) 识别层不看用途
  assert.equal(pickModelId({ ocrModelId: 'glm-ocr', purposeModels: { advice: 'glm-4.6' } }, 'ocr', '', 'advice').id, 'glm-ocr');
  // 6) 本次传了不存在的模型 → null（上层按 unknown_model 拒绝），不偷偷换成用途默认
  assert.equal(pickModelId(setup, 'chat', 'evil', 'advice'), null);
  assert.ok(resolveModel('glm-4.6', 'chat'));
});

await test('服务端：setup 存取用途配置，对话端点按 task 裁定并沿用「不许静默换模型」', () => {
  // setupStatus 必须回传用途映射，前端才能回填下拉
  assert.match(shared, /purposeModelMap/);
  assert.match(shared, /purposeModels: purposeModelMap\(s\)/);
  // 裁定只走一个纯函数，优先级改动不会两处走偏
  assert.match(shared, /pickModelId\(setup, kind, modelId, task\)/);
  assert.match(shared, /resolveAi\(u, kind, modelId = '', task = ''\)/);
  // setup 写入：只认白名单推理模型，空串 = 跟全局（删键）
  assert.match(aiRoute, /b\.purposeModels/);
  assert.match(aiRoute, /field: 'purposeModels\.' \+ p\.id/);
  assert.match(aiRoute, /delete purpose\[p\.id\]/);
  // 对话端点：task 必须过白名单再参与裁定，用途固定也算「老师明确选过」
  assert.match(aiRoute, /isPurpose\(b\.task\) \? String\(b\.task\) : ''/);
  assert.match(aiRoute, /resolveAi\(u, 'chat', wanted, task\)/);
  assert.match(aiRoute, /Boolean\(wanted\) \|\| Boolean\(picked\.purposeApplied\)/, '用途固定必须纳入不静默换模型的保护');
  assert.match(aiRoute, /purpose: picked\.purposeApplied/);
});

await test('前端：chatText 透传 task，四个调用点各自带上用途', () => {
  assert.match(aiClient, /task = ''/);
  assert.match(aiClient, /\.\.\.\(task \? \{ task \} : \{\}\)/);
  const sites = [
    ['src/modules/bank/answer-ai.js', /task: 'answer'/],
    ['src/modules/assistant/chat.js', /task: 'assistant'/],
    ['src/modules/assistant/advice.js', /task: 'advice'/],
    ['src/modules/assistant/studio/llm.js', /task = 'polish'/],
    // 第 3 批：讲评包错因走 reason、备课包文案走 content，两个新用途要真上调用点。
    ['src/modules/assistant/studio/review.js', /task: 'reason'/],
    ['src/modules/assistant/studio/prep.js', /task: 'content'/],
  ];
  for (const [file, re] of sites) assert.match(read(file), re, `${file} 没带用途标签`);
  // askText / askJson 都支持传入 task（默认 polish），且把 task 原样透传给 chatText
  const llm = read('src/modules/assistant/studio/llm.js');
  assert.equal((llm.match(/task = 'polish'/g) || []).length, 2, 'askJson / askText 各有一次默认用途');
  assert.match(llm, /ai\.chatText\(messages, \{ timeoutMs, task \}\)/, 'task 要透传，不能被写死 polish');
});

await test('界面：设置页有用途矩阵并能存取，助理页有会话级「本次模型」', () => {
  // 模板里按用途渲染下拉 + 载入回填 + 保存写回，三处都要在
  assert.ok(settingsSrc.includes('data-ai-purpose="${p.id}"'), '设置页缺用途下拉模板');
  assert.ok(settingsSrc.includes('[data-ai-purpose="${p.id}"]'), '设置页缺按用途的读/写选择器');
  assert.match(settingsSrc, /AI_PURPOSES\.map/);
  assert.match(settingsSrc, /st\.purposeModels\[p\.id\]/);
  assert.match(settingsSrc, /patch\.purposeModels\[p\.id\]/);
  // 助理：会话级下拉 + 发送时带上本会话选的模型
  assert.match(assistantSrc, /data-chat-model-pick/);
  assert.match(assistantSrc, /sessionModels\.get\(atId\) \|\| ''/);
  assert.match(assistantSrc, /sessionModelOptions\(''\)/);
  // 下拉选项：用途不含「自定义」，避免未校验模型名混进配置
  const purposeOpts = purposeModelOptions('');
  assert.match(purposeOpts, /value="" selected/);
  assert.ok(!purposeOpts.includes('value="custom"'), '用途下拉不能有自定义模型名');
  const sessOpts = sessionModelOptions('');
  assert.match(sessOpts, /跟设置页/);
  assert.ok(!sessOpts.includes('value="custom"'));
  // 13 个推理/识别模型仍是两边一致的白名单
  assert.equal(resolveModel('glm-4.6', 'chat').vendor, 'zhipu');
});
