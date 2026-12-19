// 题库筛选条：记住上次条件、清空、显示条件和 chips
import { esc } from '../../ui/util.js';

export function wireFilters(el, state, refresh) {
  // 回来时把上次的筛选条件显示出来（以前状态还在、控件却显示默认，容易误会）
  el.querySelectorAll('[data-f]').forEach((inp) => {
    const v = state.q[inp.dataset.f];
    if (v !== undefined && v !== null && v !== '') inp.value = v;
  });
  el.querySelector('[data-f-retired]').checked = Boolean(el.includeRetired);

  function filterLabel(inp) {
    if (inp.tagName === 'SELECT') return inp.selectedOptions?.[0]?.textContent?.trim() || inp.dataset.f;
    if (inp.dataset.f === 'keyword') return `搜索：${inp.value}`;
    if (inp.dataset.f === 'tag') return `标签：${inp.value}`;
    return inp.value;
  }

  function renderChips() {
    const host = el.querySelector('[data-filter-chips]');
    if (!host) return;
    const chips = [];
    for (const inp of el.querySelectorAll('[data-f]')) {
      const v = String(state.q?.[inp.dataset.f] ?? '').trim();
      if (!v) continue;
      chips.push(`<button class="btn btn-xs" data-filter-chip="${esc(inp.dataset.f)}" title="点一下去掉这个筛选">${esc(filterLabel(inp))} ×</button>`);
    }
    if (el.includeRetired) chips.push('<button class="btn btn-xs" data-filter-chip="__retired">含已停用 ×</button>');
    const bar = el.querySelector('[data-filter-chips-bar]');
    if (bar) bar.hidden = chips.length === 0;
    host.innerHTML = chips.join('');
    host.querySelectorAll('[data-filter-chip]').forEach((b) => b.addEventListener('click', async () => {
      const key = b.dataset.filterChip;
      if (key === '__retired') {
        el.includeRetired = false;
        el.querySelector('[data-f-retired]').checked = false;
      } else {
        state.q[key] = '';
        const inp = el.querySelector(`[data-f="${key}"]`);
        if (inp) inp.value = '';
      }
      state.page = 0;
      updateFilterCount();
      await refresh();
    }));
  }

  function updateFilterCount() {
    const n = Object.values(state.q ?? {}).filter((v) => String(v ?? '').trim()).length
      + (el.includeRetired ? 1 : 0);
    const btn = el.querySelector('[data-clear-filters]');
    if (btn) btn.disabled = n === 0;
    renderChips();
  }
  updateFilterCount();

  el.querySelectorAll('[data-f]').forEach((inp) => {
    // 换筛选条件 → 回到第 1 页，否则会停在"第 4 页但只有 1 页数据"的空列表
    const on = () => { state.q[inp.dataset.f] = inp.value; state.page = 0; updateFilterCount(); refresh(); };
    // 搜索框每敲一个字就跑整套 refresh（十来个数据调用）太重，200ms 防抖；
    // 下拉/复选框仍即时生效。
    if (inp.dataset.f === 'keyword') {
      let timer = null;
      inp.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(on, 200);
      });
      inp.addEventListener('change', () => { clearTimeout(timer); on(); });
    } else {
      inp.addEventListener('input', on);
      inp.addEventListener('change', on);
    }
  });

  el.querySelector('[data-f-retired]').addEventListener('change', (e) => {
    el.includeRetired = e.target.checked;
    state.page = 0;
    updateFilterCount();
    refresh();
  });

  el.querySelector('[data-clear-filters]').addEventListener('click', async () => {
    for (const k of Object.keys(state.q)) state.q[k] = '';
    state.page = 0;
    el.includeRetired = false;
    state.scope = 'all';
    el.querySelectorAll('[data-f]').forEach((inp) => { inp.value = ''; });
    el.querySelector('[data-f-retired]').checked = false;
    el.querySelectorAll('[data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === 'all')));
    updateFilterCount();
    await refresh();
  });

  return { updateFilterCount };
}
