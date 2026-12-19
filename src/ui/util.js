// 界面通用小工具：一处定义，全站共用。
// 为什么集中：这些函数以前在 20 多个文件里各抄一份，
// 改一次要改十几处（paintPager 就因为漏抄定义出过 ReferenceError）。

import { latexToPlain } from '../modules/compose/latex-plain.js';

/** 转义 HTML（防止题干里的 < > & " 破坏页面） */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** 下载二进制（Word 之类） */
export function download(bytes, fileName, mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 下载纯文本（.html / .txt） */
export function downloadText(text, fileName) {
  const mime = fileName.endsWith('.html') ? 'text/html;charset=utf-8' : 'text/plain;charset=utf-8';
  download(new TextEncoder().encode(text), fileName, mime);
}

/** 列表里的题干截断：不把 $...$ 切成半边 */
export function clipStem(text, max = 70) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const dollars = (cut.match(/\$/g) ?? []).length;
  if (dollars % 2 === 1) {
    const last = cut.lastIndexOf('$');
    return last > 10 ? `${s.slice(0, last)}…` : `${s.slice(0, max)}…`;
  }
  return `${cut}…`;
}

/**
 * 列表里的一行题干预览：先把 LaTeX 变成能读的字，再截断，最后转义。
 *
 * 不能像以前那样 `esc(stem.slice(0, 46))`：
 *   ① `$a=2$`、`x^{2}` 的源码直接露出来，老师看着就是乱码；
 *   ② 先截断会把 `$...$` 切成半边，留下一个孤立的 `$`（实测「最近待校对」四条里两条中招）。
 *
 * 这里刻意不走 KaTeX：窄栏一行预览用 Unicode（x²、√3、α、∈）就够，
 * 也避免把 MathML/HTML 塞进 nowrap + ellipsis 的容器里。
 */
export function previewStem(text, max = 60) {
  let src = String(text ?? '')
    .replace(/\[\[(?:IMG|TBL|PAGE):\d+\]\]/g, '')   // 机器占位符不给人看
    .replace(/\s+/g, ' ')
    .trim();
  if (!src) return '';
  // 填空横线先藏进哨兵：latexToPlain 会把 ___ 当下标拆成 _(_()) 那种乱码，
  // 等公式转完再还原成一条实线。
  const BLANK = '\u0001';
  src = src
    .replace(/_{2,}\([^()]*\)/g, BLANK)
    .replace(/_{\s*\\?\s*}/g, BLANK)
    .replace(/_{2,}/g, BLANK);
  const plain = latexToPlain(src).replace(/\s+/g, ' ').trim().replaceAll(BLANK, '____');
  return esc(plain.length > max ? `${plain.slice(0, max)}…` : plain);
}

/**
 * 分页条（题库、题库演示共用）。
 * @param {HTMLElement} host 放分页条的容器
 * @param {{total:number,page:number,pageSize:number,onPage:(p:number)=>void,onSize:(n:number)=>void,sizes?:number[]}} opt
 */
export function paintPager(host, { total, page, pageSize, onPage, onSize, sizes = [20, 50, 100] }) {
  if (!host) return;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const cur = Math.min(Math.max(0, page), pages - 1);
  if (!total) { host.innerHTML = ''; return; }

  const btn = (label, to, disabled, active) => `<button class="btn" data-page="${to}"
    ${disabled ? 'disabled' : ''}
    style="padding:4px 10px;${active ? 'background:var(--brand-soft);font-weight:700' : ''}">${label}</button>`;

  const from = Math.max(0, cur - 2);
  const to = Math.min(pages - 1, cur + 2);
  const nums = [];
  for (let i = from; i <= to; i++) nums.push(btn(String(i + 1), i, false, i === cur));

  host.innerHTML = `
    <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center;padding:10px 0 0">
      ${btn('上一页', cur - 1, cur === 0)}
      ${from > 0 ? btn('1', 0, false, false) + (from > 1 ? '<span style="color:var(--ink-3)">…</span>' : '') : ''}
      ${nums.join('')}
      ${to < pages - 1 ? (to < pages - 2 ? '<span style="color:var(--ink-3)">…</span>' : '') + btn(String(pages), pages - 1, false, false) : ''}
      ${btn('下一页', cur + 1, cur >= pages - 1)}
      <span class="spacer"></span>
      <span style="color:var(--ink-3);font-size:var(--f-sm)">第 ${cur + 1} / ${pages} 页，共 ${total} 题</span>
      <select data-page-size style="padding:4px 8px;border:1px solid var(--line);border-radius:8px;font:inherit">
        ${sizes.map((n) => `<option value="${n}" ${pageSize === n ? 'selected' : ''}>每页 ${n} 条</option>`).join('')}
      </select>
    </div>`;

  host.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => {
    const p = Number(b.dataset.page);
    if (!Number.isFinite(p) || p < 0 || p >= pages) return;
    onPage?.(p);
  }));
  host.querySelector('[data-page-size]')?.addEventListener('change', (e) => {
    onSize?.(Number(e.target.value) || pageSize);
  });
}

/** 金额显示：整数不带小数点 */
export function num(v, digits = 1) {
  const n = Number(v ?? 0);
  return Number.isInteger(n) ? String(n) : n.toFixed(digits);
}

/** 时间显示（中文，短） */
export function when(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
