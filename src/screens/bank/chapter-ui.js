// 教材章节：选择器 + 管理弹层（题库/校对共用）
import * as chapter from '../../modules/bank/chapter.js';
import * as bank from '../../modules/bank/index.js';
import { esc } from '../../ui/util.js';
import { toast } from '../../modules/shell/index.js';
import { confirmAction } from '../../ui/action.js';

/** 下拉选项：按"册"分组；章本身也能选（筛整章） */
export function chapterOptionsHtml(rows, selected = '', { placeholder = '全部章节' } = {}) {
  const sel = String(selected ?? '');
  const volumes = new Map();
  for (const r of rows ?? []) {
    const textbook = String(r.textbook ?? chapter.DEFAULT_TEXTBOOK ?? '人教A版');
    const vol = String(r.volume ?? '');
    const key = `${textbook}\u0000${vol}`;
    if (!volumes.has(key)) volumes.set(key, { textbook, volume: vol, chapters: new Map() });
    const chapters = volumes.get(key).chapters;
    const ch = String(r.chapter ?? '');
    if (!chapters.has(ch)) chapters.set(ch, []);
    chapters.get(ch).push(r);
  }
  let html = `<option value="">${esc(placeholder)}</option>`;
  for (const v of volumes.values()) {
    html += `<optgroup label="${esc(v.textbook + ' · ' + v.volume)}">`;
    for (const [chName, sections] of v.chapters) {
      const first = sections[0];
      const chPath = chapter.pathOf(first);
      html += `<option value="${esc(chPath)}" ${chPath === sel ? 'selected' : ''}>${esc(chName)}</option>`;
      for (const s of sections) {
        if (!s.section) continue;
        html += `<option value="${esc(s.path)}" ${s.path === sel ? 'selected' : ''}>　${esc(s.section)}</option>`;
      }
    }
    html += '</optgroup>';
  }
  return html;
}

/** 弹层：选一个章节，返回 path（取消返回 null） */
export async function openChapterPicker({ current = '', title = '选择教材章节' } = {}) {
  let rows = await chapter.list().catch(() => []);
  if (!rows.length) {
    if (!(await confirmAction('还没有教材章节。要现在铺一套「人教A版高中数学」吗？', { title: '铺教材章节', okText: '铺一套' }))) return null;
    const r = await chapter.seedMath();
    toast(`已建 ${r.created} 个章节`, 4000);
    rows = await chapter.list();
  }

  return new Promise((resolve) => {
    const mask = document.createElement('div');
    mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
    mask.innerHTML = `
      <div style="background:#fff;border-radius:14px;width:min(620px,94vw);max-height:86vh;overflow:auto;padding:20px">
        <div class="row" style="margin-bottom:10px"><b>${esc(title)}</b><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
        <select data-pick style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
          ${chapterOptionsHtml(rows, current, { placeholder: '（不挂章节）' })}
        </select>
        <p class="hint" style="margin:8px 0 0">选「第几章」= 这一章下面所有节都算；选到节 = 只算这一节。</p>
        <div class="row" style="margin-top:14px">
          <button class="btn btn-primary" data-ok>确定</button>
          <button class="btn" data-manage>管理章节</button>
          <span class="spacer"></span>
          <span class="hint">共 ${rows.length} 个节点</span>
        </div>
      </div>`;
    document.body.appendChild(mask);

    const done = (v) => { mask.remove(); resolve(v); };
    mask.querySelector('[data-close]').addEventListener('click', () => done(null));
    mask.addEventListener('click', (e) => { if (e.target === mask) done(null); });
    mask.querySelector('[data-ok]').addEventListener('click', () => done(mask.querySelector('[data-pick]').value));
    mask.querySelector('[data-manage]').addEventListener('click', async () => {
      mask.remove();
      await openChapterManager();
      resolve(await openChapterPicker({ current, title }));
    });
  });
}

