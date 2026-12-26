// 备份与恢复（管理员）：把整库打包成 zip，或从 zip 恢复
import * as migrate from '../modules/migrate/index.js';
import { confirmAction, toastError } from '../ui/action.js';
import { CONFIRM } from '../ui/copy.js';
import * as data from '../modules/data/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { createProgress } from '../ui/progress.js';

export const meta = { id: 'backup', title: '备份与恢复', group: '设置', badge: '管理员' };


export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  if (s.role !== 'admin') {
    el.innerHTML = `<h1 class="h1">备份与恢复</h1>
      <div class="card"><p style="margin:0;color:var(--ink-2)">只有管理员能备份/恢复整库。你现在是「${s.user.role}」。</p></div>`;
    return;
  }

  el.innerHTML = `
    <h1 class="h1">备份与恢复</h1>
    <p class="lede">你的题只存在这台电脑的浏览器里。<b>清缓存就没了</b> —— 所以请定期导出一份。</p>

    <div class="card">
      <h2>导出备份</h2>
      <div class="row">
        <input data-note placeholder="备注（可空），如：十月月考录完" style="width:260px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">
        <button class="btn btn-primary" data-export>导出 zip</button>
        <span data-exp style="font-size:var(--f-sm);color:var(--ink-2)"></span>
      </div>
      <div data-export-progress></div>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:10px 0 0">
        包里有四个文件：<code>db.json</code>（全部数据）、<code>查看备份.html</code>（双击就能看题，不用装软件）、
        <code>manifest.json</code>（校验码）、<code>说明书.txt</code>。
      </p>
    </div>

    <div class="card">
      <h2>从备份恢复</h2>
      <div class="row">
        <input type="file" accept=".zip" data-file style="font-size:var(--f-sm)">
        <button class="btn" data-check disabled>先校验</button>
        <button class="btn btn-primary" data-restore disabled>恢复（覆盖当前数据）</button>
      </div>
      <div data-check-out style="margin-top:12px"></div>
      <div data-restore-progress></div>
    </div>

    <div class="card">
      <h2>为什么必须定期备份</h2>
      <table>
        <thead><tr><th>会发生什么</th><th>后果</th></tr></thead>
        <tbody>
          <tr><td>清浏览器缓存 / 换浏览器 / 无痕模式</td><td><b>数据全没</b></td></tr>
          <tr><td>电脑坏了、换电脑</td><td>没备份就找不回来</td></tr>
          <tr><td>iOS 长期不打开网页</td><td>系统可能回收本地存储</td></tr>
        </tbody>
      </table>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:10px 0 0">
        建议：每周导一次，存到网盘或 U 盘。<b>两份才算备份。</b>
      </p>
    </div>`;

  let pending = null;

  const exportP = createProgress(el.querySelector('[data-export-progress]'));
  el.querySelector('[data-export]').addEventListener('click', async () => {
    const note = el.querySelector('[data-note]').value.trim();
    const btn = el.querySelector('[data-export]');
    btn.disabled = true;
    exportP.busy('正在打包整库…（题越多越久，别关页面）');
    try {
      const r = await migrate.exportBackup({ label: note });
      // 记下备份时间：首页会检查，超过 7 天提醒一次
      await data.put('settings', { id: 'backup:lastExport', value: Date.now() }).catch(() => {});
      const blob = new Blob([r.bytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = r.fileName; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      const c = r.manifest.counts;
      el.querySelector('[data-exp]').textContent =
        `已导出：${c.question} 道题 / ${c.paper} 张卷（${(r.bytes.length / 1024).toFixed(0)} KB）`;
      exportP.done(`导出完成：${c.question} 道题 / ${c.paper} 张卷`);
    } catch (err) { exportP.fail('导出失败：' + humanError(err)); toastError(err); }
    finally { btn.disabled = false; }
  });

  el.querySelector('[data-file]').addEventListener('change', () => {
    el.querySelector('[data-check]').disabled = !el.querySelector('[data-file]').files[0];
    el.querySelector('[data-restore]').disabled = true;
    el.querySelector('[data-check-out]').innerHTML = '';
    pending = null;
  });

  el.querySelector('[data-check]').addEventListener('click', async () => {
    const file = el.querySelector('[data-file]').files[0];
    if (!file) return;
    const checkP = createProgress(el.querySelector('[data-restore-progress]'));
    checkP.busy('正在读备份包并校验…');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const r = await migrate.validateBackup(bytes);
      const c = r.manifest.counts ?? {};
      el.querySelector('[data-check-out]').innerHTML = `
        <div class="badge ${r.ok ? 'ok' : 'bad'}"><span class="dot ${r.ok ? 'ok' : 'bad'}"></span>${r.ok ? '校验通过' : '校验失败'}</div>
        ${r.errors.length ? `<ul style="color:var(--bad);font-size:var(--f-sm)">${r.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
        <table style="margin-top:10px">
          <thead><tr><th>内容</th><th>条数</th></tr></thead>
          <tbody>
            <tr><td>题目</td><td>${c.question ?? 0}</td></tr>
            <tr><td>卷子</td><td>${c.paper ?? 0}</td></tr>
            <tr><td>班级</td><td>${c.class ?? 0}</td></tr>
            <tr><td>账号</td><td>${c.user ?? 0}</td></tr>
          </tbody>
        </table>
        <p style="color:var(--ink-3);font-size:var(--f-xs);margin:8px 0 0">
          导出时间：${new Date(r.manifest.exportedAt).toLocaleString('zh-CN')}　导出人：${esc(r.manifest.exportedBy || '—')}　校验码 ${esc(r.manifest.checksum ?? '—')}
        </p>`;
      if (r.ok) {
        pending = bytes;
        el.querySelector('[data-restore]').disabled = false;
        checkP.done('校验通过，可以恢复');
      } else checkP.fail('校验失败，这份包不能用');
    } catch (err) {
      checkP.fail('校验失败：' + humanError(err));
      el.querySelector('[data-check-out]').innerHTML = `<span class="badge bad"><span class="dot bad"></span>${esc(humanError(err))}</span>`;
    }
  });

  el.querySelector('[data-restore]').addEventListener('click', async () => {
    if (!pending) return;
    const ok = await confirmAction(CONFIRM.restoreBackup, { title: '恢复备份', okText: '恢复' });
    if (!ok) return;
    const restoreP = createProgress(el.querySelector('[data-restore-progress]'));
    const btn = el.querySelector('[data-restore]');
    btn.disabled = true;
    restoreP.busy('正在恢复整库…（覆盖当前数据，别关页面）');
    try {
      const r = await migrate.restoreBackup(pending);
      const c = r.restored;
      if (r.partialFailures?.length) {
        const details = r.partialFailures.map((item) =>
          `<li>${esc(item.table)} / ${esc(item.id)}：${esc(item.code)} — ${esc(item.message)}</li>`
        ).join('');
        restoreP.fail(`恢复部分完成：另有 ${r.partialFailures.length} 项失败，请查看清单。`);
        el.querySelector('[data-check-out]').innerHTML +=
          `<div class="badge bad">部分恢复，不能视为全部成功</div><ul style="color:var(--bad);font-size:var(--f-sm)">${details}</ul>`;
        toast(`部分恢复：${r.partialFailures.length} 项失败，请查看明细`, 7000);
      } else {
        toast(`已恢复：${c.question ?? 0} 道题 / ${c.paper ?? 0} 张卷`, 5000);
        restoreP.done(`已恢复：${c.question ?? 0} 道题 / ${c.paper ?? 0} 张卷`);
        el.querySelector('[data-check-out]').innerHTML +=
          `<p style="color:var(--ok);font-size:var(--f-sm);margin-top:10px">已恢复完成，建议刷新页面。</p>`;
      }
    } catch (err) { restoreP.fail('恢复失败：' + humanError(err)); toastError(err); }
    finally { btn.disabled = false; }
  });
}
