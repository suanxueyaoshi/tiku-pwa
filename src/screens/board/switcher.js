// 电子黑板：切换黑板弹窗（从 board.js 拆出）
import * as board from '../../modules/board/index.js';
import { esc } from '../../ui/util.js';
import { confirmAction, toastError } from '../../ui/action.js';
import { toast, goScreen } from '../../modules/shell/index.js';

function boardTime(t) {
  try { return new Date(t ?? Date.now()).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  catch { return ''; }
}

/** 工厂：注入当前黑板状态与「离开前落盘」回写函数，返回无参 openBoardSwitcher。
 *  面板继续用全站统一的 .modal-back / .modal；删除按钮的 disabled 防连点与 finally 解锁保持原样。 */
export function createBoardSwitcher({ state, flushSave }) {
  // 切换黑板：直接点名字，不用输序号
  async function openBoardSwitcher() {
    const list = await board.list().catch(() => []);
    if (!list.length) { toast('还没有黑板，先点「新开一块」'); return; }
    // 用全站统一的 .modal-back / .modal：自己写 z-index:9998 会把后面的确认框压住，
    // 表现就是「删除点好几下才生效」（第一下弹出被盖住的确认框，第二下点了背景）。
    const mask = document.createElement('div');
    mask.className = 'modal-back';
    mask.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(620px,95vw);max-height:82vh">
      <div class="modal-head"><b>切换黑板</b><span class="badge">${list.length} 块</span><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
      <div class="modal-body">
        <p class="hint" style="margin:0 0 10px">点黑板名字就打开；当前这块带「当前」标记。</p>
        ${list.map((b) => `<div class="row" style="width:100%;gap:8px;padding:8px 10px;margin-bottom:6px;border:1px solid var(--line);border-radius:10px;background:${b.id === state.boardId ? 'var(--brand-soft)' : '#fff'}">
          <button data-open="${esc(b.id)}" style="flex:1;min-width:0;text-align:left;border:none;background:transparent;cursor:pointer;padding:2px 0;font:inherit;color:inherit">
            <b>${esc(b.title || '黑板')}</b>
            <span class="hint" style="display:block;margin-top:2px">${boardTime(b.updatedAt)} · ${(b.strokes ?? []).length} 笔${b.context?.title ? ' · ' + esc(b.context.title) : ''}</span>
          </button>
          ${b.id === state.boardId ? '<span class="badge ok">当前</span>' : ''}
          <button class="btn btn-xs danger" data-del-board="${esc(b.id)}" title="删除这块黑板" style="min-width:56px;min-height:32px">删除</button>
        </div>`).join('')}
      </div>
    </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.querySelector('[data-close]').addEventListener('click', close);
    mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
    mask.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', async () => {
      await flushSave();
      close();
      await goScreen('board', { boardId: b.dataset.open });
    }));
    mask.querySelectorAll('[data-del-board]').forEach((b) => b.addEventListener('click', async () => {
      if (b.disabled) return;
      const id = b.dataset.delBoard;
      const title = list.find((x) => x.id === id)?.title || '这块黑板';
      // 确认框开着的时候把按钮锁住：不然连点会叠出好几个确认框
      b.disabled = true;
      try {
        const ok = await confirmAction(`删除「${title}」？删了就找不回来了（当前题目 / 笔迹会一起删）。`, { title: '删除黑板', okText: '删除' });
        if (!ok) return;
        await board.remove(id);
        close();
        if (id === state.boardId) await goScreen('board');
        else await openBoardSwitcher();
        toast('已删除黑板');
      } catch (err) {
        toastError(err, 5000);
      } finally {
        b.disabled = false;
      }
    }));
  }
  return openBoardSwitcher;
}