/** 管理：粘贴导入 / 一键铺 / 删除（关掉时 resolve，方便选择器接回来） */
export async function openChapterManager() {
  return new Promise((resolve) => {
  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
  mask.innerHTML = `
    <div style="background:#fff;border-radius:14px;width:min(860px,96vw);max-height:88vh;overflow:auto;padding:20px">
      <div class="row" style="margin-bottom:8px">
        <b>教材章节</b><span class="badge" data-count>—</span>
        <span class="spacer"></span>
        <button class="btn" data-close>关闭</button>
      </div>
      <p class="hint" style="margin:0 0 10px">一行一个，格式「册 | 章 | 节」，例如：<code>必修第一册 | 第一章 集合与常用逻辑用语 | 1.1 集合的概念</code></p>
      <textarea data-lines rows="4" style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical"
        placeholder="必修第一册 | 第一章 集合与常用逻辑用语 | 1.1 集合的概念&#10;必修第一册 | 第一章 集合与常用逻辑用语 | 1.2 集合间的基本关系"></textarea>
      <div class="row" style="margin-top:10px">
        <button class="btn btn-primary" data-import>导入这些章节</button>
        <button class="btn" data-seed title="人教A版 必修一/二 + 选择性必修一/二/三（铺到节）">铺人教A版（到节）</button>
        <button class="btn" data-seed-versions title="人教B / 北师大 / 苏教 / 湘教，只铺到章">铺其他版本（到章）</button>
        <span data-msg class="hint" style="color:var(--brand-ink)"></span>
      </div>
      <div data-list style="margin-top:14px"><span class="badge">读取中…</span></div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => { mask.remove(); resolve(); };
  mask.querySelector('[data-close]').addEventListener('click', close);
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });

  let rows = [];
  let counts = new Map();

  async function paintList() {
    rows = await chapter.list().catch(() => []);
    const q = await bank.list({ limit: 5000 }).catch(() => ({ rows: [] }));
    counts = new Map();
    for (const item of q.rows) {
      const p = String(item.chapterPath ?? '');
      if (p) counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    mask.querySelector('[data-count]').textContent = `${rows.length} 个节点`;
    const host = mask.querySelector('[data-list]');
    if (!rows.length) {
      host.innerHTML = '<p class="hint" style="margin:0">还没有章节。点「铺一套高中数学」最快。</p>';
      return;
    }
    host.innerHTML = `<table>
      <thead><tr><th style="width:120px">册</th><th>章</th><th>节</th><th style="width:60px">题数</th><th style="width:60px"></th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td>${esc(r.volume)}</td>
        <td>${esc(r.chapter)}</td>
        <td>${esc(r.section || '（整章）')}</td>
        <td class="mono">${counts.get(r.path) ?? 0}</td>
        <td><button class="btn btn-xs danger" data-del="${esc(r.id)}">删</button></td>
      </tr>`).join('')}</tbody>
    </table>`;
    host.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmAction('删这个章节节点？\n已经挂在这一节上的题，会保留原文字（不会丢题）。', { title: '删除章节', okText: '删除' }))) return;
      await chapter.remove(b.dataset.del);
      await paintList();
    }));
  }

  mask.querySelector('[data-import]').addEventListener('click', async () => {
    const text = mask.querySelector('[data-lines]').value;
    const r = await chapter.saveMany(text);
    mask.querySelector('[data-msg]').textContent = `新建 ${r.created} 个；已存在 ${r.skipped} 个${r.errors.length ? `；${r.errors.length} 行没看懂` : ''}`;
    await paintList();
  });

  mask.querySelector('[data-seed]').addEventListener('click', async () => {
    const r = await chapter.seedMath();
    if (r.skipped) { mask.querySelector('[data-msg]').textContent = `已经有 ${r.count} 个节点，不重复铺`; return; }
    mask.querySelector('[data-msg]').textContent = `已铺 ${r.created} 个节点`;
    await paintList();
  });

  mask.querySelector('[data-seed-versions]').addEventListener('click', async () => {
    const r = await chapter.seedMathVersions();
    mask.querySelector('[data-msg]').textContent = `其他版本：新建 ${r.created} 个章，已存在 ${r.skipped} 个`;
    await paintList();
  });

  paintList();
  });
}
