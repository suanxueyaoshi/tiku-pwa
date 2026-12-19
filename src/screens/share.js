// 分享：选一张卷子导出 JSON；对方导入后变成自己的卷子（文件分享，不上传）。
import * as share from '../modules/share/index.js';
import { toastError } from '../ui/action.js';
import * as compose from '../modules/compose/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { pageHeader, emptyState } from '../ui/kit.js';
import { humanError } from '../ui/errors.js';

export const meta = { id: 'share', title: '分享试卷', group: '备课', badge: '文件分享' };

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  let papers = [];
  try { papers = await compose.list(); } catch { papers = []; }

  el.innerHTML = pageHeader({
    title: '分享试卷',
    lede: '把一张卷子导出成文件，发给同事；对方导入后得到一份带题的副本。不上传服务器。',
  }) + `
    <div class="card">
      <h2>导出</h2>
      ${papers.length ? `
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <select data-paper style="min-width:260px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">
            ${papers.map((p) => `<option value="${esc(p.id)}">${esc(p.title)}（${(p.items ?? []).length} 题）</option>`).join('')}
          </select>
          <button class="btn btn-primary" data-export>导出分享包</button>
        </div>
      ` : emptyState({ title: '还没有卷子', desc: '先组一张卷，再回来导出。', action: '<button class="btn" data-go-compose>去组卷</button>' })}
      <span data-exp style="font-size:var(--f-sm);color:var(--ink-2)"></span>
    </div>

    <div class="card">
      <h2>导入别人分享的卷子</h2>
      <input type="file" accept=".json" data-file style="font-size:var(--f-sm)">
      <button class="btn btn-primary" data-import disabled style="margin-left:8px">导入到我的题库</button>
      <div data-out style="margin-top:12px"></div>
    </div>`;

  el.querySelector('[data-go-compose]')?.addEventListener('click', () => goScreen('compose'));

  let bytes = null;
  el.querySelector('[data-export]')?.addEventListener('click', async () => {
    try {
      const id = el.querySelector('[data-paper]')?.value;
      const r = await share.exportPaper(id);
      const blob = new Blob([r.bytes], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = r.fileName; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      el.querySelector('[data-exp]').textContent = `已导出：${r.pkg.questions.length} 题，${(r.bytes.length / 1024).toFixed(0)} KB`;
    } catch (e) { toastError(e); }
  });

  el.querySelector('[data-file]').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    bytes = f ? new Uint8Array(await f.arrayBuffer()) : null;
    el.querySelector('[data-import]').disabled = !bytes;
    el.querySelector('[data-out]').innerHTML = f ? `<span class="badge">已选 ${esc(f.name)}</span>` : '';
  });

  el.querySelector('[data-import]').addEventListener('click', async () => {
    if (!bytes) return;
    const btn = el.querySelector('[data-import]');
    btn.disabled = true; btn.textContent = '导入中…';
    try {
      const r = await share.importPaper(bytes);
      el.querySelector('[data-out]').innerHTML = `<div class="badge ok"><span class="dot ok"></span>已导入 ${esc(r.title)}</div><p style="font-size:var(--f-sm);margin:8px 0 0">新卷子 ${r.questions} 题，去「组卷/试卷」里看。</p>`;
      toast(`分享导入完成：${r.questions} 题`, 5000);
    } catch (e) {
      el.querySelector('[data-out]').innerHTML = `<span class="badge bad"><span class="dot bad"></span>${esc(humanError(e))}</span>`;
    } finally { btn.disabled = false; btn.textContent = '导入到我的题库'; }
  });
}
