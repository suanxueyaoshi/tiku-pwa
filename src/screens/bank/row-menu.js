// 题库表格/卡片的行内 ⋯ 菜单：表格用浮层，卡片展开在卡内
let popover = null;

function closePopover() {
  if (!popover) return;
  const { menu, home } = popover;
  menu.hidden = true;
  menu.onclick = null;
  if (home.parent?.isConnected) {
    home.parent.insertBefore(menu, home.next);
    menu.setAttribute('style', home.style);
  } else {
    menu.remove();
  }
  popover = null;
}

function openPopover(menu, btn) {
  closePopover();
  const home = { parent: menu.parentNode, next: menu.nextSibling, style: menu.getAttribute('style') };
  const r = btn.getBoundingClientRect();
  const width = 156;
  document.body.appendChild(menu);
  menu.hidden = false;
  menu.style.cssText = `position:fixed;z-index:9999;width:${width}px;max-height:calc(100vh - 16px);overflow:auto;background:#fff;border:1px solid var(--line);border-radius:10px;padding:4px;box-shadow:0 8px 24px rgba(0,0,0,.14)`;
  menu.querySelectorAll('button').forEach((b) => {
    b.style.width = '100%';
    b.style.justifyContent = 'flex-start';
    b.style.fontSize = 'var(--f-xs)';
    b.style.padding = '5px 7px';
  });
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, r.right - width))}px`;
  menu.style.top = `${Math.max(8, Math.min(window.innerHeight - 180, r.bottom + 4))}px`;
  menu.onclick = (e) => { if (e.target.closest('button')) setTimeout(closePopover, 0); };
  popover = { menu, home };
}

export function wireRowMenus(el) {
  closePopover();

  el.querySelectorAll('[data-row-more]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const card = btn.closest('[data-card-id]');
    const menu = card?.querySelector('[data-row-menu]') || btn.nextElementSibling;
    if (!menu) return;
    const wasOpen = !menu.hidden;
    closePopover();
    el.querySelectorAll('[data-row-menu]').forEach((m) => { m.hidden = true; });
    if (wasOpen) return;
    if (card) {
      menu.hidden = false;
    } else {
      openPopover(menu, btn);
    }
  }));

  if (el.__rowMenuOutside) return;
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-row-more]') || e.target.closest('[data-row-menu]')) return;
    closePopover();
    el.querySelectorAll('[data-row-menu]').forEach((m) => { m.hidden = true; });
  });
  window.addEventListener('scroll', () => {
    closePopover();
    el.querySelectorAll('[data-row-menu]').forEach((m) => { m.hidden = true; });
  }, { passive: true });
  el.__rowMenuOutside = true;
}
