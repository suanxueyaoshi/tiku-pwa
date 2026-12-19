// 页面骨架件：标题栏、工具栏、空状态、弹窗、异步三态。
// 目的：页面不再各写一套 <h1 class="h1">、内联 max-width、自拼 modal。
// 约定：title / desc 由调用方给纯文本（这里转义）；lede / actions / body 允许 HTML（调用方负责转义）。
import { esc } from './util.js';
import { humanError } from './errors.js';
import { createProgress } from './progress.js';

/** 页面标题栏：统一 h1 + lede + 右侧操作 */
export function pageHeader({ title, lede = '', actions = '' } = {}) {
  return `<div class="page-head">
    <div class="page-head-main">
      <h1 class="h1">${esc(title)}</h1>
      ${lede ? `<p class="lede">${lede}</p>` : ''}
    </div>
    ${actions ? `<div class="row" style="gap:6px;flex-wrap:wrap">${actions}</div>` : ''}
  </div>`;
}

/** 工具栏：左右两簇按钮，窄屏自动换行 */
export function toolbar({ left = '', right = '' } = {}) {
  return `<div class="toolbar">
    <div class="row" style="gap:6px;flex-wrap:wrap">${left}</div>
    <span class="spacer"></span>
    <div class="row" style="gap:6px;flex-wrap:wrap">${right}</div>
  </div>`;
}

/** 空状态：标题 + 说明 + 一个下一步动作（不要再用 toast 代替空状态） */
export function emptyState({ title = '这里还是空的', desc = '', action = '' } = {}) {
  return `<div class="empty-state">
    <div class="empty-title">${esc(title)}</div>
    ${desc ? `<p class="empty-desc">${esc(desc)}</p>` : ''}
    ${action ? `<div class="row" style="justify-content:center;gap:8px;margin-top:12px">${action}</div>` : ''}
  </div>`;
}

/**
 * 统一弹窗：role/aria、Esc 关闭、Tab 焦点陷阱。
 * 返回 { close, root, $, $$ }，调用方自己绑按钮事件。
 */

/**
 * 异步三态：加载中 → 内容 / 错误（可重试）。
 * fn 返回 HTML 字符串则写入 host；返回 undefined 则视为自己渲染。
 */
export async function renderAsync(host, fn, { loading = '正在加载…', retry = null } = {}) {
  if (!host) return false;
  host.innerHTML = `<div class="empty-state"><div class="empty-desc">${esc(loading)}</div></div>`;
  createProgress(host).busy(loading);
  try {
    const html = await fn();
    if (typeof html === 'string') host.innerHTML = html;
    return true;
  } catch (e) {
    host.innerHTML = `<div class="empty-state">
      <div class="empty-title">没读出来</div>
      <p class="empty-desc">${esc(humanError(e))}</p>
      ${retry ? '<div class="row" style="justify-content:center;margin-top:12px"><button class="btn" type="button" data-retry>重试</button></div>' : ''}
    </div>`;
    if (retry) host.querySelector('[data-retry]')?.addEventListener('click', retry);
    return false;
  }
}
