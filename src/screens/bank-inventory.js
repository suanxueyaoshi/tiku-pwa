// 题库盘点：私人/公共双口径的题型 / 科目 / 知识点分布（docs/34 待办）
// 只读页面：不写库、不迁移、不批量改写；「未分类」只提示去校对页定科目。
import * as auth from '../modules/auth/index.js';
import * as data from '../modules/data/index.js';
import * as concept from '../modules/concept/index.js';
import * as search from '../modules/search/index.js';
import { summarizeInventory } from '../modules/bank/inventory.js';
import { goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { pageHeader, emptyState, renderAsync } from '../ui/kit.js';

export const meta = { id: 'bank-inventory', title: '题库盘点', group: '备课', badge: '看结构' };

function bar(n, total) {
  const pct = total ? Math.round((n / total) * 100) : 0;
  return `<div style="display:flex;align-items:center;gap:8px">
    <div style="flex:1;min-width:70px;height:8px;background:var(--line-soft);border-radius:5px;overflow:hidden">
      <div style="height:100%;width:${pct}%;background:var(--brand)"></div>
    </div>
    <span style="font-size:var(--f-xs);color:var(--ink-3);white-space:nowrap">${pct}%</span>
  </div>`;
}

function table(head, rows) {
  if (!rows.length) return emptyState({ title: '还没有数据', desc: '导一份卷子进来，这里就会按科目 / 题型 / 知识点统计。' });
  return `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table>`;
}

/**
 * 把盘点内容渲染进任意容器。
 * 独立页和「设置」里的折叠板块共用这一份逻辑，避免两处统计口径分叉。
 * compact = 设置页内嵌：知识点只列前 8、不显示原判定值明细。
 */
export async function renderInventoryInto(body, { compact = false } = {}) {
  const paint = () => renderAsync(body, async () => {
    const rows = await search.allDocs({ limit: 100000 }).catch(async () =>
      (await data.list('question', { limit: 100000 })).rows);
    const concepts = await concept.list().catch(() => []);
    const conceptNames = Object.fromEntries(concepts.map((c) => [c.id, c.name]));
    const r = summarizeInventory(rows, { conceptNames });

    const subjectRows = r.bySubject.map((x) => `<tr>
      <td><b>${esc(x.name)}</b></td>
      <td>${x.count}</td><td>${x.privateCount}</td><td>${x.sharedCount}</td>
      <td style="min-width:130px">${bar(x.count, r.total)}</td>
    </tr>`);
    const typeRows = r.byType.map((x) => `<tr>
      <td>${esc(x.name)}</td><td>${x.count}</td><td>${x.privateCount}</td><td>${x.sharedCount}</td>
      <td style="min-width:130px">${bar(x.count, r.total)}</td>
    </tr>`);
    const maxConcepts = compact ? 8 : 15;
    const conceptRows = r.byConcept.slice(0, maxConcepts).map((x) => `<tr>
      <td>${esc(x.name)}</td><td>${x.count}</td><td style="min-width:130px">${bar(x.count, r.total)}</td>
    </tr>`);
    const rawRows = r.unclassified.raw.map((x) => `<tr><td>${esc(x.name)}（${esc(x.raw)}）</td><td>${x.count}</td></tr>`);

    return `
      <div class="card">
        <div class="row" style="gap:24px;flex-wrap:wrap">
          <div><div class="stat"><b>${r.total}</b><span>题目总数</span></div></div>
          <div><div class="stat"><b>${r.privateCount}</b><span>私人</span></div></div>
          <div><div class="stat"><b>${r.sharedCount}</b><span>公共题库</span></div></div>
          <div><div class="stat"><b>${r.unclassified.count}</b><span>未分类</span></div></div>
          <div><div class="stat"><b>${r.withConcept}</b><span>已挂知识点</span></div></div>
        </div>
        ${r.missingSubject ? `<p class="hint" style="margin:10px 0 0">有 ${r.missingSubject} 道老题没写学科字段，盘点里按「数学」显示，但没有改动原数据。</p>` : ''}
      </div>

      <div class="card">
        <h2>科目分布</h2>
        ${table(['学科', '题目数', '私人', '公共', '占比'], subjectRows)}
        ${r.unclassified.count ? `<p class="hint" style="margin:8px 0 0">有 ${r.unclassified.count} 道是「未分类」：到「校对」用「整批改本批学科」，或在题库编辑抽屉里逐题指定。</p>` : ''}
      </div>

      ${r.unclassified.raw.length && !compact ? `
      <div class="card">
        <h2>未分类的原判定值</h2>
        <p class="hint" style="margin:0 0 8px">机器当时认成了什么，已保真留在 subjectRaw，方便你决定是补建科目还是改标到已有科目。</p>
        ${table(['原判定', '题目数'], rawRows)}
      </div>` : ''}

      <div class="card">
        <h2>题型分布</h2>
        ${table(['题型', '题目数', '私人', '公共', '占比'], typeRows)}
      </div>

      <div class="card">
        <h2>知识点分布${r.byConcept.length > maxConcepts ? `（前 ${maxConcepts}）` : ''}</h2>
        ${table(['知识点', '题目数', '占比'], conceptRows)}
        ${r.total && !r.byConcept.length ? '<p class="hint" style="margin:8px 0 0">还没有题挂知识点。可在题库「更多 ▾」里点「自动标一遍」或「知识点核对」。</p>' : ''}
      </div>`;
  }, { retry: () => paint() });
  await paint();
}

/** 独立盘点页：保留原有入口（其它页面 goScreen('bank-inventory') 仍可用） */
export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = pageHeader({
    title: '题库盘点',
    lede: '只读统计本机题库里<b>你能看到</b>的题：科目、题型、知识点各有多少，私人 / 公共各占几道。不会改动任何题目。',
    actions: '<button class="btn" data-go-bank>去题库</button><button class="btn" data-go-proof>去校对定学科</button>',
  }) + '<div data-body></div>';
  el.querySelector('[data-go-bank]').addEventListener('click', () => goScreen('bank'));
  el.querySelector('[data-go-proof]').addEventListener('click', () => goScreen('proof'));
  await renderInventoryInto(el.querySelector('[data-body]'));
}
