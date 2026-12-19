// 知识点核对弹窗（从 bank.js 抽出来，那个文件已经 900 行了）
import * as bank from '../../modules/bank/index.js';
import * as concept from '../../modules/concept/index.js';
import * as renderMod from '../../modules/render/index.js';
import { autoTaggedQuestions, confirmTags } from '../../modules/concept/autotag-job.js';
import { toast } from '../../modules/shell/index.js';
import { esc } from '../../ui/util.js';

/**
 * 打开"知识点核对"：列出自动标的题，逐条「标对了」或「改」。
 * @param {{ onEdit:(q:object)=>void }} deps
 */
export async function openTagReview({ onEdit } = {}) {
  const concepts = await concept.list().catch(() => []);
  const nameOf = new Map(concepts.map((c) => [c.id, c.name]));
  const rows = await autoTaggedQuestions({ limit: 200 });

  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';

  const table = rows.length ? `
    <table>
      <thead><tr>
        <th>题干</th><th style="width:150px">知识点</th><th style="width:76px">来源</th><th style="width:130px">操作</th>
      </tr></thead>
      <tbody>
      ${rows.map((r) => `<tr>
        <td style="white-space:normal">${renderMod.mathStr(String(r.stem).slice(0, 70))}</td>
        <td>${(r.conceptIds ?? []).map((id) => esc(nameOf.get(id) ?? id)).join('、') || '<span class="hint">（空）</span>'}</td>
        <td>${r.conceptSource === 'auto' ? '<span class="badge warn">自动</span>'
          : r.conceptSource === 'verified' ? '<span class="badge ok">已核对</span>'
            : '<span class="badge">手标</span>'}</td>
        <td class="row" style="gap:4px">
          <button class="btn" data-ok-tag="${esc(r.id)}">标对了</button>
          <button class="btn" data-fix-tag="${esc(r.id)}">改</button>
        </td>
      </tr>`).join('')}
      </tbody>
    </table>` : '<p class="hint" style="margin:0">还没有标知识点的题。先点「自动标一遍」。</p>';

  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(920px,96vw);max-height:88vh;overflow:auto;padding:20px">
    <div class="row" style="margin-bottom:8px">
      <b style="font-size:var(--f-lg)">知识点核对</b>
      <span class="badge">${rows.length} 题</span>
      <span class="spacer"></span>
      <button class="btn" data-close>关闭</button>
    </div>
    <p class="hint" style="margin:0 0 10px">自动标好的题都在这。标对了点「标对了」（以后不再提醒）；标错了点「改」进编辑页换掉。</p>
    ${table}
  </div>`;

  document.body.appendChild(mask);
  mask.querySelector('[data-close]').addEventListener('click', () => mask.remove());
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });

  mask.querySelectorAll('[data-ok-tag]').forEach((b) => b.addEventListener('click', async () => {
    await confirmTags([b.dataset.okTag]);
    const tr = b.closest('tr');
    if (tr) tr.style.opacity = '.45';
    b.textContent = '已核对';
    b.disabled = true;
  }));

  mask.querySelectorAll('[data-fix-tag]').forEach((b) => b.addEventListener('click', async () => {
    const q = await bank.get(b.dataset.fixTag).catch(() => null);
    if (!q) { toast('这道题找不到了'); return; }
    mask.remove();
    onEdit?.(q);
  }));
}
