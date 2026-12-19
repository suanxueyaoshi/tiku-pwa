#!/usr/bin/env node
// 用当前配置的智谱 KEY 探一批 OCR 模型，找出此刻能跑通的那个。
// KEY 从 ai-setup.json 读到内存，不打印。走上游直连（与产品同一套端点）。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const setup = JSON.parse(readFileSync('server/data/ai-setup.json', 'utf8'));
const key = setup['local-trial']?.apiKey || '';
if (!key) { console.error('没有智谱 KEY'); process.exit(1); }
const BASE = 'https://open.bigmodel.cn/api/paas/v4';
const img = resolve(process.argv[2] || 'PP公式测试/整页测试/p010/page_left.png');
const dataUrl = 'data:image/png;base64,' + readFileSync(img).toString('base64');

const CANDIDATES = [
  { id: 'glm-4.6v-flash', proto: 'chat' },
  { id: 'glm-4.1v-thinking-flash', proto: 'chat' },
  { id: 'glm-4v-flash', proto: 'chat' },
  { id: 'glm-ocr', proto: 'layout' },
];

async function probe(m) {
  const t0 = Date.now();
  const ctrl = AbortSignal.timeout(90000);
  try {
    let r, text = '';
    if (m.proto === 'layout') {
      r = await fetch(BASE + '/layout_parsing', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: m.id, file: dataUrl }), signal: ctrl,
      });
      const d = await r.json().catch(() => ({}));
      text = Array.isArray(d.md_results) ? d.md_results.join('\n') : String(d.md_results ?? '');
      if (!r.ok) return { id: m.id, status: r.status, err: String(d?.error?.message || '').slice(0, 80), ms: Date.now() - t0 };
    } else {
      r = await fetch(BASE + '/chat/completions', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: m.id, max_tokens: 8192, temperature: 0, messages: [{ role: 'user', content: [
          { type: 'text', text: '请把这张试卷页上的全部文字按顺序读出来，数学公式用 LaTeX 并用 $ 包起来。不要解释。' },
          { type: 'image_url', image_url: { url: dataUrl } },
        ] }] }), signal: ctrl,
      });
      const d = await r.json().catch(() => ({}));
      text = String(d?.choices?.[0]?.message?.content ?? '');
      if (!r.ok) return { id: m.id, status: r.status, err: String(d?.error?.message || '').slice(0, 80), ms: Date.now() - t0 };
    }
    return { id: m.id, status: r.status, ms: Date.now() - t0, chars: text.length, sample: text.slice(0, 60).replace(/\n/g, ' ') };
  } catch (e) {
    return { id: m.id, status: 'ERR', err: String(e.message || e).slice(0, 80), ms: Date.now() - t0 };
  }
}

console.log('探测图片:', img);
console.log('─'.repeat(80));
for (const m of CANDIDATES) {
  const r = await probe(m);
  if (r.err) console.log(`${r.id.padEnd(24)} ✗ HTTP${r.status} ${r.err}  (${r.ms}ms)`);
  else console.log(`${r.id.padEnd(24)} ✓ ${r.chars}字 (${r.ms}ms)  样本: ${r.sample}`);
}
