// 知识点选择弹层：勾选 + 搜索，返回选中的 id 数组
import * as concept from '../../modules/concept/index.js';
import { confirmAction } from '../../ui/action.js';
import { toast } from '../../modules/shell/index.js';
import { esc } from '../../ui/util.js';

export async function openConceptPicker(selected = []) {
  const all = await concept.list();
  if (!all.length) {
    if (await confirmAction('还没建知识点。要现在铺一套常用数学知识点吗？', { title: '铺知识点', okText: '铺一套' })) {
      const r = await concept.seed('math');
      toast(`已建 ${r.created} 个知识点`);
      return openConceptPicker(selected);
    }
    return null;
  }
  const usage = await concept.usage().catch(() => new Map());
  const byParent = new Map();
  for (const c of all) {
    const k = c.parentId ?? null;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(c);
  }
  const rowsHtml = [];
  const walk = (pid, depth) => {
    for (const c of byParent.get(pid) ?? []) {
      const n = usage.get(c.id) ?? 0;
      rowsHtml.push(`<label class="row" data-row data-name="${esc(c.name)}"
        style="gap:8px;padding:5px 6px;padding-left:${8 + depth * 18}px;border-radius:8px;cursor:pointer">
        <input type="checkbox" value="${esc(c.id)}" ${selected.includes(c.id) ? 'checked' : ''}>
        <span>${esc(c.name)}</span>
        ${n ? `<span class="badge">${n}</span>` : ''}
      </label>`);
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);

  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center';
  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(520px,92vw);max-height:80vh;display:flex;flex-direction:column;overflow:hidden">
    <div style="padding:14px 16px;border-bottom:1px solid var(--line)">
      <b>选择知识点</b>
      <input data-search placeholder="搜知识点" style="margin-top:8px;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
    </div>
    <div data-list style="overflow:auto;padding:8px 10px;flex:1">${rowsHtml.join('')}</div>
    <div class="row" style="padding:12px 16px;border-top:1px solid var(--line)">
      <span class="badge" data-picked>已选 0</span>
      <span class="spacer"></span>
      <button class="btn" data-cancel>取消</button>
      <button class="btn btn-primary" data-ok>确定</button>
    </div>
  </div>`;
  document.body.appendChild(mask);

  const listBox = mask.querySelector('[data-list]');
  const pickedLabel = mask.querySelector('[data-picked]');
  const refreshCount = () => {
    pickedLabel.textContent = `已选 ${listBox.querySelectorAll('input:checked').length}`;
  };
  refreshCount();
  listBox.addEventListener('change', refreshCount);
  mask.querySelector('[data-search]').addEventListener('input', (e) => {
    const k = e.target.value.trim();
    listBox.querySelectorAll('[data-row]').forEach((r) => {
      r.style.display = !k || r.dataset.name.includes(k) ? '' : 'none';
    });
  });

  return new Promise((resolve) => {
    const close = (val) => { mask.remove(); resolve(val); };
    mask.querySelector('[data-cancel]').addEventListener('click', () => close(null));
    mask.querySelector('[data-ok]').addEventListener('click', () => {
      close([...listBox.querySelectorAll('input:checked')].map((x) => x.value));
    });
    mask.addEventListener('click', (e) => { if (e.target === mask) close(null); });
  });
}
