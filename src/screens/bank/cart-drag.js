// 题库 ↔ 试题篮 双向拖拽（2026-11-21）
// 底层引擎复用 ui/drag-edit.js，这里只做题库语义的接线：
//   题库卡 → 试题篮 = 加入并从题库隐藏；试题篮卡 → 题库 = 移出并按原位插回。
// 两个方向都保留按钮操作，拖拽只是加速；移出只改 settings.cart 的题号，题目本身不删。
import * as bank from '../../modules/bank/index.js';
import { mountPointerDrag, DRAG_EDIT_CSS } from '../../ui/drag-edit.js';
import { getQuestionCart } from '../../ui/question-cart.js';
import { toast } from '../../modules/shell/index.js';
import { toastError } from '../../ui/action.js';

export const BANK_CART_DRAG_CSS = `
.bank-drag-handle{cursor:grab;color:var(--ink-3);font-size:15px;line-height:1;padding:0 3px;user-select:none;touch-action:none}
.bank-drag-handle:hover{color:var(--brand)}
.qcart-item[data-drag-card]{cursor:grab}
.qcart-item .qcart-drag{cursor:grab;color:var(--ink-3);margin-right:4px;touch-action:none;user-select:none}
.qcart-panel.de-hot,.qcart-fab.de-hot,.qcart-mobile-fab.de-hot{outline:2px dashed var(--brand);outline-offset:3px;background:var(--brand-soft)}
.bank-questions.de-hot{outline:2px dashed #f59e0b;outline-offset:-3px;background:#fffbeb}
.bank-card.located,.bank-questions tr.located{animation:bankLocated 1.8s ease-out}
@keyframes bankLocated{0%{background:#fff4d6;box-shadow:0 0 0 3px rgba(245,158,11,.28)}100%{background:transparent;box-shadow:none}}
${DRAG_EDIT_CSS}
`;

/** 悬停/松手时：这一下是否落在试题篮（展开的面板，或收起时的入口按钮） */
function basketHit(x, y, payload, api) {
  if (!api || payload.from !== 'bank') return null;
  const targets = [api.panel, api.fab, api.mobileFab];
  for (const t of targets) {
    if (!t || !t.isConnected || t.hidden) continue;
    const r = t.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { kind: 'basket', el: t };
  }
  return null;
}

/** 悬停/松手时：这一下是否落在题库题目区 */
function bankHit(x, y, payload, host) {
  if (payload.from !== 'basket') return null;
  const list = host.querySelector('[data-list]');
  const zone = host.querySelector('.bank-questions');
  if (!list || !zone || !list.isConnected) return null;
  const r = zone.getBoundingClientRect();
  if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { kind: 'bank', el: zone };
  return null;
}

function ghostOf(payload) {
  const g = document.createElement('div');
  const src = document.querySelector('[data-qid="' + String(payload.qid || '').replace(/"/g, '') + '"]');
  const stem = src?.dataset?.stem || src?.textContent?.trim().slice(0, 60) || '这道题';
  const tag = payload.from === 'bank' ? '加入试题篮 · 从题库隐藏' : '放回题库 · 从篮移出';
  g.innerHTML = '<span class="gh-tag">' + tag + '</span><div class="gh-stem">' + stem + '</div>';
  return g;
}

/**
 * @param opts.el       题库页容器（切屏时 shell 会清空它）
 * @param opts.refresh  题库页自己的刷新函数（内部会顺带刷新试题篮）
 * @param opts.locate   移出后定位到那题的回调（可跨页跳转 + 高亮）
 * @param opts.signal   AbortSignal，切屏时统一注销监听
 */
export function wireBankCartDrag(opts = {}) {
  const host = opts.el;
  const refresh = opts.refresh || (async () => {});
  const locate = opts.locate || (async () => {});
  if (!host) return { destroy() {}, undoLast: async () => false };

  const undoStack = [];
  const api = () => getQuestionCart();

  const add = async (qid, record = true) => {
    try {
      const r = await bank.cartAdd(qid);
      if (record) undoStack.push({ act: 'add', qid });
      await refresh();
      if (r.count === bank.CART_SOFT_LIMIT) toast(`试题篮已攒到 ${r.count} 题，差不多可以组卷了`, 4000);
    } catch (err) { toastError(err); }
  };
  const remove = async (qid, record = true) => {
    try {
      await bank.cartRemove(qid);
      if (record) undoStack.push({ act: 'remove', qid });
      await refresh();
      await locate(qid);
    } catch (err) { toastError(err); }
  };

  // 题库卡 → 试题篮：root 用题库容器，不干扰组卷页的卷面拖拽
  const fromBank = mountPointerDrag({
    root: host,
    cardSel: '[data-drag-card][data-from="bank"]',
    canStart: () => Boolean(host.querySelector('[data-list]')),
    hitTest: (x, y, p) => basketHit(x, y, p, api()),
    ghostOf,
    onDrop: (t, p) => { if (t?.kind === 'basket') add(p.qid); },
    signal: opts.signal,
  });

  // 试题篮卡 → 题库：root 用全局面板，canStart 再确认当前确实停在题库页
  const panel = api()?.panel || document.body;
  const fromCart = mountPointerDrag({
    root: panel,
    cardSel: '[data-drag-card][data-from="basket"]',
    canStart: () => Boolean(host.querySelector('[data-list]')),
    hitTest: (x, y, p) => bankHit(x, y, p, host),
    ghostOf,
    onDrop: (t, p) => { if (t?.kind === 'bank') remove(p.qid); },
    signal: opts.signal,
  });

  const undoLast = async () => {
    const last = undoStack.pop();
    if (!last) return false;
    if (last.act === 'add') await remove(last.qid, false);
    else await add(last.qid, false);
    return true;
  };

  const onKey = (e) => {
    if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== 'z') return;
    if (e.target?.closest?.('input,textarea,select')) return;  // 输入框里交给浏览器自己撤销
    e.preventDefault();
    undoLast();
  };
  if (opts.signal) window.addEventListener('keydown', onKey, { signal: opts.signal });
  else window.addEventListener('keydown', onKey);

  return {
    destroy() {
      fromBank.destroy();
      fromCart.destroy();
      window.removeEventListener('keydown', onKey);
    },
    undoLast,
    add,
    remove,
  };
}
