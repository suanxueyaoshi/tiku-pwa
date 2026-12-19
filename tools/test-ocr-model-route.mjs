import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\nOCR 显式模型 / 双引擎接线\n');

test('服务端 ocr-page 接受白名单 modelId 并传给 resolveAi', () => {
  const s = read('server/src/routes/ai.js');
  assert.match(s, /wantedModel/);
  assert.match(s, /resolveAi\(u, 'ocr', wantedModel\)/);
});

test('前端 ocrPage 请求带着 modelId', () => {
  const s = read('src/modules/ai/index.js');
  assert.match(s, /modelId = ''/);
  assert.match(s, /\.\.\.\(modelId \? \{ modelId \} : \{\}\)/);
});

test('低置信页才加跑第二引擎，且失败不覆盖第一结果', () => {
  const s = read('src/modules/importer/recognize.js');
  assert.match(s, /SECOND_ENGINE_BELOW/);
  assert.match(s, /paddleocr-vl/);
  assert.match(s, /if \(secondResult\.result\) candidates\.push/);
});

console.log(`\n通过 ${passed} 项\n`);
