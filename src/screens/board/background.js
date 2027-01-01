// 电子黑板：底图处理（从 board.js 拆出）
import * as board from '../../modules/board/index.js';
import { toast } from '../../modules/shell/index.js';

/** 工厂：注入画布/状态与重绘、信息栏回写函数，返回底图相关函数集合（函数体从 board.js 原样搬来）。 */
export function createBackground({ state, el, canvas, redraw, updateInfo }) {
  /** 把"底图文字"（一键上黑板送过来的题）重新画到背景层 */
  function renderBgHtml() {
    const layer = el.querySelector('[data-bglayer]');
    if (!layer) return;
    // 备份/同步回放不一定经过 setBackgroundHtml；显示前必须重新清洗。
    const safeBgHtml = state.bgHtml?.html ? board.normalizeBackgroundHtml(state.bgHtml) : null;
    if (safeBgHtml) {
      layer.innerHTML = safeBgHtml.html;
      layer.style.width = safeBgHtml.width + 'px';
      layer.style.height = safeBgHtml.height + 'px';
      layer.style.transform = `translate(${state.view.x}px, ${state.view.y}px) scale(${state.view.scale})`;
    } else {
      layer.innerHTML = '';
      layer.style.width = '0';
      layer.style.height = '0';
    }
  }

  function loadBgImage(bg) {
    state.bg = bg;
    state.bgImage = null;
    if (!bg?.dataUrl) return;
    const img = new Image();
    img.onload = () => { state.bgImage = img; redraw(); };
    img.src = bg.dataUrl;
  }

  function readImageFile(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => {
        const img = new Image();
        img.onload = () => resolve({ dataUrl: fr.result, width: img.naturalWidth, height: img.naturalHeight, name: file.name });
        img.onerror = () => reject(new Error('这张图打不开'));
        img.src = fr.result;
      };
      fr.onerror = () => reject(new Error('读文件失败'));
      fr.readAsDataURL(file);
    });
  }

  async function useBackground(bg) {
    // 先记住换之前的样子：撤销时能退回上一张图（或退回"没有图"）
    state.history.push({ type: 'bg', prevImage: state.bg ?? null, prevHtml: state.bgHtml ?? null });
    await board.setBackground(state.boardId, bg);
    loadBgImage(bg);
    const rect = canvas.getBoundingClientRect();
    state.view = board.fitView(bg, { width: rect.width, height: rect.height });
    await board.setView(state.boardId, state.view).catch(() => {});
    redraw(); updateInfo();
    el.querySelector('[data-rmbg]').hidden = false;
    toast('底图已铺上，可以直接在上面圈画');
  }

  /** 全览：把「所有笔迹 + 底图」一次框进屏幕。写到屏幕外找不回来时按这个。 */
  async function fitAll() {
    const rect = canvas.getBoundingClientRect();
    const box = board.contentBox(state.strokes, { bg: state.bg, bgHtml: state.bgHtml });
    state.view = box ? board.fitBox(box, { width: rect.width, height: rect.height }) : { x: 0, y: 0, scale: 1 };
    await board.setView(state.boardId, state.view).catch(() => {});
    redraw();
    updateInfo();
  }

  return { renderBgHtml, loadBgImage, readImageFile, useBackground, fitAll };
}
