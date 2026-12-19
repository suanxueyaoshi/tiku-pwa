// 卷面拖拽编排的底层引擎：只管「按下 → 移动 → 放下」和通用视觉反馈。
//
// 为什么不用 HTML5 drag：① 触屏完全不支持；② 拖到「试题篮」这种跨容器投放，
// dragover 的判定很不稳；③ 想要 40×整题高 的替换靶，原生 DnD 给不了精细命中。
// 所以用 Pointer Events 自己算——阈值、幽灵卡、插入线、替换靶、边缘自动滚动都在这里。
//
// 业务无关：插到哪、换哪道、扔进篮，由调用方的 hitTest 给答案。
//
// 落点约定（hitTest 返回值）：
//   { kind, el, place, ... }
//   place: 'before' | 'after'   → 在 el 上方/下方画插入线
//   place: 'replace'            → 把 el 标成替换靶
//   其它（basket / append / 无 place）→ 只高亮 el
// el 为空 = 这次不落在任何地方（松手就不动，界面上给一句提示）。
//
// 位置标记牌（用户 2026-11-21：删掉下方题卡列表后，拖拽要在界面上留下标记显示具体位置）：
//   拖起时源位置挂一块「第 N 题」牌，落点另挂一块「放到第 M 题」牌。
//   两块牌都 fixed 在 body 上，不跟着卷面缩放，缩得再小也看得清。
//   文案由调用方给：originLabelOf(payload) / markOf(target, payload)。

const MARKS = ['de-src', 'de-before', 'de-after', 'de-hot', 'de-rpl'];
const MARK_SEL = MARKS.map((c) => `.${c}`).join(',');

export function mountPointerDrag(opts = {}) {
  const root = opts.root;
  if (!root) return { destroy() { /* 没挂容器，什么也不做 */ } };

  const cardSel = opts.cardSel ?? '[data-drag-card]';
  const threshold = Number(opts.threshold) || 6;
  const edgeZone = Number(opts.edgeZone) || 72;
  const canStart = opts.canStart ?? (() => true);
  const hitTest = opts.hitTest ?? (() => null);
  const onHover = opts.onHover ?? null;
  const onDrop = opts.onDrop ?? null;
  const ghostOf = opts.ghostOf ?? null;
  const originLabelOf = opts.originLabelOf ?? null;
  const markOf = opts.markOf ?? null;
  const markHost = opts.markHost ?? document.body;
  const signal = opts.signal ?? null;

  let pend = null;      // 按下了，还没到阈值
  let drag = null;      // 真在拖
  let lastX = 0;
  let lastY = 0;
  let edge = 0;
  let raf = 0;
  let originMark = null;  // 源位置那块牌
  let dropMark = null;    // 落点那块牌

  const listen = (target, type, fn, extra) => {
    target.addEventListener(type, fn, { ...(extra ?? {}), ...(signal ? { signal } : {}) });
  };

  const clearMarks = () => {
    root.querySelectorAll(MARK_SEL).forEach((el) => el.classList.remove(...MARKS));
  };

  /* ---- 位置标记牌：贴在题的左上角，fixed 定位，不随卷面缩放 ---- */
  const clearBadges = () => {
    originMark?.remove(); originMark = null;
    dropMark?.remove(); dropMark = null;
  };

  const placeBadge = (badge, el, text, cls) => {
    if (!el?.isConnected || !text) {
      badge?.remove();
      return null;
    }
    const r = el.getBoundingClientRect();
    const b = badge ?? document.createElement('div');
    if (!badge) {
      b.className = `de-badge ${cls}`;
      markHost.appendChild(b);
    }
    if (b.textContent !== text) b.textContent = text;
    // 贴着卡片左上，稍微压进去一点；超出视口上方就翻到卡片下面
    const top = r.top >= 26 ? r.top - 22 : r.bottom + 2;
    b.style.left = `${Math.max(4, Math.round(r.left))}px`;
    b.style.top = `${Math.round(top)}px`;
    return b;
  };

  const moveGhost = (x, y) => {
    const g = drag?.ghost;
    if (!g) return;
    const w = g.offsetWidth || 300;
    const h = g.offsetHeight || 60;
    const left = Math.min(Math.max(6, window.innerWidth - w - 10), x + 14);
    const top = Math.min(Math.max(6, window.innerHeight - h - 10), y + 14);
    g.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  };

  const updateHover = (x, y) => {
    if (!drag) return;
    const t = hitTest(x, y, drag.payload);
    drag.target = t;
    clearMarks();
    if (drag.srcEl?.isConnected) drag.srcEl.classList.add('de-src');
    if (t?.el) {
      if (t.place === 'before') t.el.classList.add('de-before');
      else if (t.place === 'after') t.el.classList.add('de-after');
      else if (t.place === 'replace') t.el.classList.add('de-rpl');
      else t.el.classList.add('de-hot');
    }
    // 两块位置牌：源卡显示「原第 N 题」，落点显示「放到第 M 题 / 移出到篮」
    if (originLabelOf) {
      originMark = placeBadge(originMark, drag.srcEl, originLabelOf(drag.payload), 'de-badge-origin');
    }
    if (markOf) {
      const targetEl = t?.el?.isConnected ? t.el : null;
      dropMark = placeBadge(dropMark, targetEl, markOf?.(t, drag.payload), 'de-badge-drop');
    }
    onHover?.(t, drag.payload);
  };

  // 指针贴到屏幕上/下边缘就替老师滚页面——卷子长的时候不用中途松手
  const loop = () => {
    if (!drag) { raf = 0; return; }
    edge = lastY < edgeZone ? -1 : lastY > window.innerHeight - edgeZone ? 1 : 0;
    if (edge) {
      window.scrollBy(0, edge * 14);
      updateHover(lastX, lastY);
    }
    raf = requestAnimationFrame(loop);
  };

  const begin = (x, y) => {
    const p = pend;
    pend = null;
    if (!p) return;
    lastX = x;
    lastY = y;
    drag = { payload: p.payload, srcEl: p.card, ghost: null, target: null };
    if (ghostOf) {
      const g = ghostOf(p.payload);
      if (g) {
        g.classList.add('de-ghost');
        document.body.appendChild(g);
        drag.ghost = g;
        moveGhost(x, y);
      }
    }
    document.body.classList.add('de-dragging');
    if (p.payload.from === 'basket') document.body.classList.add('de-basket');
    updateHover(x, y);
    if (!raf) raf = requestAnimationFrame(loop);
  };

  const finish = (commit) => {
    const d = drag;
    drag = null;
    pend = null;
    edge = 0;
    if (!d) return;
    // 松手这一刻再同步算一次落点：rAF 可能还没跑完，快拖快放会拿不到 target
    const target = commit ? hitTest(lastX, lastY, d.payload) : null;
    if (d.ghost?.isConnected) d.ghost.remove();
    document.body.classList.remove('de-dragging');
    document.body.classList.remove('de-basket');
    clearMarks();
    clearBadges();
    if (commit && onDrop) onDrop(target, d.payload);
  };

  listen(root, 'pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const card = e.target.closest?.(cardSel);
    if (!card || !root.contains(card)) return;
    // 卡片里的分值输入框、按钮不该启动拖动
    if (e.target.closest('input,textarea,select,button,a,[data-nodrag]')) return;
    // 触屏：只认拖拽手柄，否则手指滑一下就把整道题拽走了，划不动页面
    if (e.pointerType === 'touch' && !e.target.closest('[data-drag-handle]')) return;
    if (!canStart(card, e)) return;
    pend = {
      card,
      x: e.clientX,
      y: e.clientY,
      payload: { ...card.dataset, from: card.dataset.from || 'paper' },
    };
  });

  listen(window, 'pointermove', (e) => {
    if (!pend && !drag) return;
    if (!drag) {
      if (Math.abs(e.clientX - pend.x) < threshold && Math.abs(e.clientY - pend.y) < threshold) return;
      begin(pend.x, pend.y);
      if (!drag) return;
    }
    if (e.cancelable) e.preventDefault();
    lastX = e.clientX;
    lastY = e.clientY;
    moveGhost(lastX, lastY);
    updateHover(lastX, lastY);
  }, { passive: false });

  listen(window, 'pointerup', () => {
    if (!drag) { pend = null; return; }
    finish(true);
  });

  // 触摸滚动/系统手势会甩出 pointercancel：直接收摊，不提交
  listen(window, 'pointercancel', () => {
    if (!drag) { pend = null; return; }
    finish(false);
  });

  listen(window, 'keydown', (e) => {
    if (e.key === 'Escape' && drag) {
      finish(false);
      // 这里不 toast：调用方拿到 target=null 什么也不做，界面上标记已经清掉了
    }
  });

  return {
    destroy() {
      if (drag) finish(false);
      pend = null;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      document.body.classList.remove('de-dragging', 'de-basket');
      clearMarks();
      clearBadges();
    },
    get dragging() { return Boolean(drag); },
  };
}

