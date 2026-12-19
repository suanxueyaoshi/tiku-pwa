// 预览里的密封线：按住左右拖 → 改"离纸边多远"（只有试卷勾了密封线时才拖）。
// 不碰主文件 state；openDetail 通过 { openDetail } 回调传进来。
import * as compose from '../../modules/compose/index.js';
import { toast } from '../../modules/shell/index.js';

/** 在组卷详情的预览容器里挂载密封线拖动交互。 */
export function mountSealDrag(box, paperId, { openDetail } = {}) {
  const seal = box.querySelector('[data-preview] .pv-seal');
  const frame = box.querySelector('[data-preview] .pv-frame');
  if (seal && frame) {
    let dragging = false;
    let startX = 0;
    let startOffset = 0;
    let pxPerMm = 3.78;
    const side = seal.dataset.sealSide === 'right' ? 'right' : 'left';
    const draggable = frame.closest("[data-seal-line-on]") !== null;
    seal.addEventListener('pointerdown', (e) => {
      if (!draggable) return;
      e.preventDefault();
      dragging = true;
      startX = e.clientX;
      startOffset = Number(seal.dataset.sealOffset) || 0;
      pxPerMm = frame.getBoundingClientRect().width / (Number(frame.dataset.pageW) || 210);
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const deltaMm = (e.clientX - startX) / (pxPerMm || 3.78);
      const next = Math.min(40, Math.max(0, Math.round(startOffset + (side === 'left' ? deltaMm : -deltaMm))));
      seal.dataset.sealOffset = String(next);
      seal.style[side] = `${next}mm`;
    });
    window.addEventListener('pointerup', async () => {
      if (!dragging) return;
      dragging = false;
      const v = Number(seal.dataset.sealOffset) || 0;
      await compose.setHeader(paperId, { sealOffset: v }).catch(() => {});
      await openDetail?.(paperId);
      toast(`密封线离纸边 ${v} mm`);
    });
  }
}
