#!/usr/bin/env node
// 测试：代理模式「检查识别是否可用」必须真验 OCR 通道的 Key，不能拿对话 Key 冒充绿灯。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

await test('服务端 probe 用 OCR 通道自己的 Key 探活，回传 ocrKeyOk', () => {
  const src = read('server/src/routes/ai.js');
  const probe = src.slice(src.indexOf("pathname === '/api/ai/probe'"), src.indexOf("pathname === '/api/ai/identify'"));
  assert.match(probe, /resolveAi\(u,\s*'ocr'\)/, 'probe 必须解析 OCR 通道');
  assert.match(probe, /authorization:\s*'Bearer '\s*\+\s*ocr\.key/, '必须用 OCR 自己的 Key 发请求，不能用对话 Key');
  assert.match(probe, /ocrKeyOk/, '响应必须带 ocrKeyOk 字段');
  assert.match(probe, /ocr\.baseUrl/, '必须打 OCR 厂商的地址');
  assert.match(probe, /401|403/, '要区分 Key 无效(401/403)');
  assert.match(probe, /识别 Key 无效或放错位置/, '要有中文原因：放错位置');
});

await test('前端 testConnection 读 ocrKeyOk，false 报红灯不冒充绿灯', () => {
  const src = read('src/modules/ai/index.js');
  const p = src.slice(src.indexOf('const probeOcr'), src.indexOf('const probeChat'));
  const proxyBranch = p.slice(p.indexOf('if (proxy)'), p.indexOf('} else if (isGlmOcr'));
  assert.match(proxyBranch, /r\.data\.ocrKeyOk === false/, '必须判断 ocrKeyOk===false');
  assert.match(proxyBranch, /failResult/, 'ocrKeyOk=false 要走 failResult 红灯');
  assert.match(proxyBranch, /识别 Key 无效|识别用的 Key/, '红灯要有中文提示');
  assert.match(proxyBranch, /主 Key|第二格|贴/, '红灯要告诉用户怎么修（KEY 槽位）');
  // 不能只看 status===200 就绿灯
  assert.ok(!/if \(r\.status === 200 && r\.data\.ok\) return okResult/.test(proxyBranch), '不能再无条件绿灯');
});

await test('不破坏原探活：chat 仍用原通道验证', () => {
  const src = read('server/src/routes/ai.js');
  const probe = src.slice(src.indexOf("pathname === '/api/ai/probe'"), src.indexOf("pathname === '/api/ai/identify'"));
  assert.match(probe, /resolveAi\(u,\s*'chat'\)/, '对话通道探活仍在');
  assert.match(probe, /if \(!r\.ok\) return json\(res, 502, aiUpstreamError\(r, data, 'probe'\)\)/, '对话 Key 无效仍 502');
});

async function test(name, fn) { await fn(); console.log('✓ ' + name); }
console.log('probe OCR Key 测试通过');
