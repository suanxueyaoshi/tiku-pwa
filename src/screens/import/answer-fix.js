// 答案匹配人工修正：没对上/重号的答案，手动选到某道待校对题。
import { esc } from '../../ui/util.js';

export function openAnswerFix({ pairs = [], pending = [], result, onApply } = {}) {
  const badNos = new Set([...(result?.unmatched ?? []), ...((result?.ambiguous ?? []).map((x) => x.no))]);
  const norm = (x) => String(x ?? '').replace(/[^\d]/g, '');
  const rows = pairs.filter((p) => badNos.has(norm(p.no)) || badNos.has(String(p.no)));
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(820px,96vw)">
    <div class="row" style="margin-bottom:8px"><b>答案匹配修正</b><span class="badge">${rows.length} 条需要确认</span><span class="spacer"></span><button class="btn" data-x>取消</button></div>
    <p class="hint" style="margin:0 0 10px">左边是没对上/重号的答案，右边选它属于哪道待校对题。选好点“应用”。</p>
    <div style="display:flex;flex-direction:column;gap:6px;max-height:58vh;overflow:auto">
      ${rows.map((p, i) => `<div class="row" style="gap:8px;padding:7px 0;border-bottom:1px solid var(--line-soft);align-items:center">
        <span class="mono" style="width:42px">${esc(String(p.no))}</span>
        <input data-ans="${i}" value="${esc(String(p.answer))}" style="width:120px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit">
        <span class="badge ${(p.confidence ?? 100) < 70 ? 'warn' : 'ok'}">${p.confidence ?? '—'}</span>
        <span style="color:var(--ink-3);font-size:var(--f-xs)">→</span>
        <select data-pick="${i}" style="flex:1;padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit">
          <option value="">（不匹配，留空）</option>
          ${pending.map((d) => `<option value="${esc(d.id)}" ${norm(d.no) === norm(p.no) && norm(p.no) ? 'selected' : ''}>${esc(`第 ${d.no ?? '?'} 题 · ${String(d.stem ?? '').slice(0, 55)}`)}</option>`).join('')}
        </select>
      </div>`).join('') || '<p class="hint">没有需要修正的答案。</p>'}
    </div>
    <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px">
      <button class="btn" data-x>取消</button>
      <button class="btn btn-primary" data-ok ${rows.length ? '' : 'disabled'}>应用手动匹配</button>
    </div>
  </div>`;
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', close));
  back.querySelector('[data-ok]').addEventListener('click', async () => {
    const picked = [];
    back.querySelectorAll('[data-pick]').forEach((sel, i) => {
      if (!sel.value) return;
      const ans = back.querySelector(`[data-ans="${i}"]`)?.value?.trim() ?? '';
      if (ans) picked.push({ draftId: sel.value, answer: ans });
    });
    if (!picked.length) { close(); return; }
    const btn = back.querySelector('[data-ok]');
    btn.disabled = true;
    try {
      await onApply?.(picked);
      close();
    } catch {
      btn.disabled = false;
    }
  });
  document.body.appendChild(back);
}
