// 试题篮：入口在顶栏「待校对」后面（小屏另有浮动入口），面板从顶栏右下方展开。
// 全局单例：切屏不重建、不丢展开状态；题库页里的「查看试题篮」按钮复用同一份实例。
// 2026-11-19 改进：篮内搜索/分组勾选/排序/换一题、撤销条、软提醒、失效题置灰、
//   去组卷自动带入勾选的题（不设"跳过排版"的快速出口）。加入翻转撤回在题目卡/预览弹窗做。
//   云同步由 modules/cart-sync 监听 bank 的变更事件处理，本文件不碰网络。
import * as bank from '../modules/bank/index.js';
import * as renderMod from '../modules/render/index.js';
import { toast, toastAction, goScreen } from '../modules/shell/index.js';
import { esc } from './util.js';
import { confirmAction } from './action.js';
import { TYPES } from '../screens/bank/views.js';
import { openPreview } from '../screens/bank/preview.js';
import { openBankModal } from '../screens/bank/modal.js';
import { cartStructure } from '../modules/bank/tree.js';

const DIFF_LABEL = { easy: '易', medium: '中', hard: '难' };
const COMPOSE_PENDING = 'tiku.cart.compose'; // 去组卷自动带入（只本次，用完即删）

let instance = null;

export function mountQuestionCart({ anchor, onChange } = {}) {
  if (instance) {
    if (onChange) instance.setOnChange(onChange);
    if (anchor && instance.fab.parentElement !== anchor) anchor.appendChild(instance.fab);
    return instance.api;
  }

  // 桌面入口：顶栏按钮
  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'btn desktop-only qcart-fab';
  fab.setAttribute('aria-label', '打开试题篮');
  fab.setAttribute('aria-expanded', 'false');
  fab.innerHTML = '试题篮 <b data-qcart-count>0</b>';

  // 小屏入口：浮动球（顶栏插槽在手机端被 .desktop-only 收起）
  const mobileFab = document.createElement('button');
  mobileFab.type = 'button';
  mobileFab.className = 'btn qcart-mobile-fab';
  mobileFab.setAttribute('aria-label', '打开试题篮');
  mobileFab.innerHTML = '🛒 <b data-qcart-count>0</b>';

  // 面板
  const panel = document.createElement('aside');
  panel.className = 'qcart-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', '试题篮');
  panel.innerHTML = `
    <div class="qcart-head"><b>试题篮</b><span class="badge" data-qcart-total>0 题</span><span class="spacer"></span><button class="btn btn-xs" data-qcart-x>收起</button></div>
    <div class="qcart-stats" data-qcart-stats></div>
    <div class="qcart-tool">
      <input type="text" data-qcart-search placeholder="搜题干 / 题型 / 知识点" aria-label="篮内搜题">
      <label class="qcart-all"><input type="checkbox" data-qcart-all> 全选</label>
    </div>
    <div class="qcart-body" data-qcart-body></div>
    <div class="qcart-foot">
      <span class="qcart-pick" data-qcart-pick>已勾选 0 题</span>
      <button class="btn btn-xs" data-qcart-remove disabled>移出</button>
      <span class="spacer"></span>
      <button class="btn btn-xs" data-qcart-clear>清空</button>
      <button class="btn btn-primary btn-xs" data-qcart-compose>去组卷中心 →</button>
    </div>`;
  (anchor ?? document.body).appendChild(fab);
  document.body.appendChild(mobileFab);
  document.body.appendChild(panel);

  const $ = (sel) => fab.querySelector(sel) ?? panel.querySelector(sel) ?? mobileFab.querySelector(sel);
  let items = [];
  let pickSet = new Set();
  let changeCb = onChange ?? null;
  let lastCount = 0;

  const setCount = (n) => {
    fab.querySelector('[data-qcart-count]').textContent = String(n);
    mobileFab.querySelector('[data-qcart-count]').textContent = String(n);
  };

  const open = async () => {
    await refresh();
    panel.hidden = false;
    fab.classList.add('open');
    fab.setAttribute('aria-expanded', 'true');
  };
  const close = () => {
    panel.hidden = true;
    fab.classList.remove('open');
    fab.setAttribute('aria-expanded', 'false');
  };

  async function refresh() {
    // includeInvalid：被删的题也占位显示、置灰不可勾选，组卷时自动跳过
    items = await bank.cartQuestions({ includeInvalid: true });
    const n = items.length;
    setCount(n);
    $('[data-qcart-total]').textContent = `${n} 题`;

    // 结构仪表盘（失效题不计入）
    const valid = items.filter((q) => !q.__invalid);
    const st = cartStructure(valid);
    const stats = $('[data-qcart-stats]');
    if (stats) {
      const bits = st.byType.map((x) => `${esc(TYPES[x.key] ?? x.key)} <b>${x.count}</b>`);
      const diffs = st.byDifficulty.map((x) => `${esc(DIFF_LABEL[x.key] ?? x.key)} <b>${x.count}</b>`);
      stats.innerHTML = st.total
        ? `<span>共 <b>${st.total}</b> 题</span>${bits.map((s) => `<span>${s}</span>`).join('')}${diffs.map((s) => `<span>${s}</span>`).join('')}`
        : '<span>篮里还没有题</span>';
    }
    document.querySelectorAll('[data-cart-count]').forEach((x) => { x.textContent = `试题篮 ${n}`; });
    document.querySelectorAll('[data-cart-open]').forEach((x) => { x.disabled = n === 0; });
    changeCb?.(n);
    document.dispatchEvent(new CustomEvent('tiku:cart-change', { detail: { count: n } }));

    // 软提醒：只在刚跨过阈值那一次提示（用户拍板：设提醒、不硬限）
    if (lastCount < bank.CART_SOFT_LIMIT && n === bank.CART_SOFT_LIMIT) {
      toast(`试题篮已攒到 ${n} 题，差不多可以组卷了`, 4000);
    }
    lastCount = n;

    // 篮内搜索
    const kw = ($('[data-qcart-search]')?.value || '').trim().toLowerCase();
    const shown = kw ? items.filter((q) => String(q.stem || '').toLowerCase().includes(kw)
      || String(TYPES[q.type] ?? '').includes(kw) || String(q.chapterPath || '').toLowerCase().includes(kw)) : items;

    const body = $('[data-qcart-body]');
    if (!items.length) {
      body.innerHTML = '<p class="hint" style="margin:12px;text-align:center">试题篮是空的。<br>去题库点「+ 加入篮」攒题。</p>';
      syncAll();
      return;
    }
    if (!shown.length) {
      body.innerHTML = '<p class="hint" style="margin:12px;text-align:center">没有匹配的题，换个关键词。</p>';
      syncAll();
      return;
    }

    // 按题型分组（组标题复选框 = 整组勾选）
    const groups = new Map();
    for (const q of shown) {
      const t = q.type || 'other';
      if (!groups.has(t)) groups.set(t, []);
      groups.get(t).push(q);
    }
    body.innerHTML = [...groups.entries()].map(([type, list]) => {
      const validList = list.filter((q) => !q.__invalid);
      const allPicked = validList.length > 0 && validList.every((q) => pickSet.has(q.id));
      const anyPicked = validList.some((q) => pickSet.has(q.id));
      return `<div class="qcart-group">
        <div class="qcart-group-title">
          <input type="checkbox" data-qcart-group="${esc(type)}" ${allPicked ? 'checked' : ''} ${anyPicked && !allPicked ? 'data-mixed="1"' : ''} ${validList.length ? '' : 'disabled'}>
          <b>${esc(TYPES[type] ?? type)}</b><span class="badge">${list.length}</span>
        </div>
        ${list.map((q) => {
          const invalid = Boolean(q.__invalid);
          return `<div class="qcart-item ${invalid ? 'qcart-invalid' : ''}" data-drag-card data-from="basket" data-qid="${esc(q.id)}" data-stem="${esc(String(q.stem ?? '').slice(0, 60))}">
            ${invalid ? '' : '<span class="qcart-drag" data-drag-handle title="按住拖回题库">⠿</span>'}
            <input type="checkbox" data-qcart-pick="${esc(q.id)}" ${pickSet.has(q.id) ? 'checked' : ''} ${invalid ? 'disabled' : ''}>
            <span class="qcart-stem" ${invalid ? '' : `data-qcart-preview="${esc(q.id)}" title="点击预览"`}>${invalid ? esc(q.stem) : renderMod.mathStr(String(q.stem ?? ''))}</span>
            ${invalid ? '<span class="badge bad">失效</span>' : `<span class="qcart-ops">
              <button class="btn btn-xs" data-qcart-up="${esc(q.id)}" title="上移">↑</button>
              <button class="btn btn-xs" data-qcart-down="${esc(q.id)}" title="下移">↓</button>
              <button class="btn btn-xs" data-qcart-swap="${esc(q.id)}" title="换一题">⇄</button>
              <button class="btn btn-xs" data-qcart-preview="${esc(q.id)}" title="看题">看</button>
            </span>`}
          </div>`;
        }).join('')}
      </div>`;
    }).join('');

    body.querySelectorAll('[data-qcart-group]').forEach((cb) => {
      if (cb.dataset.mixed) cb.indeterminate = true;
      cb.addEventListener('change', (e) => {
        const type = cb.dataset.qcartGroup;
        items.filter((q) => !q.__invalid && (q.type || 'other') === type).forEach((q) => {
          if (e.target.checked) pickSet.add(q.id); else pickSet.delete(q.id);
        });
        refresh();
      });
    });
    body.querySelectorAll('[data-qcart-pick]').forEach((cb) => cb.addEventListener('change', () => {
      if (cb.checked) pickSet.add(cb.dataset.qcartPick); else pickSet.delete(cb.dataset.qcartPick);
      syncAll(); // 不整页重绘，避免丢滚动位置
    }));
    body.querySelectorAll('[data-qcart-preview]').forEach((x) => x.addEventListener('click', (e) => {
      e.preventDefault();
      const q = items.find((it) => it.id === x.dataset.qcartPreview);
      if (q && !q.__invalid) openPreview({ q, cartIds: valid.map((v) => v.id), mine: false, modal: openBankModal, refresh, onEdit: null });
    }));
    body.querySelectorAll('[data-qcart-up]').forEach((b) => b.addEventListener('click', () => move(b.dataset.qcartUp, -1)));
    body.querySelectorAll('[data-qcart-down]').forEach((b) => b.addEventListener('click', () => move(b.dataset.qcartDown, 1)));
    body.querySelectorAll('[data-qcart-swap]').forEach((b) => b.addEventListener('click', () => swap(b.dataset.qcartSwap)));
    // 清理已被移出的勾选项
    for (const id of [...pickSet]) if (!items.some((q) => q.id === id)) pickSet.delete(id);
    syncAll();
  }

  /** 与相邻同题型题交换位置 */
  async function move(id, dir) {
    const ids = (await bank.cart()).slice();
    const q = items.find((x) => x.id === id);
    const i = ids.indexOf(id);
    let j = i + dir;
    while (j >= 0 && j < ids.length) {
      const other = items.find((x) => x.id === ids[j]);
      if (other && !other.__invalid && q && other.type === q.type) {
        [ids[i], ids[j]] = [ids[j], ids[i]];
        await bank.cartSetIds(ids);
        await refresh();
        return;
      }
      j += dir;
    }
    toast('这个方向上没有同题型的题可换', 1800);
  }

  /** 换一题：同题型同难度优先，从题库随机挑一个不在篮里的替换 */
  async function swap(id) {
    const q = items.find((x) => x.id === id);
    if (!q || q.__invalid) return;
    const { rows } = await bank.list({ type: q.type, difficulty: q.difficulty, limit: 200 });
    const cur = new Set(items.map((x) => x.id));
    const pool = rows.filter((r) => !cur.has(r.id));
    if (!pool.length) { toast('暂时没有同类型的其他题可换', 2000); return; }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const ids = (await bank.cart()).map((x) => (x === id ? pick.id : x));
    await bank.cartSetIds(ids);
    pickSet.delete(id);
    toast('已换一题（同题型同难度优先，请过目）', 2600);
    await refresh();
  }

  function picks() { return [...pickSet]; }
  function syncAll() {
    const all = $('[data-qcart-all]');
    const validIds = items.filter((q) => !q.__invalid).map((q) => q.id);
    const validPicked = validIds.filter((id) => pickSet.has(id));
    const n = validPicked.length;
    if (all) {
      all.checked = validIds.length > 0 && n === validIds.length;
      all.indeterminate = n > 0 && n < validIds.length;
    }
    const pickEl = $('[data-qcart-pick]');
    if (pickEl) pickEl.textContent = `已勾选 ${n} 题`;
    const removeBtn = $('[data-qcart-remove]');
    if (removeBtn) removeBtn.disabled = n === 0;
  }

  fab.addEventListener('click', () => { open().catch(() => toast('试题篮没读出来，稍后再点一次')); });
  mobileFab.addEventListener('click', () => { open().catch(() => toast('试题篮没读出来，稍后再点一次')); });
  $('[data-qcart-x]').addEventListener('click', close);
  $('[data-qcart-all]').addEventListener('change', (e) => {
    items.filter((q) => !q.__invalid).forEach((q) => { if (e.target.checked) pickSet.add(q.id); else pickSet.delete(q.id); });
    refresh();
  });
  $('[data-qcart-search]')?.addEventListener('input', () => { pickSet = new Set(); refresh(); });

  $('[data-qcart-remove]').addEventListener('click', async () => {
    const ids = picks();
    if (!ids.length) return;
    for (const id of ids) await bank.cartRemove(id);
    pickSet.clear();
    toastAction(`已移出 ${ids.length} 题`, [{ label: '撤销', primary: true, onClick: async () => {
      for (const id of ids.slice().reverse()) await bank.cartAdd(id);
      await refresh();
      toast('已撤销移出');
    } }]);
    await refresh();
  });

  $('[data-qcart-clear]').addEventListener('click', async () => {
    if (!items.length) return;
    if (!(await confirmAction('清空后可以重新选题，已加进卷子的题不受影响。确定清空吗？', { title: '清空试题篮', okText: '清空' }))) return;
    const snapshot = (await bank.cart()).slice();
    await bank.cartClear();
    pickSet.clear();
    toastAction(`已清空 ${snapshot.length} 题`, [{ label: '撤销', primary: true, onClick: async () => {
      await bank.cartSetIds(snapshot);
      await refresh();
      toast('已撤销清空');
    } }]);
    await refresh();
  });

  /** 去组卷中心：勾选的题（没勾就全部有效题）写进 pending，组卷页自动带入并打开详情 */
  $('[data-qcart-compose]').addEventListener('click', async () => {
    const valid = items.filter((q) => !q.__invalid);
    if (!valid.length) { toast('试题篮是空的'); return; }
    const chosen = picks().length ? picks() : valid.map((q) => q.id);
    try { sessionStorage.setItem(COMPOSE_PENDING, JSON.stringify({ ids: chosen, at: Date.now() })); } catch { /* 无痕模式忽略 */ }
    close();
    await goScreen('compose');
  });

  refresh().catch(() => {});
  const api = { open, close, refresh, fab, mobileFab, panel };
  instance = { fab, mobileFab, panel, api, setOnChange: (fn) => { changeCb = fn; } };
  return api;
}

/** 供组卷页读取并清空「去组卷自动带入」的 pending */
export function takeComposePending() {
  try {
    const raw = sessionStorage.getItem(COMPOSE_PENDING);
    if (!raw) return null;
    sessionStorage.removeItem(COMPOSE_PENDING);
    const o = JSON.parse(raw);
    return Array.isArray(o?.ids) ? { ids: o.ids } : null;
  } catch { return null; }
}

/** 给题库页等地方用：不必自己持有实例，也不会因为切屏拿不到 UI。 */
export function openQuestionCart() {
  return instance ? instance.api.open().catch(() => toast('试题篮没读出来，稍后再点一次')) : Promise.resolve();
}
export function closeQuestionCart() { instance?.api.close(); }
export function refreshQuestionCart() { return instance ? instance.api.refresh().catch(() => {}) : Promise.resolve(); }
export function getQuestionCart() { return instance?.api ?? null; }
