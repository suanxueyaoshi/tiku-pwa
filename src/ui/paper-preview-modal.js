// 「我的卷子」列表用的整卷预览弹窗：和题库「试卷归档」/组卷详情共用 standardPaperHtml，
// 同一份卷面、A3 四页同屏；只做只读预览，不改题目、不改卷子。
import * as compose from '../modules/compose/index.js';
import { standardPaperHtml, PREVIEW_CSS } from '../modules/standard-paper/index.js';
import { mountPaperViewer, initialZoom } from './paper-viewer.js';
import { toast } from '../modules/shell/index.js';
import { humanError } from './errors.js';
import { esc } from './util.js';

const ZOOM_KEY = 'tiku.compose.listPreview.zoom';

const MODAL_CSS = `
.pp-stage{height:min(72vh,760px);overflow:auto;background:var(--surface-2);cursor:grab;touch-action:pan-x pan-y}
.pp-stage.panning{cursor:grabbing;user-select:none}
.pp-canvas{display:inline-block;min-width:100%;padding:8px 16px 20px}
.pp-modal .modal-body{padding:0}
`;

/**
 * 打开一张卷子的整卷预览。
 * @param {string} paperId
 * @param {{onOpen?:Function}} opts onOpen 传了才显示「打开编辑」，点了先关预览再回调。
 */
export async function openPaperPreview(paperId, { onOpen = null } = {}) {
  const paper = await compose.get(paperId);
  if (!paper) { toast('这张卷子找不到了，可能已被删除'); return; }

  const title = paper.title || '未命名试卷';
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal pp-modal" role="dialog" aria-modal="true" style="width:min(1500px,96vw);max-height:92vh">
      <div class="modal-head">
        <b>预览：${esc(title)}</b><span class="badge">${(paper.items ?? []).length} 题</span>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-pp-close>关闭</button>
      </div>
      <div class="modal-body" style="padding:0">
        <div class="pp-stage" data-pp-stage>
          <div class="pp-canvas" data-pp-canvas><div class="hint" style="padding:24px">正在整理卷面…</div></div>
        </div>
      </div>
      <div class="modal-foot">
        <span class="hint" style="margin:0">A3 标准卷 · 与试卷归档同款卷面</span>
        <span class="spacer"></span>
        <span class="hint" style="margin:0">缩放</span>
        <button class="btn btn-xs" data-pp-zoom-out title="缩小">−</button>
        <span class="mono" data-pp-zoom-label style="min-width:46px;text-align:center">100%</span>
        <button class="btn btn-xs" data-pp-zoom-in title="放大">＋</button>
        <button class="btn btn-xs" data-pp-fit title="适应窗口宽度">适应宽度</button>
        ${onOpen ? '<button class="btn btn-xs" data-pp-open>打开编辑</button>' : ''}
      </div>
      <style>${PREVIEW_CSS}${MODAL_CSS}</style>
    </div>`;
  document.body.appendChild(back);

  const stage = back.querySelector('[data-pp-stage]');
  const canvas = back.querySelector('[data-pp-canvas]');
  const zoomLabel = back.querySelector('[data-pp-zoom-label]');
  const viewer = mountPaperViewer({
    stage, canvas, zoomLabel, zoom: initialZoom(ZOOM_KEY, 100), zoomKey: ZOOM_KEY,
  });
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    viewer.destroy();
    back.remove();
  };
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelector('[data-pp-close]')?.addEventListener('click', close);
  back.querySelector('[data-pp-open]')?.addEventListener('click', () => { close(); onOpen?.(); });
  back.querySelector('[data-pp-zoom-in]')?.addEventListener('click', () => viewer.applyZoom(viewer.zoom + 0.15));
  back.querySelector('[data-pp-zoom-out]')?.addEventListener('click', () => viewer.applyZoom(viewer.zoom - 0.15));
  back.querySelector('[data-pp-fit]')?.addEventListener('click', () => viewer.fit());
  document.addEventListener('keydown', onKey);

  try {
    const questions = await compose.previewQuestions(paper);
    const h = paper.header ?? {};
    const meta = [
      h.subject ? `${h.subject}试卷` : '',
      h.duration ? `时间：${h.duration} 分钟` : '',
      h.totalScore ? `满分：${h.totalScore} 分` : '',
    ].filter(Boolean).join('　　');
    canvas.innerHTML = standardPaperHtml({
      title, meta, questions, answers: 'none', sizeToggle: false,
    });
    viewer.applyZoom(viewer.zoom, false);   // innerHTML 重来一遍，缩放倍数补回去
    stage.scrollTop = 0; stage.scrollLeft = 0;
  } catch (e) {
    canvas.innerHTML = `<div class="hint" style="padding:24px">卷面读取失败：${esc(humanError(e))}</div>`;
    toast(humanError(e, '预览失败'));
  }
}
