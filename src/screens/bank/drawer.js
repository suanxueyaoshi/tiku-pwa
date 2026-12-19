// 编辑抽屉的开关逻辑（从 bank.js 抽出来，控制文件长度）
/**
 * @param {{ el: HTMLElement, close: () => void }} opts
 *   close: 点遮罩 / 按 Esc 时执行（通常是"清空 editing 并重画"）
 */
export function makeDrawer({ el, close }) {
  let scrim = null;

  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  function open() {
    if (!scrim) {
      scrim = document.createElement('div');
      scrim.className = 'editor-scrim';
      scrim.addEventListener('click', () => close());
      document.body.appendChild(scrim);
    }
    document.addEventListener('keydown', onKey);
  }

  function shut() {
    scrim?.remove();
    scrim = null;
    el.querySelector('[data-editor]')?.classList.remove('editor-drawer');
    document.removeEventListener('keydown', onKey);
  }

  return { open, shut };
}
