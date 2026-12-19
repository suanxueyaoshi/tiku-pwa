// 上传人：我的题目反馈
import * as bank from '../../modules/bank/index.js';
import { toastError } from '../../ui/action.js';
import { toast } from '../../modules/shell/index.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { openPreview } from './preview.js';

export async function openMyFeedback({ modal, refresh, userId, onEdit }) {
  const m = modal('<div class="card" style="width:min(860px,96vw)"><div class="row"><b>我的题目反馈</b><span class="spacer"></span><button class="btn" data-close>关闭</button></div><div data-list style="margin-top:10px">读取中…</div></div>');
  const host = m.root.querySelector('[data-list]');
  async function paint() {
    const rows = await bank.listMyFeedback();
    host.innerHTML = rows.length ? `<div style="display:grid;gap:8px">${rows.map((f) => `<div class="card" style="padding:10px 12px;margin:0">
      <div class="row" style="gap:6px"><span class="badge">${esc(f.type || 'better')}</span><span class="hint">${esc(f.fromName)} 反馈</span><span class="spacer"></span><span class="hint">${new Date(f.createdAt ?? Date.now()).toLocaleString('zh-CN')}</span></div>
      <div style="margin:6px 0;line-height:1.7">${esc(String(f.questionStem ?? '').slice(0, 180))}</div>
      <div class="hint" style="white-space:pre-wrap">${esc(f.note || '（无说明）')}</div>
      <div class="row" style="gap:6px;margin-top:8px"><button class="btn btn-xs" data-view="${esc(f.questionId)}">查看题目</button><button class="btn btn-xs" data-ignore="${esc(f.id)}">忽略</button></div>
    </div>`).join('')}</div>` : '<p class="hint">还没有关于你题目的反馈。</p>';
    host.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', async () => {
      const q = await bank.get(b.dataset.view).catch(() => null);
      if (q) openPreview({ q, cartIds: [], mine: true, modal, refresh, onEdit: () => onEdit?.(q) });
    }));
    host.querySelectorAll('[data-ignore]').forEach((b) => b.addEventListener('click', async () => {
      try { await bank.ignoreMyFeedback(b.dataset.ignore); toast('已忽略'); await paint(); await refresh(); }
      catch (e) { toastError(e); }
    }));
  }
  await paint();
  return m;
}
