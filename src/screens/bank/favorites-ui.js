// 收藏/最近按钮：把状态切换和按钮刷新放在这里，避免 bank.js 继续变长。
import { toggleFav } from './favorites.js';

export function wireOnlyTabs({ el, state, refresh }) {
  el.querySelectorAll('[data-only]').forEach((b) => {
    b.setAttribute('aria-pressed', String(state.only === b.dataset.only));
    b.addEventListener('click', async () => {
      state.only = state.only === b.dataset.only ? '' : b.dataset.only;
      state.page = 0;
      el.querySelectorAll('[data-only]').forEach((x) => x.setAttribute('aria-pressed', String(state.only === x.dataset.only)));
      await refresh();
    });
  });
}

export function wireFavButtons({ el, refresh, toast }) {
  el.querySelectorAll('[data-fav]').forEach((b) => b.addEventListener('click', async () => {
    const on = toggleFav(b.dataset.fav);
    toast(on ? '已收藏' : '已取消收藏');
    await refresh();
  }));
}
