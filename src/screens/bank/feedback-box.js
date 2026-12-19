// 管理员：待处理反馈
import * as bank from '../../modules/bank/index.js';
import { toastError } from '../../ui/action.js';
import { toast } from '../../modules/shell/index.js';
import { esc } from '../../ui/util.js';
import { askPrompt } from '../../ui/ask.js';
import { humanError } from '../../ui/errors.js';

export async function openFeedbackBox({ modal, refresh }) {
  const m = modal('<div class="card" style="width:min(900px,96vw)"><div class="row"><b>公共题库反馈箱</b><span class="spacer"></span><button class="btn" data-close>关闭</button></div><div data-list style="margin-top:10px">读取中…</div></div>');
  const host = m.root.querySelector('[data-list]');
  async function paint() {
    const rows = await bank.listFeedback();
    host.innerHTML = rows.length ? `<div style="display:grid;gap:8px">${rows.map((f) => `<div class="card" style="padding:10px 12px;margin:0">
      <div class="row" style="gap:6px"><span class="badge">${esc(f.type || 'better')}</span><span class="hint">${esc(f.fromName)} 反馈</span><span class="spacer"></span><span class="hint">${new Date(f.createdAt ?? Date.now()).toLocaleString('zh-CN')}</span></div>
      <div style="margin:6px 0;line-height:1.7">${esc(String(f.questionStem ?? '').slice(0, 180))}</div>
      <div class="hint" style="white-space:pre-wrap">${esc(f.note || '（无说明）')}</div>
      <div class="row" style="gap:6px;margin-top:8px"><button class="btn btn-xs" data-supersede="${esc(f.id)}" data-q="${esc(f.questionId)}">标记已被替代</button><button class="btn btn-xs" data-ignore="${esc(f.id)}">忽略</button></div>
    </div>`).join('')}</div>` : '<p class="hint">没有待处理反馈。</p>';
    host.querySelectorAll('[data-supersede]').forEach((b) => b.addEventListener('click', async () => {
      const nid = await askPrompt('输入替代它的新题号（旧题会从列表隐藏）', '');
      if (!nid) return;
      try { await bank.markSuperseded(b.dataset.q, String(nid).trim()); await bank.resolveFeedback(b.dataset.supersede); toast('已替代并处理'); await paint(); await refresh(); }
      catch (e) { toastError(e); }
    }));
    host.querySelectorAll('[data-ignore]').forEach((b) => b.addEventListener('click', async () => {
      try { await bank.resolveFeedback(b.dataset.ignore); toast('已忽略'); await paint(); }
      catch (e) { toastError(e); }
    }));
  }
  await paint();
  return m;
}
