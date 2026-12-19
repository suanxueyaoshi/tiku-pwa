// 题库知识点筛选：把知识点树做成一个可选列表，选完直接回填题库筛选。
import * as concept from '../../modules/concept/index.js';
import { esc } from '../../ui/util.js';

export async function openConceptFilter({ conceptIds = [], onPick } = {}) {
  const all = await concept.list().catch(() => []);
  if (!all.length) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" style="width:min(520px,94vw)"><div class="row"><b>还没有知识点</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div><p class="hint">先去「知识树」建知识点，再按知识点找题。</p></div>`;
    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    back.querySelector('[data-x]').addEventListener('click', () => back.remove());
    document.body.appendChild(back);
    return;
  }
  const byParent = new Map();
  for (const c of all) {
    const p = c.parentId ?? '';
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(c);
  }
  for (const list of byParent.values()) list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name), 'zh'));

  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(560px,94vw)">
    <div class="row" style="margin-bottom:8px"><b>按知识点找题</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
    <input data-kw placeholder="搜知识点…" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;margin-bottom:8px">
    <div data-list style="max-height:55vh;overflow:auto"></div>
  </div>`;
  const done = (v) => { back.remove(); onPick?.(v); };
  back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
  back.querySelector('[data-x]').addEventListener('click', () => back.remove());
  const list = back.querySelector('[data-list]');
  const draw = (kw = '') => {
    const q = kw.trim().toLowerCase();
    const rows = [];
    const walk = (parent, depth) => {
      for (const c of byParent.get(parent) ?? []) {
        if (!q || String(c.name).toLowerCase().includes(q)) rows.push({ c, depth });
        walk(c.id, depth + 1);
      }
    };
    walk('', 0);
    list.innerHTML = rows.length ? rows.map(({ c, depth }) => `<button class="btn" data-cid="${esc(c.id)}" style="display:block;width:100%;text-align:left;margin:3px 0;padding-left:${12 + depth * 14}px">${esc(c.name)}</button>`).join('') : '<p class="hint">没找到。</p>';
    list.querySelectorAll('[data-cid]').forEach((b) => b.addEventListener('click', () => done(b.dataset.cid)));
  };
  back.querySelector('[data-kw]').addEventListener('input', (e) => draw(e.target.value));
  document.body.appendChild(back);
  back.querySelector('[data-kw]').focus();
  draw('');
  return { root: back };
}
