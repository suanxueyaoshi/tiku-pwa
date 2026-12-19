// 公共题库去重：只做“找出来 + 自己的题可取消共享”，不删别人的题
import * as bank from '../../modules/bank/index.js';
import * as renderMod from '../../modules/render/index.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { toast } from '../../modules/shell/index.js';
import { confirmAction } from '../../ui/action.js';
import { askPrompt } from '../../ui/ask.js';
import { openPreview } from './preview.js';

function pairSide(q, mine) {
  return `<div style="flex:1;min-width:0">
    <div style="font-size:var(--f-xs);color:var(--ink-3)">${q.no ? `第 ${esc(String(q.no))} 题 · ` : ''}${q.ownerId === mine ? '我的共享' : '别人共享'}</div>
    <div data-preview="${esc(q.id)}" style="max-height:4.2em;overflow:hidden;line-height:1.6;cursor:pointer" title="点击预览">${renderMod.mathStr(q.stem)}</div>
    ${q.ownerId === mine ? `<div class="row" style="gap:6px;margin-top:3px">
      <button class="btn btn-xs" data-unshare="${esc(q.id)}">取消共享</button>
      <button class="btn btn-xs" data-del="${esc(q.id)}" style="color:var(--bad)">删除</button>
    </div>` : `<button class="btn btn-xs" data-feedback="${esc(q.id)}">反馈这题</button>`}
  </div>`;
}

function mySide(q) {
  return `<div style="flex:1;min-width:0">
    <div style="font-size:var(--f-xs);color:var(--ink-3)">${q.no ? `第 ${esc(String(q.no))} 题` : '我的题'}</div>
    <div style="max-height:4.2em;overflow:hidden;line-height:1.6">${renderMod.mathStr(q.stem)}</div>
    <button class="btn btn-xs" data-del="${esc(q.id)}" style="margin-top:3px;color:var(--bad)">删除这道</button>
  </div>`;
}

export async function openPublicDedup({ modal, refresh, userId }) {
  const r = await bank.publicDuplicates({ threshold: 80 }).catch(() => null);
  if (!r) { toast('去重失败', 5000); return; }
  const { pairs, scanned } = r;
  const { root, close } = modal(`<div class="modal" role="dialog" aria-modal="true">
    <div class="modal-head">
      <b>公共题库去重</b><span class="badge">${pairs.length} 对相似</span>
      <span class="spacer"></span><button class="btn" data-close>关闭</button>
    </div>
    <div class="modal-body" style="max-height:60vh;overflow:auto">
      <p class="hint" style="margin:0 0 10px">扫描了 ${scanned} 道公共题；只列相似度 ≥80% 的。最多扫 300 道、列 80 对。</p>
      ${pairs.length ? pairs.map((p, i) => `<div style="padding:10px 0;border-bottom:1px solid var(--line-soft)">
        <div class="row" style="gap:8px;align-items:flex-start">
          <span class="badge warn">${p.score}%</span>
          <span class="badge">#${i + 1}</span>
        </div>
        <div style="display:flex;gap:14px;margin-top:5px">
          ${pairSide(p.a, userId)}
          ${pairSide(p.b, userId)}
        </div>
      </div>`).join('') : '<p class="hint" style="margin:0">没有发现相似度 ≥80% 的公共题。</p>'}
    </div>
    <div class="modal-foot"><span class="hint">别人的题只能看；自己的题可以「取消共享」。</span><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
  </div>`);
  root.querySelectorAll('[data-unshare]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await bank.unshare(b.dataset.unshare);
      close();
      await refresh();
      toast('已取消共享');
    } catch (err) { toast(humanError(err, '取消共享失败'), 5000); }
  }));
  root.querySelectorAll('[data-preview]').forEach((el) => el.addEventListener('click', async () => {
    const q = await bank.get(el.dataset.preview).catch(() => null);
    if (q) openPreview({ q, cartIds: [], mine: q.ownerId === userId, modal, refresh, onEdit: null });
  }));
  root.querySelectorAll('[data-feedback]').forEach((b) => b.addEventListener('click', async () => {
    const note = await askPrompt('反馈这道题（问题/更好版本题号）', '');
    if (note === null) return;
    try { await bank.submitFeedback(b.dataset.feedback, { note }); toast('已反馈'); }
    catch (e) { toast(humanError(e, '反馈失败')); }
  }));
  root.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmAction('删除这道题？删除后进回收站，可在“回收站”恢复。', { title: '删除题目', okText: '删除' }))) return;
    try {
      await bank.remove(b.dataset.del);
      close();
      // 先立刻把列表里这一行拿掉，刷新慢也不会“点了没反应”
      document.querySelectorAll('[data-preview]').forEach((x) => {
        if (x.dataset.preview === b.dataset.del) x.closest('tr')?.remove();
      });
      toast('已删除，可在回收站恢复');
      try { await refresh?.(); } catch { /* 列表刷新失败也不吞掉删除结果 */ }
    } catch (err) { toast(humanError(err, '删除失败'), 5000); }
  }));
}

/** 我的题目查重：列出自己的相似题，可逐题删除（进回收站） */
export async function openMyDedup({ modal, refresh }) {
  const r = await bank.myDuplicates({ threshold: 80 }).catch(() => null);
  if (!r) { toast('查重失败', 5000); return; }
  const { pairs, scanned } = r;
  const { root, close } = modal(`<div class="modal" role="dialog" aria-modal="true">
    <div class="modal-head">
      <b>我的题目查重</b><span class="badge">${pairs.length} 对相似</span>
      <span class="spacer"></span><button class="btn" data-close>关闭</button>
    </div>
    <div class="modal-body" style="max-height:60vh;overflow:auto">
      <p class="hint" style="margin:0 0 10px">扫描了 ${scanned} 道我的题；只列相似度 ≥80% 的。确认后再删，删到回收站。</p>
      ${pairs.length ? pairs.map((p, i) => `<div style="padding:10px 0;border-bottom:1px solid var(--line-soft)">
        <div class="row" style="gap:8px;align-items:flex-start">
          <span class="badge warn">${p.score}%</span>
          <span class="badge">#${i + 1}</span>
        </div>
        <div style="display:flex;gap:14px;margin-top:5px">
          ${mySide(p.a)}
          ${mySide(p.b)}
        </div>
      </div>`).join('') : '<p class="hint" style="margin:0">没有发现相似度 ≥80% 的题。</p>'}
    </div>
    <div class="modal-foot"><span class="hint">删除进回收站，可在“回收站”恢复；不会自动删。</span><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
  </div>`);
  root.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmAction('删除这道题？删除后进回收站，可在“回收站”恢复。', { title: '删除题目', okText: '删除' }))) return;
    try {
      await bank.remove(b.dataset.del);
      close();
      // 先立刻把列表里这一行拿掉，刷新慢也不会“点了没反应”
      document.querySelectorAll('[data-preview]').forEach((x) => {
        if (x.dataset.preview === b.dataset.del) x.closest('tr')?.remove();
      });
      toast('已删除，可在回收站恢复');
      try { await refresh?.(); } catch { /* 列表刷新失败也不吞掉删除结果 */ }
    } catch (err) { toast(humanError(err, '删除失败'), 5000); }
  }));
}
