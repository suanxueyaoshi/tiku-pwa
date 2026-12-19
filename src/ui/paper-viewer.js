// 试卷阅览器：试卷归档页与组卷详情的「试卷预览」共用同一套卷面缩放/拖拽平移。
// 用户 2026-11-21 拍板：预览别另画一张 A4 纸，直接套用归档那套标准卷显示。
// 这里只管交互，不碰题目数据；卷面 HTML 由调用方用 standardPaperHtml 生成。
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 读本机保存的缩放比例（统一成 0.5 ~ 2.5 的倍数） */
export function initialZoom(zoomKey, fallback = 100, min = 50, max = 250) {
  try {
    const v = Number(localStorage.getItem(zoomKey));
    return clamp(Number.isFinite(v) && v > 0 ? v : fallback, min, max) / 100;
  } catch { return fallback / 100; }
}

/**
 * 给一对 stage / canvas 挂上「缩放 + 鼠标拖拽平移」。
 * @param {object} o { stage, canvas, zoomLabel, zoom, zoomKey, min, max }
 * @returns {{applyZoom:(z:number, remember?:boolean)=>void, fit:()=>void, zoom:number, destroy:()=>void}}
 */
export function mountPaperViewer({
  stage, canvas, zoomLabel, zoom = 1, zoomKey = '', min = 0.5, max = 2.5,
} = {}) {
  let cur = clamp(zoom, min, max);
  const remember = (v) => {
    if (!zoomKey) return;
    try { localStorage.setItem(zoomKey, String(Math.round(v * 100))); } catch { /* 无痕模式忽略 */ }
  };
  const applyZoom = (z, save = true) => {
    cur = clamp(z, min, max);
    if (canvas) canvas.style.zoom = String(cur);
    if (zoomLabel) zoomLabel.textContent = `${Math.round(cur * 100)}%`;
    if (save) remember(cur);
  };
  applyZoom(cur, false);

  // Ctrl / ⌘ + 滚轮缩放；普通滚轮照旧是滚动卷面
  const onWheel = (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    applyZoom(cur + (e.deltaY < 0 ? 0.1 : -0.1));
  };
  stage?.addEventListener('wheel', onWheel, { passive: false });

  // 按住鼠标拖动画布；触摸交给浏览器原生滚动
  let panning = false, px = 0, py = 0, sl = 0, st = 0;
  const onDown = (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    // 拖卷面题目时交给编排引擎，别同时平移画布（组卷预览的 .q 带 data-drag-card）
    if (e.target.closest?.('button, input, a, [data-stdsize], [data-drag-card]')) return;
    panning = true;
    px = e.clientX; py = e.clientY;
    sl = stage.scrollLeft; st = stage.scrollTop;
    stage.classList.add('panning');
    e.preventDefault();
  };
  const onMove = (e) => {
    if (!panning) return;
    stage.scrollLeft = sl - (e.clientX - px);
    stage.scrollTop = st - (e.clientY - py);
  };
  const endPan = () => { panning = false; stage?.classList.remove('panning'); };
  stage?.addEventListener('pointerdown', onDown);
  stage?.addEventListener('pointermove', onMove);
  stage?.addEventListener('pointerup', endPan);
  stage?.addEventListener('pointercancel', endPan);
  stage?.addEventListener('pointerleave', endPan);

  const fit = () => {
    if (!stage || !canvas) return;
    const natural = (canvas.offsetWidth / cur) || 1;
    applyZoom((stage.clientWidth - 28) / natural);
  };

  return {
    applyZoom,
    fit,
    get zoom() { return cur; },
    destroy() {
      stage?.removeEventListener('wheel', onWheel);
      stage?.removeEventListener('pointerdown', onDown);
      stage?.removeEventListener('pointermove', onMove);
      stage?.removeEventListener('pointerup', endPan);
      stage?.removeEventListener('pointercancel', endPan);
      stage?.removeEventListener('pointerleave', endPan);
    },
  };
}
