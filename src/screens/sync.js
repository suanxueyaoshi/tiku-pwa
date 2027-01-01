// 多设备同步：文件包导出/合并，不依赖云。
import * as sync from '../modules/sync/index.js';
import { confirmAction, toastError } from '../ui/action.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { pageHeader } from '../ui/kit.js';

export const meta = { id: 'sync', title: '多设备同步', group: '设置', badge: '文件同步' };

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  el.innerHTML = pageHeader({
    title: '多设备同步',
    lede: '用文件把题库搬到另一台电脑 / 手机。不是实时云同步，但不需要服务器、不花流量费。',
  }) + `
    <div class="card">
      <h2>1. 在这台设备导出同步包</h2>
      <p style="color:var(--ink-2);font-size:var(--f-sm);margin:0 0 10px">把导出的 zip 发到另一台设备（微信/U盘/网盘都行）。</p>
      <button class="btn btn-primary" data-export>导出同步包</button>
      <span data-exp style="font-size:var(--f-sm);color:var(--ink-2);margin-left:8px"></span>
    </div>

    <div class="card">
      <h2>2. 在另一台设备合并</h2>
      <p style="color:var(--ink-2);font-size:var(--f-sm);margin:0 0 10px">同 id 的题按更新时间保留新的；旧数据不会被空包覆盖。</p>
      <input type="file" accept=".zip" data-file style="font-size:var(--f-sm)">
      <button class="btn btn-primary" data-merge disabled style="margin-left:8px">先校验并合并</button>
      <div data-out style="margin-top:12px"></div>
    </div>

    <div class="card">
      <h2>说明</h2>
      <p style="color:var(--ink-2);font-size:var(--f-sm);margin:0">
        这是「手动文件同步」：两台设备各导一次、合一次，不需要账号。要自动同步到云端，去「云同步」页登录后推送/拉取。
      </p>
    </div>`;

  let bytes = null;
  el.querySelector('[data-export]').addEventListener('click', async () => {
    try {
      const r = await sync.exportPackage();
      const blob = new Blob([r.bytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = r.fileName; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      el.querySelector('[data-exp]').textContent = `已导出 ${(r.bytes.length / 1024).toFixed(0)} KB`;
    } catch (e) { toastError(e); }
  });

  el.querySelector('[data-file]').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    bytes = f ? new Uint8Array(await f.arrayBuffer()) : null;
    el.querySelector('[data-merge]').disabled = !bytes;
    el.querySelector('[data-out]').innerHTML = f ? `<span class="badge">已选 ${esc(f.name)}</span>` : '';
  });

  el.querySelector('[data-merge]').addEventListener('click', async () => {
    if (!bytes) return;
    if (!(await confirmAction('合并会写入本机已有题库；同 id 保留更新时间较新的。继续？', { title: '合并题库', okText: '合并' }))) return;
    const btn = el.querySelector('[data-merge]');
    btn.disabled = true; btn.textContent = '合并中…';
    try {
      const r = await sync.mergePackage(bytes);
      const lines = Object.entries(r.merged).filter(([, n]) => n).map(([t, n]) => `${t} +${n}`).join('，') || '没有新增';
      if (r.partialFailures?.length) {
        const details = r.partialFailures.map((item) =>
          `<li>${esc(item.table)} / ${esc(item.id)}：${esc(item.code)} — ${esc(item.message)}</li>`
        ).join('');
        el.querySelector('[data-out]').innerHTML =
          `<div class="badge bad"><span class="dot bad"></span>部分合并，不能视为全部成功</div><p style="font-size:var(--f-sm);margin:8px 0 0">已合并：${esc(lines)}</p><p>失败 ${r.partialFailures.length} 项：</p><ul style="color:var(--bad);font-size:var(--f-sm)">${details}</ul>`;
        toast(`部分合并：${r.partialFailures.length} 项失败，请查看清单`, 7000);
      } else {
        el.querySelector('[data-out]').innerHTML = `<div class="badge ok"><span class="dot ok"></span>合并完成</div><p style="font-size:var(--f-sm);margin:8px 0 0">${esc(lines)}</p>`;
        toast('同步合并完成', 4000);
      }
    } catch (e) {
      el.querySelector('[data-out]').innerHTML = `<span class="badge bad"><span class="dot bad"></span>${esc(humanError(e))}</span>`;
    } finally {
      btn.disabled = false; btn.textContent = '先校验并合并';
    }
  });
}
