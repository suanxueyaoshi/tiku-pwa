// 题库：勾选 + 批量操作（从 bank.js 抽出来，那个文件有行数上限）
import * as bank from '../../modules/bank/index.js';
import { toast } from '../../modules/shell/index.js';
import { confirmAction } from '../../ui/action.js';
import { openBankModal } from './modal.js';
import { openShareCheck } from './share-check.js';

/**
 * 接上勾选与批量工具条。
 * @param {{ el:HTMLElement, rows:Array, state:object, refresh:()=>Promise<void> }} ctx
 */
export function wireBatch({ el, rows, state, refresh, openEdit }) {
  const sel = state.selected ?? (state.selected = new Set());
  // 每次刷新重建批量条，避免重复绑定（否则一次点击会弹 2、3、4 个确认框）
  const oldBar = el.querySelector('[data-batch-bar]');
  if (oldBar) { const fresh = oldBar.cloneNode(true); oldBar.replaceWith(fresh); }
  const bar = el.querySelector('[data-batch-bar]');
  const countEl = el.querySelector('[data-batch-count]');

  function paintSelection() {
    const ids = new Set(rows.map((r) => r.id));
    for (const id of [...sel]) if (!ids.has(id)) sel.delete(id);
    if (countEl) countEl.textContent = `已选 ${sel.size} 道`;
    if (bar) bar.hidden = sel.size === 0;
    el.querySelectorAll('[data-select]').forEach((cb) => { cb.checked = sel.has(cb.dataset.select); });
    const all = el.querySelector('[data-check-all]');
    if (all) {
      all.checked = rows.length > 0 && sel.size === rows.length;
      all.indeterminate = sel.size > 0 && sel.size < rows.length;
    }
  }

  el.querySelectorAll('[data-select]').forEach((cb) => { if (cb.dataset.wired) return; cb.dataset.wired = '1'; cb.addEventListener('change', () => {
    if (cb.checked) sel.add(cb.dataset.select);
    else sel.delete(cb.dataset.select);
    paintSelection();
  }); });

  const allCb = el.querySelector('[data-check-all]');
  if (allCb && !allCb.dataset.wired) {
    allCb.dataset.wired = '1';
    allCb.addEventListener('change', (e) => {
      if (e.target.checked) rows.forEach((r) => sel.add(r.id));
      else sel.clear();
      paintSelection();
    });
  }

  el.querySelector('[data-batch-clear]')?.addEventListener('click', () => { sel.clear(); paintSelection(); });

  async function batchRun(label, fn) {
    const ids = [...sel];
    if (!ids.length) return;
    let ok = 0;
    for (const id of ids) {
      try { await fn(id); ok++; } catch { /* 单条失败继续 */ }
    }
    sel.clear();
    await refresh();
    toast(`${label}：${ok} 道`);
  }

  el.querySelector('[data-batch-cart]')?.addEventListener('click', () => batchRun('已加入选题篮', async (id) => {
    await bank.cartAdd(id);
  }));

  el.querySelector('[data-batch-retire]')?.addEventListener('click', async () => {
    if (!(await confirmAction(`停用选中的 ${sel.size} 道题？\n\n停用后：旧卷子还能用，组卷不再推荐它们。`, { title: '停用题目', okText: '停用' }))) return;
    await batchRun('已停用', async (id) => { await bank.retire(id); });
  });

  el.querySelector('[data-batch-unretire]')?.addEventListener('click', () => batchRun('已恢复', async (id) => {
    await bank.unretire(id);
  }));

  el.querySelector('[data-batch-share]')?.addEventListener('click', async () => {
    if (!(await confirmAction(`把选中的 ${sel.size} 道题共享到公共题库？\n\n系统会先查重；有相似会让你确认。`, { title: '共享到公共题库', okText: '开始检查' }))) return;
    const issues = [];
    for (const id of [...sel]) {
      const q = await bank.get(id).catch(() => null);
      const check = await bank.checkBeforeShare(id).catch(() => null);
      if (q && check && check.level !== 'none') issues.push({ q, check });
    }
    const doShare = (force) => batchRun('已共享', async (id) => { await bank.shareToSchool(id, { force }); });
    if (issues.length) openShareCheck({ items: issues, modal: openBankModal, onShare: () => doShare(true), onEdit: () => openEdit?.(issues[0].q) });
    else await doShare(false);
  });

  el.querySelector('[data-batch-chapter]')?.addEventListener('click', async () => {
    const { openChapterPicker } = await import('./chapter-ui.js');
    const path = await openChapterPicker({ current: '', title: `给选中的 ${sel.size} 道题设章节` });
    if (path === null) return;
    await batchRun(path ? '已设章节' : '已取消章节', async (id) => { await bank.setChapter(id, path); });
  });

  el.querySelector('[data-batch-del]')?.addEventListener('click', async () => {
    if (!(await confirmAction(`删除选中的 ${sel.size} 道题？\n\n会移到回收站，可以恢复。`, { title: '删除题目', okText: '删除' }))) return;
    await batchRun('已移到回收站', async (id) => { await bank.remove(id); });
  });

  paintSelection();
  return { paintSelection, selected: sel };
}
