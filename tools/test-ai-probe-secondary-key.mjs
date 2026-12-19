#!/usr/bin/env node
// 测试：「测试连接」必须真验第二把 Key（非智谱厂商），此前只测识别+全局对话，
// 第二把填了/失效/放错都看不出来——用户填了 DeepSeek 却没有「通没通」的反馈。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

await test('服务端 probe 用第二把 Key 挨家探活，回传 secondary 状态', () => {
  const src = read('server/src/routes/ai.js');
  const probe = src.slice(src.indexOf("pathname === '/api/ai/probe'"), src.indexOf("pathname === '/api/ai/identify'"));
  assert.match(probe, /su\.secondaryApiKey/, '必须读第二把 Key');
  assert.match(probe, /IDENTIFY_PROBES\.map/, '必须挨家试各厂商');
  assert.match(probe, /Bearer ' \+ su\.secondaryApiKey/, '必须用第二把 Key 发请求');
  assert.match(probe, /secondary\.ok = true/, '认出来要标通');
  assert.match(probe, /secondary\.error = /, '不认要给中文原因');
  assert.match(probe, /secondary,/, '响应必须回传 secondary 字段');
});

await test('前端三档共用一次 probe 响应，不重复打三次', () => {
  const src = read('src/modules/ai/index.js');
  assert.match(src, /const probeP = proxy \? callJson\(server \+ '\/api\/ai\/probe'/, '三档共用的 probe Promise');
  const ocr = src.slice(src.indexOf('const probeOcr'), src.indexOf('const probeChat'));
  assert.ok(/r = await probeP/.test(ocr), 'OCR 档复用 probeP，不再单独 callJson probe');
});

await test('前端 probeSecondary 读 secondary，未配置中性、配了不通拉红', () => {
  const src = read('src/modules/ai/index.js');
  const sec = src.slice(src.indexOf('const probeSecondary'), src.indexOf('const [ocr, chat, secondary]'));
  assert.match(sec, /r\.data\?\.secondary/, '必须读服务端 secondary 字段');
  assert.match(sec, /!sec\.configured/, '未配置算中性');
  assert.match(sec, /sec\.ok/, '按 ok 判通断');
  assert.match(sec, /failResult/, '不通要红灯');
  assert.match(sec, /第二把 Key|第二格/, '红灯要有中文提示（第二格）');
  const all = src.slice(src.indexOf('const [ocr, chat, secondary]'), src.indexOf('const [ocr, chat, secondary]') + 400);
  assert.match(all, /secondary\.configured && !secondary\.ok/, '配了却不通用它拉红整体');
});

await test('设置页展示第二把 Key 这一档', () => {
  const src = read('src/screens/settings.js');
  assert.match(src, /\['第二把 Key', r\.secondary\]/, '结果行要显示第二把 Key');
  assert.match(src, /第二把 Key 未配置（可选/, '没配要给中性说明');
  assert.match(src, /检查识别 \/ 推理 \/ 第二把 Key/, '按钮文案要改，别只说检查识别');
});

async function test(name, fn) { await fn(); console.log('✓ ' + name); }
console.log('probe 第二把 Key 测试通过');
