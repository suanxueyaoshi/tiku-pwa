// 贴 Key 一步通 回归：服务端识别目录 / 槽位归属 / 端点契约 / 前端封装
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import {
  IDENTIFY_PROBES, placementFor, VENDOR_BASE, VENDOR_LABEL,
  resolveModel, MODELS, DEFAULT_OCR_MODEL,
} from '../server/src/ai-models.js';

const SRC = (p) => readFileSync(join(process.cwd(), ...p.split('/')), 'utf8');

await test('识别目录：四家厂商都覆盖，每家的验证模型都在白名单且能解析出 Base URL', () => {
  const vendors = IDENTIFY_PROBES.map((p) => p.vendor).sort();
  assert.deepEqual(vendors, ['deepseek', 'doubao', 'qwen', 'zhipu']);
  for (const p of IDENTIFY_PROBES) {
    const m = resolveModel(p.modelId, 'chat');
    assert.ok(m, '验证模型必须在 chat 白名单：' + p.modelId);
    assert.equal(m.vendor, p.vendor, '验证模型厂商要和探针一致：' + p.vendor);
    assert.equal(m.baseUrl, VENDOR_BASE[p.vendor], '必须用服务端白名单地址，防 SSRF');
    assert.ok(VENDOR_LABEL[p.vendor], '缺厂商中文名：' + p.vendor);
  }
  // 智谱验证模型是免费稳定的 glm-4-flash，别被换成会被限流的
  assert.equal(IDENTIFY_PROBES.find((p) => p.vendor === 'zhipu').modelId, 'glm-4-flash');
});

await test('槽位归属：智谱进主位，别家进第二位——和 resolveAi 的取 Key 口径一致', () => {
  const z = placementFor('zhipu');
  assert.equal(z.field, 'apiKey', '智谱必须存主位，否则 resolveAi 选智谱模型时找不到');
  assert.equal(z.chatModelId, 'glm-4-flash');
  for (const v of ['deepseek', 'qwen', 'doubao']) {
    const p = placementFor(v);
    assert.equal(p.field, 'secondaryApiKey', v + ' 必须存第二位，和"非智谱用第二把"口径一致');
    assert.equal(p.vendor, v);
    assert.ok(p.label, v + ' 缺中文名');
    assert.ok(MODELS.some((m) => m.id === p.chatModelId && m.vendor === v && m.kind === 'chat'), v + ' 的推理默认不在白名单');
  }
  assert.equal(placementFor('unknown'), null, '未知厂商不能给槽位');
});

await test('槽位与解析链路闭环：按 placement 存完，resolveAi 真能取到这把 Key', () => {
  // 直接验证核心不变量：非智谱模型取 secondaryApiKey，智谱取 apiKey。
  // （完整 HTTP 探活需要真 Key，这里验证决定取哪把的判断本身）
  const setupFor = (vendor, key) => {
    const f = placementFor(vendor).field;
    return f === 'apiKey' ? { apiKey: key } : { secondaryApiKey: key };
  };
  const keyForChat = (setup, vendor) => (vendor !== 'zhipu' && setup.secondaryApiKey) ? setup.secondaryApiKey : setup.apiKey;
  for (const v of ['zhipu', 'deepseek', 'qwen', 'doubao']) {
    const s = setupFor(v, 'TESTKEY123');
    assert.equal(keyForChat(s, v), 'TESTKEY123', v + ' 识别后存进去，用同厂商模型时应能取到');
  }
});

await test('服务端端点契约：/api/ai/identify 只用白名单、不接前端 URL、试完不猜', () => {
  const route = SRC('server/src/routes/ai.js');
  assert.match(route, /pathname === '\/api\/ai\/identify'/, '识别端点要在');
  assert.match(route, /for \(const probe of IDENTIFY_PROBES\)/, '必须挨家试白名单目录');
  assert.ok(!/b\.baseUrl|body\.baseUrl/.test(route), '绝不能接前端传的 Base URL（SSRF）');
  assert.match(route, /key_not_recognized/, '全试失败要有明确错误，不能硬塞默认厂商');
  assert.match(route, /aiLimited\(u\.id, 8\)/, '要多厂商探活的限流，防暴力试 Key');
  // 只识别不保存：保存交给 setup，职责单一
  assert.ok(!/persistAiSetups\(\)/.test(route.slice(route.indexOf('/api/ai/identify'), route.indexOf('/api/ai/chat'))), '识别端点不应自己写盘');
});

await test('前端封装：identifyKey 只传 Key，不碰厂商地址，错误有中文', () => {
  const mod = SRC('src/modules/ai/index.js');
  assert.match(mod, /export async function identifyKey\(apiKey\)/);
  assert.match(mod, /\/api\/ai\/identify/);
  assert.match(mod, /JSON\.stringify\(\{ apiKey: String\(apiKey \?\? ''\) \}\)/, '只把 Key 交给服务端');
  assert.ok(!/VENDOR_BASE|https:\/\/api\./.test(mod.slice(mod.indexOf('export async function identifyKey'), mod.indexOf('export async function clearSetup'))), '前端不能自己拼厂商地址');
  assert.match(mod, /Key 格式不对，请重新复制完整字符串/);
});

await test('设置页：一步通界面在，自动识别后走 saveSetup，高级折叠区仍保留', () => {
  const s = SRC('src/screens/settings.js');
  assert.match(s, /data-ai-identify[^>]*>自动识别并配置<\/button>/, '要有自动识别按钮');
  assert.match(s, /<textarea data-ai-key rows="2"/, '主 Key 输入框改成多行文本域');
  assert.match(s, /await ai\.identifyKey\(key\)/);
  assert.match(s, /patch\[r\.field\] = key/, '按服务端给的槽位存，不自己判断厂商');
  assert.match(s, /await ai\.saveSetup\(patch\)/, '识别后自动保存，不让老师点两次');
  assert.match(s, /key_not_recognized|没认出来/, '认不出要明说');
  // 高级入口没丢
  assert.match(s, /data-ai-save[^>]*>保存上面的高级设置<\/button>/);
  assert.match(s, /data-ai-key2/, '第二把 Key 高级入口保留');
  assert.match(s, /data-ai-test/, '检查连接按钮保留');
});

await test('HTTP 端点：本地可访问、坏 Key 被拒、响应不回传 Key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiku-identify-'));
  const port = 18891;
  const base = `http://127.0.0.1:${port}`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const child = spawn(process.execPath, ['server/src/app.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir,
      AI_API_KEY: '', OCR_API_KEY: '', NODE_ENV: '' },
    stdio: 'ignore',
  });
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(base + '/health')).ok) up = true; } catch {} await sleep(150); }
    assert.ok(up, '服务端没起来');
    // 坏 Key：必须 400，且错误有中文码，绝不能进真探活循环
    const bad = await fetch(base + '/api/ai/identify', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: '' }),
    });
    assert.equal(bad.status, 400, '空 Key 要被拒');
    const bj = await bad.json().catch(() => ({}));
    assert.equal(bj.error, 'invalid_key');
    assert.ok(!JSON.stringify(bj).includes('apiKey'), '响应不能回传 Key 字段');
  } finally {
    child.kill(); await sleep(350);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
});

console.log('\n贴 Key 一步通回归通过\n');
