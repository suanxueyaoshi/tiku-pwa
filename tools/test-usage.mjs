// AI 用量账本：本地记录、按 requestId 去重、服务端合并、预算、响应归一化。
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const usage = await import('../src/modules/usage/index.js');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\nAI 用量账本测试\n');

test('记录一条：token / 金额 / 功能 / 关联都在', () => {
  usage.clear();
  usage.record({
    id: 'req_1', at: '2026-11-19T01:00:00.000Z', feature: 'import', ref: 'page:p010',
    kind: 'ocr', model: 'glm-ocr', promptTokens: 4000, completionTokens: 1000,
    cachedTokens: 2000, costCNY: 0.0006, savedCNY: 0.00036, latencyMs: 1200, status: 'ok',
  });
  const rows = usage.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'req_1');
  assert.equal(rows[0].feature, 'import');
  assert.equal(rows[0].ref, 'page:p010');
  assert.equal(rows[0].totalTokens, 5000);
  assert.equal(rows[0].costCNY, 0.0006);
});

test('同一个 requestId 写两次只算一条', () => {
  usage.record({ id: 'req_1', feature: 'import', costCNY: 0.0006 });
  assert.equal(usage.list().length, 1);
});

test('服务端账本合并：同 id 去重，新 id 追加', () => {
  usage.merge([
    { id: 'req_1', at: '2026-11-19T01:00:00.000Z', feature: 'import', costCNY: 0.0006 },
    { id: 'req_2', at: '2026-11-19T01:01:00.000Z', feature: 'answer', costCNY: 0.002 },
  ]);
  assert.equal(usage.list().length, 2);
  assert.equal(usage.list().find((x) => x.id === 'req_2').feature, 'answer');
});

test('响应归一化：usage / requestId / costCNY 能落账', () => {
  usage.clear();
  usage.recordResponse({
    requestId: 'req_3', model: 'deepseek-flash', costCNY: 0.003, latencyMs: 1500,
    usage: {
      prompt_tokens: 800, completion_tokens: 400,
      prompt_tokens_details: { cached_tokens: 200 },
      completion_tokens_details: { reasoning_tokens: 100 },
    },
  }, { feature: 'answer', ref: 'question:q1', kind: 'chat' });
  const row = usage.list()[0];
  assert.equal(row.id, 'req_3');
  assert.equal(row.feature, 'answer');
  assert.equal(row.promptTokens, 800);
  assert.equal(row.completionTokens, 400);
  assert.equal(row.cachedTokens, 200);
  assert.equal(row.reasoningTokens, 100);
  assert.equal(row.costCNY, 0.003);
});

test('预算：默认 20 / 80，保存后读回；只提醒不硬停由页面保证', () => {
  usage.clear();
  assert.deepEqual(usage.budget(), { amount: 20, alertAt: 80 });
  usage.setBudget({ amount: 36, alertAt: 75 });
  assert.deepEqual(usage.budget(), { amount: 36, alertAt: 75 });
  usage.setBudget({ amount: 0, alertAt: 120 });
  assert.deepEqual(usage.budget(), { amount: 36, alertAt: 100 });
});

console.log(`\n通过 ${passed} 项\n`);