/** 引擎自带的那层样式（插入线、幽灵卡、拖动态），调用方只要加一次 */
export const DRAG_EDIT_CSS = `
.de-dragging{cursor:grabbing;user-select:none}
.de-dragging *{cursor:grabbing!important}
.de-ghost{position:fixed;left:0;top:0;z-index:9999;pointer-events:none;width:300px;
  background:#fff;border:1px solid #c7dbff;border-left:3px solid var(--brand);border-radius:10px;
  padding:8px 10px;box-shadow:0 14px 34px rgba(16,24,40,.22);overflow:hidden}
.de-ghost .gh-tag{font-size:10.4px;color:var(--brand);background:var(--brand-soft);border-radius:4px;padding:0 5px}
.de-ghost .gh-stem{font-size:12.4px;color:#1f2328;margin-top:3px;line-height:1.5;max-height:3em;overflow:hidden}
.de-src{opacity:.34;filter:grayscale(1)}
.de-before::before,.de-after::after{content:'';position:absolute;left:0;right:0;height:3px;border-radius:3px;
  background:var(--brand);box-shadow:0 0 0 2px rgba(37,99,235,.14);z-index:6;pointer-events:none}
.de-before::before{top:-7px}
.de-after::after{bottom:-7px}
.de-hot{outline:2px dashed var(--brand);outline-offset:2px}
.de-rpl{outline:2px solid #f59e0b;outline-offset:2px}
/* 位置标记牌：fixed 贴题左上，卷面缩到多小都看得清第几题 */
.de-badge{position:fixed;z-index:10001;pointer-events:none;white-space:nowrap;
  font:inherit;font-size:11px;font-weight:700;line-height:1.4;padding:2px 7px;border-radius:6px;
  box-shadow:0 4px 12px rgba(16,24,40,.2)}
.de-badge-origin{background:#414b5a;color:#fff}
.de-badge-drop{background:var(--brand);color:#fff}
.de-badge-drop::before{content:'▸ ';opacity:.85}
`;
