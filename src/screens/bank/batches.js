// 题库「最近导入的批次」卡片（从 bank.js 拆出）
import * as bank from '../../modules/bank/index.js';
import { confirmAction } from '../../ui/action.js';
import { toast } from '../../modules/shell/index.js';
import { esc } from '../../ui/util.js';

export async function paintBatches({ el, onRefresh }) {
  const box = el.querySelector('[data-batches]');
  if (!box) return;
  const batches = await bank.recentBatches().catch(() => []);
  // 批次下拉：筛某一批导入的题
  const sel = el.querySelector('[data-batch-select]');
  if (sel) {
    const keep = sel.value;
    sel.innerHTML = '<option value="">全部批次</option>' + batches.map((b) =>
      `<option value="${esc(b.batchId)}">${esc(b.batchId.slice(-8))}（${b.count} 题 · ${new Date(b.at).toLocaleDateString('zh-CN')}）</option>`
    ).join('');
    sel.value = keep;
  }
  if (!batches.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = `
      <div class="row" style="margin-bottom:8px">
        <b>最近导入的批次</b>
        <span class="badge">${batches.length} 批</span>
        <span style="color:var(--ink-3);font-size:var(--f-xs)">导错了可以整批撤回（进回收站，可恢复）</span>
      </div>
      <table>
        <thead><tr><th>批次</th><th style="width:100px">题数</th><th style="width:170px">导入时间</th><th style="width:110px">操作</th></tr></thead>
        <tbody>
        ${batches.slice(0, 8).map((b) => `<tr>
          <td class="mono">${esc(b.batchId)}</td>
          <td>${b.count}</td>
          <td>${new Date(b.at).toLocaleString('zh-CN')}</td>
          <td><button class="btn" data-undo-batch="${esc(b.batchId)}">整批撤回</button></td>
        </tr>`).join('')}
        </tbody>
      </table>`;
  box.querySelectorAll('[data-undo-batch]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.undoBatch;
    if (!(await confirmAction('撤回这一批题？（进回收站，可以恢复；不影响别的批次）', { title: '撤回批次', okText: '撤回' }))) return;
    const r = await bank.removeBatch(id);
    toast(`已撤回 ${r.removed} 道题（在回收站）`, 4500);
    await onRefresh();
  }));
}
