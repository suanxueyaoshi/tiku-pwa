// 校对页批量任务统一反馈面板（从 proof.js 拆出）
import { esc } from '../../ui/util.js';
import { toast } from '../../modules/shell/index.js';

/** 批量任务统一反馈：成功数 / 失败清单 / 重试 / 关闭。禁止在循环里静默 catch。 */
export function showBatchResult({ host, title, ok, failed, retry, onReload }) {
  if (!host) return;
  const paint = (succeeded, failedList) => {
    if (!failedList.length) { host.innerHTML = ''; return; }
    host.innerHTML = `
        <div class="card" style="margin-top:12px;border-color:var(--bad)">
          <div class="row" style="gap:8px">
            <b>${esc(title)}：成功 ${succeeded} 条，失败 ${failedList.length} 条</b>
            <span class="spacer"></span>
            <button class="btn btn-xs btn-primary" data-retry-failed>重试失败项</button>
            <button class="btn btn-xs" data-close-result>知道了</button>
          </div>
          <ul style="margin:8px 0 0;padding-left:20px;font-size:var(--f-sm);color:var(--ink-2)">
            ${failedList.map((f) => `<li>第 ${esc(String(f.no ?? f.entityId ?? '?'))} 条：${esc(f.reason)}</li>`).join('')}
          </ul>
        </div>`;
    host.querySelector('[data-close-result]')?.addEventListener('click', () => { host.innerHTML = ''; });
    host.querySelector('[data-retry-failed]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '重试中…';
      const still = await retry(failedList).catch(() => failedList);
      paint(succeeded + (failedList.length - still.length), still);
      toast(still.length ? `还有 ${still.length} 条没成功` : '失败项已全部重试成功');
      onReload();
    });
  };
  paint(ok, failed);
}
