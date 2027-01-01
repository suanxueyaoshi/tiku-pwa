// 回收站：删掉的题都在这儿，可以挑着恢复，也可以彻底删掉
import * as data from '../modules/data/index.js';
import * as search from '../modules/search/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { confirmAction, toastError } from '../ui/action.js';
import { humanError } from '../ui/errors.js';

export const meta = { id: 'trash', title: '回收站', group: '设置', badge: '可恢复' };

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = `
    <h1 class="h1">回收站</h1>
    <p class="lede">删掉的题先放这儿，随时能恢复。只有在这里点「彻底删除」才会真没了。</p>

    <div class="card">
      <div class="row">
        <span class="badge" data-count></span>
        <span class="spacer"></span>
        <input data-keyword placeholder="搜题干" style="padding:8px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;width:200px">
        <button class="btn" data-reload>刷新</button>
        <button class="btn" data-empty style="color:#b42318">清空回收站</button>
      </div>
      <div data-list style="margin-top:12px"></div>
    </div>`;

  async function load() {
    const rows = await data.trash('question').catch(() => []);
    const kw = el.querySelector('[data-keyword]').value.trim();
    const list = kw ? rows.filter((r) => String(r.stem ?? '').includes(kw)) : rows;

    el.querySelector('[data-count]').textContent = `${rows.length} 道已删`;
    el.querySelector('[data-empty]').disabled = rows.length === 0;

    el.querySelector('[data-list]').innerHTML = list.length ? `
      <table>
        <thead><tr><th>题干</th><th style="width:110px">题型</th><th style="width:150px">删除时间</th><th style="width:190px">操作</th></tr></thead>
        <tbody>
        ${list.map((r) => `<tr>
          <td style="white-space:normal;word-break:break-word">${esc(String(r.stem ?? '').slice(0, 120))}</td>
          <td>${esc(typeName(r.type))}</td>
          <td class="mono">${r.deletedAt ? new Date(r.deletedAt).toLocaleString('zh-CN') : '—'}</td>
          <td class="row" style="gap:4px">
            <button class="btn btn-xs" data-restore="${esc(r.id)}">恢复</button>
            <button class="btn btn-xs danger" data-purge="${esc(r.id)}">彻底删除</button>
          </td>
        </tr>`).join('')}
        </tbody>
      </table>` : `<p style="color:var(--ink-3);margin:0">${kw ? '没搜到' : '回收站是空的'}</p>`;

    el.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
      try {
        await data.restore('question', b.dataset.restore);
        const restored = await data.get('question', b.dataset.restore);
        if (restored) await search.indexQuestion(restored);
        toast('已恢复：回题库了');
        await load();
      } catch (err) { toastError(err); }
    }));

    el.querySelectorAll('[data-purge]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmAction('彻底删除这道题？\n\n这一步不能撤销了。', { title: '彻底删除', okText: '删除' }))) return;
      await search.removeIndex(b.dataset.purge);
      await data.hardDelete('question', b.dataset.purge);
      toast('已彻底删除');
      await load();
    }));
  }

  function typeName(t) {
    return ({ choice: '选择', multi: '多选', fill: '填空', solve: '解答', judge: '判断', material: '材料' })[t] ?? (t ?? '—');
  }

  el.querySelector('[data-reload]').addEventListener('click', load);
  el.querySelector('[data-keyword]').addEventListener('input', () => { clearTimeout(el.__t); el.__t = setTimeout(load, 250); });
  el.querySelector('[data-empty]').addEventListener('click', async () => {
    if (!(await confirmAction('清空回收站？这里面的题会永久删除。', { title: '清空回收站', okText: '继续' }))) return;
    if (!(await confirmAction('真的确定？第二次确认：永久删除，无法恢复。', { title: '再次确认', okText: '永久删除' }))) return;
    try {
      const { emptyTrash } = await import('../modules/migrate/index.js');
      const r = await emptyTrash();
      const skipped = r.blocked?.length ?? 0;
      toast(skipped ? `已删除 ${r.removed} 道；另有 ${skipped} 道仍被试卷或讲义引用，已保留` : `已清空（${r.removed ?? r.cleared ?? 0} 道）`);
      await load();
    } catch (err) { toastError(err); }
  });

  await load();
}
