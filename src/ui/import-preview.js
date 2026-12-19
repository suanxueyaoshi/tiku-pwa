// 通用导入预览：标题 + 统计 + 提醒 + 前几条样例；确认后回调。
import { esc } from './util.js';

export function showImportPreview({
  title = '导入预览', subtitle = '', stats = [], warnings = [], items = [],
  confirmText = '确认导入', onConfirm,
} = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(620px,94vw)">
    <div class="row" style="margin-bottom:8px"><b>${esc(title)}</b><span class="spacer"></span><button class="btn" data-x>取消</button></div>
    ${subtitle ? `<p style="font-size:var(--f-sm);color:var(--ink-2);margin:0 0 8px">${esc(subtitle)}</p>` : ''}
    ${stats.length ? `<div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">${stats.map((s) => `<span class="badge">${esc(s)}</span>`).join('')}</div>` : ''}
    ${warnings.length ? `<div class="lecture-health"><b>提醒</b><ul>${warnings.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${items.length ? `<div style="max-height:35vh;overflow:auto;font-size:var(--f-sm);color:var(--ink-2)"><ol>${items.map((x) => `<li>${esc(String(x).slice(0, 80))}</li>`).join('')}</ol></div>` : ''}
    <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px">
      <button class="btn" data-x>取消</button>
      <button class="btn btn-primary" data-ok>${esc(confirmText)}</button>
    </div>
  </div>`;
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', close));
  back.querySelector('[data-ok]').addEventListener('click', async () => {
    const btn = back.querySelector('[data-ok]');
    btn.disabled = true;
    try {
      await onConfirm?.();
      close();
    } catch {
      btn.disabled = false;
    }
  });
  document.body.appendChild(back);
  return { root: back, close };
}
