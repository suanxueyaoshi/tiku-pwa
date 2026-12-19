// 把 docs/25-验收勾选表-可打印.md 转成一张能直接打印的网页
// 用法：node tools/make-checklist.mjs
// 产出：_产出/验收勾选表.html（浏览器打开 → Ctrl+P 打印）
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const src = readFileSync('docs/25-验收勾选表-可打印.md', 'utf8').replace(/\r\n/g, '\n');
const lines = src.split('\n');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');

const out = [];
let inTable = false;
let rows = [];

function flushTable() {
  if (!rows.length) return;
  const head = rows[0];
  const body = rows.slice(2); // 第 0 行表头、第 1 行是 ---|---
  const cols = head.length;
  const widths = cols === 4 ? ['34px', 'auto', 'auto', '170px'] : ['auto'];
  out.push('<table>');
  out.push(`<colgroup>${widths.map((w) => `<col style="width:${w}">`).join('')}</colgroup>`);
  out.push(`<thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>`);
  out.push('<tbody>');
  for (const r of body) {
    out.push(`<tr>${r.map((c) => `<td>${inline(c).replace(/^☐$/, '<span class="box">☐</span>')}</td>`).join('')}</tr>`);
  }
  out.push('</tbody></table>');
  rows = [];
}

for (const line of lines) {
  const t = line.trim();
  if (t.startsWith('|')) {
    const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim());
    rows.push(cells);
    inTable = true;
    continue;
  }
  if (inTable) { flushTable(); inTable = false; }

  if (t.startsWith('# ')) out.push(`<h1>${inline(t.slice(2))}</h1>`);
  else if (t.startsWith('## ')) out.push(`<h2>${inline(t.slice(3))}</h2>`);
  else if (t.startsWith('> ')) out.push(`<p class="note">${inline(t.slice(2))}</p>`);
  else if (/^\d+\.\s/.test(t)) out.push(`<p class="step">${inline(t)}</p>`);
  else if (t === '---') out.push('<hr>');
  else if (t.startsWith('```')) { /* 跳过代码围栏，内容按原样输出 */ }
  else if (t) out.push(`<p>${inline(t)}</p>`);
}
if (inTable) flushTable();

const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>提库 · 验收勾选表</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  body { font-family: "Microsoft YaHei", system-ui, sans-serif; color: #111; font-size: 11pt; line-height: 1.6; margin: 0 auto; max-width: 190mm; }
  h1 { font-size: 18pt; text-align: center; margin: 0 0 6px; }
  h2 { font-size: 12.5pt; margin: 14px 0 6px; padding-left: 8px; border-left: 4px solid #172554; break-after: avoid; }
  p { margin: 4px 0; }
  .note { color: #444; font-size: 10pt; background: #f6f8fb; border: 1px solid #e3e8f0; border-radius: 6px; padding: 8px 10px; }
  .step { margin-left: 8px; }
  table { width: 100%; border-collapse: collapse; margin: 4px 0 10px; }
  th, td { border: 1px solid #c9d1de; padding: 5px 7px; vertical-align: top; font-size: 10pt; }
  th { background: #eef2f8; text-align: left; font-weight: 700; }
  td:first-child { text-align: center; }
  .box { font-size: 15pt; line-height: 1; }
  tr { break-inside: avoid; }
  code { background: #f2f4f8; border-radius: 3px; padding: 0 3px; font-size: 9.5pt; }
  hr { border: none; border-top: 1px dashed #ccc; margin: 10px 0; }
  @media print { .note { background: none; } }
</style></head>
<body>
${out.join('\n')}
</body></html>`;

mkdirSync('_产出', { recursive: true });
writeFileSync('_产出/验收勾选表.html', html, 'utf8');
console.log('已生成 _产出/验收勾选表.html');
console.log('行数：' + out.length + ' 段，表格 ' + (html.match(/<table>/g) ?? []).length + ' 张');
