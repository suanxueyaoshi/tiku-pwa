// 共享前查重提示：先改，或确认仍然共享
import { esc } from '../../ui/util.js';
import * as bank from '../../modules/bank/index.js';
import { openPreview } from './preview.js';

export function openShareCheck({ items, modal, onShare, onEdit }) {
  const total = items.length;
  const matches = items.reduce((n, x) => n + (x.check?.matches?.length ?? 0), 0);
  const rows = items.map(({ q, check }) => `<div class="card" style="padding:9px 11px;margin:0">
    <div class="row" style="gap:6px"><span class="badge ${check.level === 'duplicate' ? 'bad' : 'warn'}">${check.level === 'duplicate' ? '完全重复' : '相似'}</span><span class="hint">${esc(String(q.stem ?? '').slice(0, 70))}</span></div>
    ${(check.matches ?? []).slice(0, 3).map((m) => `<div class="row" style="margin-top:5px;gap:6px"><span style="font-size:var(--f-xs);color:var(--ink-2)">${m.score}% · ${esc(String(m.stem ?? '').slice(0, 70))}</span><button class="btn btn-xs" data-see-match="${esc(m.id)}">看</button></div>`).join('')}
  </div>`).join('');
  const m = modal(`<div class="modal" role="dialog" aria-modal="true">
    <div class="modal-head"><b>共享前检查</b><span class="badge warn">${total} 道有相似</span><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
    <div class="modal-body" style="max-height:55vh;overflow:auto">
      <p class="hint" style="margin:0 0 10px">公共题库里已有 ${matches} 道相似题。建议先修改，避免重复上传。</p>
      <div style="display:grid;gap:7px">${rows}</div>
    </div>
    <div class="modal-foot"><button class="btn" data-edit>修改并实时看</button><span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn btn-primary" data-force>仍然共享</button></div>
  </div>`);
  m.root.querySelectorAll('[data-see-match]').forEach((b) => b.addEventListener('click', async () => {
    const q = await bank.get(b.dataset.seeMatch).catch(() => null);
    if (q) openPreview({ q, cartIds: [], mine: false, modal, refresh: async () => {}, onEdit: null });
  }));
  m.root.querySelector('[data-edit]')?.addEventListener('click', () => { m.close(); onEdit?.(items[0].q); });
  m.root.querySelector('[data-force]')?.addEventListener('click', async () => {
    try { await onShare?.(); m.close(); } catch { /* 调用方提示 */ }
  });
  m.root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => m.close()));
  return m;
}
