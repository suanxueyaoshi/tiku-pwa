// 第二引擎对比：用 /api/ai/chat（已支持显式选模 + 图片）跑同一批页面图，
// 输出与 /api/ai/ocr-page 兼容的 ocr JSON，供 run-ocr.mjs --reuse --tag 打分。
//   node tools/eval/compare-engines.mjs 2025 glm-4.6v-flash g46v
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';

const YEAR = process.argv[2] || '2025';
const MODEL = process.argv[3] || 'glm-4.6v-flash';
const TAG = process.argv[4] || 'alt';
const BASE = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const HERE = `${BASE}/eval/regression/${YEAR}`;
const OUT = `${HERE}/ocr-${TAG}`;
mkdirSync(OUT, { recursive: true });
const pages = readdirSync(`${HERE}/pages`).filter((f) => new RegExp(`^${YEAR}-p\\d+\\.(png|jpg)$`).test(f)).sort();
const PROMPT = '请把这张试卷页上的全部文字按顺序读出来，数学公式用 LaTeX 并用 $ 包起来。不要解释。';

for (const file of pages) {
  const ext = file.match(/\.(png|jpg)$/i)?.[1] ?? 'png';
  const dataUrl = `data:image/${ext === 'jpg' ? 'jpeg' : 'png'};base64,` + Buffer.from(readFileSync(`${HERE}/pages/${file}`)).toString('base64');
  const t0 = Date.now();
  let j, r;
  try {
    r = await fetch('http://127.0.0.1:8787/api/ai/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelId: MODEL, messages: [{ role: 'user', content: [
        { type: 'text', text: PROMPT },
        { type: 'image_url', image_url: { url: dataUrl } },
      ] }] }),
      signal: AbortSignal.timeout(200000),
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    j = { ok: false, error: 'fetch_failed:' + e.message };
    r = null;
  }
  const content = j?.choices?.[0]?.message?.content;
  const text = Array.isArray(content) ? content.map((x) => x?.text ?? '').join('\n') : String(content ?? '');
  const out = { ok: Boolean(j?.ok ?? (r?.ok && text)), model: j.model || MODEL,
    text, error: j.error || '', detail: j.detail || '', requestedModel: j.requestedModel || '',
    _httpStatus: r?.status ?? 0, _measuredMs: Date.now() - t0 };
  const name = file.replace(/\.(png|jpg)$/i, '');
  writeFileSync(`${OUT}/${name}.json`, JSON.stringify(out, null, 2), 'utf8');
  console.log(file, out.ok ? `OK ${text.length}字 ${out._measuredMs}ms 实际模型=${out.model}` : `FAIL http=${out._httpStatus} ${out.error} ${out.detail}`.slice(0, 200));
  await new Promise((res) => setTimeout(res, 2500));
}
console.log('输出:', OUT);
