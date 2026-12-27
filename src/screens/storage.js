// 存储清理：看空间、删旧文件。**题目一张都不会动**。
import * as migrate from '../modules/migrate/index.js';
import * as data from '../modules/data/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { confirmAction, toastError } from '../ui/action.js';

export const meta = { id: 'storage', title: '存储清理', group: '设置', badge: '只删文件' };

const MB = (n) => `${(Number(n) / 1048576).toFixed(1)} MB`;
const KB = (n) => (Number(n) >= 1048576 ? MB(n) : `${Math.round(Number(n) / 1024)} KB`);

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = `
    <h1 class="h1">存储清理</h1>
    <p class="lede"><b>这里只会删"文件"</b>（课本、导入的原文档、板书），<b>题目、卷子、班级一张都不会动</b>。</p>
    <div data-body><span class="badge">读取中…</span></div>`;

  await paint();

  async function paint() {
    const body = el.querySelector('[data-body]');
    const st = await migrate.storageStats().catch(() => null);
    const files = await migrate.listFiles('textbook').catch(() => []);
    const docs = await migrate.listFiles('sourceDoc').catch(() => []);
    const boards = await migrate.listBoards().catch(() => []);
    const trash = await migrate.trashStats().catch(() => ({ count: 0 }));
    const persist = await data.persistenceStatus().catch(() => ({ supported: false, persisted: false }));

    const used = st?.usage ?? 0;
    const quota = st?.quota ?? 0;
    const pct = quota ? Math.min(100, Math.round((used / quota) * 100)) : 0;

    body.innerHTML = `
      <div class="card">
        <div class="row" style="margin-bottom:8px">
          <b>空间占用</b>
          <span class="badge">${quota ? `${MB(used)} / ${MB(quota)}（${pct}%）` : '浏览器没给配额信息'}</span>
        </div>
        ${quota ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}
        <table style="margin-top:12px">
          <thead><tr><th>内容</th><th style="width:90px">数量</th><th style="width:110px">占用</th></tr></thead>
          <tbody>
            <tr><td>电子课本文件</td><td>${st?.tables?.textbook?.count ?? 0}</td><td>${KB(st?.tables?.textbook?.bytes ?? 0)}</td></tr>
            <tr><td>导入的原文档</td><td>${st?.tables?.sourceDoc?.count ?? 0}</td><td>${KB(st?.tables?.sourceDoc?.bytes ?? 0)}</td></tr>
            <tr><td>黑板</td><td>${boards.length}</td><td>${KB(boards.reduce((n, b) => n + b.bytes, 0))}</td></tr>
            <tr><td><b>题目</b>（不会在这里删）</td><td>${st?.tables?.question?.count ?? 0}</td><td>${KB(st?.tables?.question?.bytes ?? 0)}</td></tr>
          </tbody>
        </table>
        <div class="row" style="margin-top:10px">
          <b>本机存储保护</b>
          <span class="badge ${persist.persisted ? 'ok' : ''}">${persist.persisted ? '已受保护' : persist.supported ? '未受保护（建议装到桌面）' : '浏览器不支持'}</span>
        </div>
      </div>

      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <b>电子课本文件</b><span class="badge">${files.length} 个</span>
          <span class="spacer"></span>
          <button class="btn" data-prune="textbook">清理全部课本文件</button>
        </div>
        ${files.length ? tableOf(files, 'textbook') : '<p style="color:var(--ink-3);margin:0">没有课本文件。</p>'}
      </div>

      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <b>导入的原文档</b>
          <span class="badge">${docs.length} 个</span>
          <span style="color:var(--ink-3);font-size:var(--f-xs)">（导入 Word 时存的原件，删了不影响已入库的题）</span>
          <span class="spacer"></span>
          <button class="btn" data-prune="sourceDoc">清理 30 天前的</button>
        </div>
        ${docs.length ? tableOf(docs, 'sourceDoc') : '<p style="color:var(--ink-3);margin:0">没有原文档。</p>'}
      </div>

      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <b>黑板</b><span class="badge">${boards.length} 块</span>
          <span class="spacer"></span>
        </div>
        ${boards.length ? `<table>
          <thead><tr><th>名称</th><th style="width:90px">笔迹</th><th style="width:100px">底图</th><th style="width:90px">操作</th></tr></thead>
          <tbody>${boards.map((b) => `<tr>
            <td>${esc(b.name)}</td>
            <td>${b.strokes} 笔</td>
            <td>${KB(b.bytes)}</td>
            <td><button class="btn" data-delboard="${esc(b.id)}">删除</button></td>
          </tr>`).join('')}</tbody>
        </table>` : '<p style="color:var(--ink-3);margin:0">没有黑板。</p>'}
      </div>

      <div class="card">
        <div class="row">
          <b>回收站</b>
          <span class="badge">${trash.count} 道已删题目</span>
          <span class="spacer"></span>
          <button class="btn" data-trash ${trash.count ? '' : 'disabled'}>彻底清空回收站</button>
        </div>
        <p style="color:var(--ink-3);font-size:var(--f-xs);margin:8px 0 0">
          回收站里的题已经不在题库里了。清空会<b>永久删除</b>它们——只有你点两次确认才会执行。
        </p>
      </div>`;

    body.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmAction('删除这个文件？（题目不受影响）', { title: '删除文件', okText: '删除' }))) return;
      try {
        await migrate.deleteFile(b.dataset.del, b.dataset.id);
        await paint();
      } catch (err) { toastError(err, 6000); }
    }));

    body.querySelectorAll('[data-prune]').forEach((b) => b.addEventListener('click', async () => {
      const table = b.dataset.prune;
      const days = table === 'sourceDoc' ? 30 : 0;
      const label = table === 'textbook' ? '全部课本文件' : '30 天前的原文档';
      if (!(await confirmAction(`清理${label}？\n题目、卷子、班级都不会动。`, { title: '清理文件', okText: '清理' }))) return;
      try {
        const r = await migrate.pruneFiles(table, { olderThanDays: days });
        toast(`清了 ${r.removed} 个，释放约 ${KB(r.bytes)}${r.skipped ? `；跳过 ${r.skipped} 个仍被题目/草稿引用的原件` : ''}`, r.skipped ? 7000 : 3500);
        await paint();
      } catch (err) { toastError(err, 6000); }
    }));

    body.querySelectorAll('[data-delboard]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmAction('删除这块黑板？（题目不受影响）', { title: '删除黑板', okText: '删除' }))) return;
      await migrate.deleteBoard(b.dataset.delboard);
      await paint();
    }));

    body.querySelector('[data-trash]').addEventListener('click', async () => {
      const t = await migrate.trashStats();
      if (!t.count) return;
      if (!(await confirmAction(`回收站里有 ${t.count} 道题，彻底删除后不能恢复。\n确定吗？`, { title: '清空回收站', okText: '继续' }))) return;
      if (!(await confirmAction('再确认一次：永久删除这些题？', { title: '再次确认', okText: '永久删除' }))) return;
      const r = await migrate.emptyTrash();
      toast(`已永久删除 ${r.removed} 道题`);
      await paint();
    });
  }

  function tableOf(list, table) {
    return `<table>
      <thead><tr><th>名称</th><th style="width:100px">大小</th><th style="width:90px">操作</th></tr></thead>
      <tbody>${list.slice(0, 50).map((f) => `<tr>
        <td>${esc(f.name)}</td>
        <td>${KB(f.size)}</td>
        <td><button class="btn" data-del="${table}" data-id="${esc(f.id)}">删除</button></td>
      </tr>`).join('')}</tbody>
    </table>${list.length > 50 ? `<p style="color:var(--ink-3);font-size:var(--f-xs);margin:6px 0 0">只显示前 50 个（共 ${list.length} 个）</p>` : ''}`;
  }
}
