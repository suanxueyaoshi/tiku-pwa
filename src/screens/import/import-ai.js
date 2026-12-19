// 录题页 · 就地「材料直接变题」
// 把原先锁在 AI 助理工作台的材料变题搬到录题页：粘一段题，就地预览切几道，确认后送「待校对」。
// 铁律：走产品既有的切题 / 草稿管线（splitPaper + createDrafts），不另造切题器；答案读不到就留空，绝不替老师写答案。
import * as studio from '../../modules/assistant/studio/index.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { withStateProgress } from '../../ui/progress.js';

const h = (s) => esc(String(s ?? ''));

export function importAiHtml() {
  return `<div class="import-ai" data-import-ai style="border:1px solid #c7dbff;background:#f8fbff;border-radius:10px;padding:10px 12px;margin:0 0 12px">
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:6px">
      <b style="color:var(--brand,#2563eb)">✦ 材料直接变题</b>
      <span class="tag tag-local" style="font-size:11px;padding:1px 7px;border-radius:6px;background:#eefcf9;color:#0f766e;border:1px solid #a9e5da;white-space:nowrap">本地切题 · 不用联网</span>
      <span class="hint">和下方「切题并生成草稿」二选一即可，结果一样进「待校对」</span>
      <span class="spacer"></span>
      <button class="btn btn-xs" data-iai-preview>先预览切几道</button>
      <button class="btn btn-primary btn-xs" data-iai-go>切成题目草稿</button>
    </div>
    <div class="hint" data-iai-state></div>
    <div data-iai-out style="margin-top:8px"></div>
  </div>`;
}

/**
 * 绑定就地材料变题。
 * deps: { getText() -> string, getSubject() -> string, refreshStats(), goProof() }
 * 返回 { run } 供 pending 跳转后提示。
 */
export function bindImportAi(el, deps = {}) {
  const root = el.querySelector('[data-import-ai]');
  if (!root || root.dataset.bound === '1') return null;
  root.dataset.bound = '1';

  const out = root.querySelector('[data-iai-out]');
  const stateEl = root.querySelector('[data-iai-state]');
  const setState = withStateProgress(stateEl, (t) => { if (stateEl) stateEl.textContent = t || ''; });
  const text = () => String(deps.getText?.() ?? '').trim();
  const subject = () => deps.getSubject?.() || 'auto';

  function preview() {
    const raw = text();
    if (!raw) { deps.toast?.('先在下面粘贴一段题'); return; }
    const r = studio.previewText(raw, { subject: subject() });
    out.innerHTML = r.questions.length
      ? `<p class="hint">预览：切出 ${r.questions.length} 道（还没入库）</p>`
        + r.questions.slice(0, 8).map((q) => `<div style="padding:3px 0;font-size:13px"><b>${h(q.no)}.</b> ${h(q.stem)}${q.hasAnswer ? ' <span class="badge ok">带答案</span>' : ''}</div>`).join('')
        + (r.warnings?.length ? `<p class="hint">${h(r.warnings.slice(0, 3).join('；'))}</p>` : '')
      : `<p style="color:var(--bad);margin:0">${h(r.warnings.join('；') || '没切出题，检查题号是不是在行首')}</p>`;
  }

  async function go() {
    const raw = text();
    if (!raw) { deps.toast?.('先在下面粘贴一段题'); return; }
    setState('正在切题并生成草稿…');
    try {
      const r = await studio.fromText(raw, { subject: subject(), source: '录题页 · 材料直接变题' });
      const warn = (r.warnings ?? []).length ? `<br><span class="hint">${h(r.warnings.slice(0, 4).join('；'))}</span>` : '';
      out.innerHTML = `<div class="ai-studio-ok"><b>${h(r.title || '材料')}</b>：切出 ${h(r.created ?? r.parsed)} 道草稿${r.answered ? `，其中 ${r.answered} 道带回原卷答案` : ''}${warn}
        <br><span class="hint">${h(r.note ?? '')}</span></div>
        <div class="row" style="gap:8px;margin-top:8px"><button class="btn btn-primary btn-xs" data-iai-proof>去「待校对」逐题确认</button></div>`;
      setState(`已生成 ${r.created ?? r.parsed} 道草稿，进「待校对」`);
      await deps.refreshStats?.();
      deps.toast?.(`已切出 ${r.created ?? r.parsed} 道题，去待校对确认`, 4000);
      out.querySelector('[data-iai-proof]')?.addEventListener('click', () => deps.goProof?.());
    } catch (e) { setState(humanError(e)); }
  }

  root.querySelector('[data-iai-preview]')?.addEventListener('click', preview);
  root.querySelector('[data-iai-go]')?.addEventListener('click', go);
  return { preview, go };
}
