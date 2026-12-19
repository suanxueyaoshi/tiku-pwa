// 识别层：云端整页 + 手动兜底、质量闸、缓存与统一入口的回归。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const {
  imageHash, engineQuality, arbitrate, readCache, writeCache, CACHE_KEY,
} = await import('../src/modules/importer/recognize.js');

const SRC = (p) => readFileSync(join(process.cwd(), 'src', ...p.split('/')), 'utf8');
const SERVER = (p) => readFileSync(join(process.cwd(), 'server', ...p.split('/')), 'utf8');

await test('识别层只保留云端 + 手动兜底，本地/PP 入口已退役', () => {
  const rec = SRC('modules/importer/recognize.js');
  const route = SRC('modules/importer/route.js');
  assert.ok(rec.includes('tryCloudPage'));
  assert.ok(rec.includes('recognizePage'));
  assert.ok(!rec.includes('tryOllamaPage'), '不应再有 Ollama 整页入口');
  assert.ok(!rec.includes('tryPpPage'), '不应再有 PP 整页入口');
  assert.ok(!route.includes('tryOllamaPage'), 'route 不应再有 Ollama 整页入口');
  assert.ok(!route.includes('tryPpPage'), 'route 不应再有 PP 整页入口');
  assert.ok(!existsSync('src/modules/importer/tier.js'), '档位模块应已删除');
  assert.ok(!existsSync('src/modules/llm/ollama.js'), 'Ollama 客户端应已删除');
});

await test('图片指纹稳定，且能区分不同页', () => {
  const a = 'data:image/png;base64,' + 'A'.repeat(5000);
  const b = 'data:image/png;base64,' + 'B'.repeat(5000);
  assert.equal(imageHash(a), imageHash(a));
  assert.notEqual(imageHash(a), imageHash(b));
  assert.ok(imageHash(a).startsWith(`${a.length.toString(36)}-`), '指纹带原图长度，避免不同大小图片碰撞');
});

const good = Array.from({ length: 12 }, (_, i) => `${i + 1}. 求函数 $f(x)=x^{2}+1$ 的导数，并详细说明理由。`).join('\n');
const bad = 'abc\ufffd';
const latexBad = Array.from({ length: 12 }, (_, i) => `${i + 1}. 计算 $\\mathbf{x}2/\\mathrm{a}2=1$ 的值并写出过程。`).join('\n');

await test('质量闸：好页高分、垃圾页低分、坏公式扣分', () => {
  const g = engineQuality(good);
  const b = engineQuality(bad);
  assert.ok(g.score >= 90, `好页应 ≥90，实际 ${g.score}`);
  assert.equal(g.split.sourceNos, 12);
  assert.equal(g.split.count, 12);
  assert.ok(b.score < 45 && b.level === 'poor', `垃圾页应低分，实际 ${b.score}`);
  assert.ok(engineQuality(latexBad).score < g.score - 10, '公式渲染大面积出问题要扣分');
});

await test('仲裁：单引擎直接采用，空结果给低质量', () => {
  const one = arbitrate([{ engine: 'cloud-vision', score: 90, text: 'text-cloud' }]);
  assert.equal(one.winner.engine, 'cloud-vision');
  assert.equal(one.lowQuality, false);
  const none = arbitrate([]);
  assert.equal(none.winner, null);
  assert.equal(none.lowQuality, true);
});

await test('按图哈希缓存：命中不重复计费，坏数据不会炸', () => {
  assert.equal(readCache('nope'), null);
  writeCache('h1', { text: '第一页', engine: 'cloud-vision', score: 92, ts: 1 });
  assert.equal(readCache('h1').text, '第一页');
  mem.set(CACHE_KEY, '{坏 json');
  assert.equal(readCache('h1'), null);
});

await test('统一入口接线：所有识别路径都走 recognizePage，失败原因不静默', () => {
  const route = SRC('modules/importer/route.js');
  for (const s of ['recognizePage', 'export async function tryCloudPage', 'ocrPageSmart', 'explainRecognitionFailure']) {
    assert.ok(route.includes(s), `route.js 缺 ${s}`);
  }
  const imp = SRC('modules/importer/index.js');
  for (const s of ['recognizePage(block', 'ocrImageBlocks', 'SOFT_PAGE_CAP = 20']) {
    assert.ok(imp.includes(s), `importer/index.js 缺 ${s}`);
  }
  const rec = SRC('modules/importer/recognize.js');
  for (const s of ['tryCloudPage', 'engineQuality', 'arbitrate', 'writeCache', 'recognizePage']) {
    assert.ok(rec.includes(s), `recognize.js 缺 ${s}`);
  }
  assert.ok(SERVER('src/routes/shared.js').includes('aiLimited(userId, limit = 10)'));
  const aiRoute = SERVER('src/routes/ai.js');
  assert.ok(aiRoute.includes('aiLimited(u.id, 30)'), 'OCR 通道要与 20 页批量导入兼容');
  assert.ok(aiRoute.includes('max_tokens: 8192'));
  assert.ok(SRC('modules/ai/index.js').includes('max_tokens: 8192'));
});
