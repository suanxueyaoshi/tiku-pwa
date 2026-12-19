import { readFileSync } from 'node:fs';
const page = process.argv[2] || 'p012';
const img = readFileSync(`PP公式测试/整页测试/${page}/page_left.png`).toString('base64');
const t0 = Date.now();
const res = await fetch('http://127.0.0.1:8767/completion', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    prompt: 'OCR:',
    image_data: [img],
    n_predict: 2000,
    temperature: 0,
    cache_prompt: false,
  }),
});
const data = await res.json();
console.log('status', res.status, 'time', ((Date.now() - t0) / 1000).toFixed(1));
if (!res.ok) { console.log(data); process.exit(1); }
const text = String(data.content ?? '');
console.log('chars', text.length);
console.log(text.slice(0, 1200));
