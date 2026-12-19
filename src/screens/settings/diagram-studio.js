// 动态演示独立入口（从题库看题弹窗挪出来，见 2026-12-06 需求）。
// 这里只做「选题 → 挂已有的教具卡片」；生成 / 播放 / 确认入库的能力
// 全在 modules/diagram/index.js，本模块不重复实现，方便以后单独优化这个入口。
import * as bank from '../../modules/bank/index.js';
import * as data from '../../modules/data/index.js';
import { esc } from '../../ui/util.js';
import { mountDiagramCard, scoreDiagramHint } from '../../modules/diagram/index.js';

/** 选题弹窗：搜题干关键词 → 选一道题，返回完整题目对象（取消返回 null）。 */
function pickQuestion() {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="选题" style="width:min(720px,94vw)">
      <div class="row" style="margin-bottom:8px"><b>选题 · 动态演示</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
      <p class="hint" style="margin:0 0 8px">选一道题生成教具；已确认的教具会随题保存，讲评和黑板都能用。</p>
      <input data-kw placeholder="搜题干关键词…" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;margin-bottom:10px">
      <div data-list style="max-height:55vh;overflow:auto"></div>
    </div>`;
    const done = (v) => { document.removeEventListener('keydown', onKey); back.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    let timer = null;
    const load = async (kw = '') => {
      const list = back.querySelector('[data-list]');
      list.innerHTML = '<p class="hint">搜索中…</p>';
      const { rows } = await bank.list({ keyword: kw, limit: 40 }).catch(() => ({ rows: [] }));
      list.innerHTML = rows.length
        ? rows.map((q, i) => `<button class="btn" data-q="${i}" style="display:block;width:100%;text-align:left;margin:5px 0">${esc(String(q.stem ?? '').slice(0, 100))}</button>`).join('')
        : '<p class="hint">没找到题，换个关键词试试。</p>';
      list.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => {
        const hit = rows[Number(b.dataset.q)];
        done(hit ? { id: hit.id } : null);
      }));
    };
    back.addEventListener('click', (e) => { if (e.target === back) done(null); });
    back.querySelector('[data-x]').addEventListener('click', () => done(null));
    back.querySelector('[data-kw]').addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => load(e.target.value.trim()), 300);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    back.querySelector('[data-kw]').focus();
    load('');
  });
}

/**
 * 打开动态演示工作台：先选题，再在弹窗里挂 mountDiagramCard。
 * 选完题再从 data 层读一次全文，保证 diagram / diagramHint 等字段是最新的。
 */
export async function openDiagramStudio() {
  const picked = await pickQuestion();
  if (!picked?.id) return;
  const q = await data.get('question', picked.id).catch(() => null);
  if (!q) return;

  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="动态演示" style="width:min(920px,96vw);max-height:92vh;overflow:auto">
    <div class="row" style="margin-bottom:8px"><b>动态演示 · ${esc(String(q.stem ?? '').slice(0, 40))}</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
    <p class="hint" style="margin:0 0 10px">AI 只抽参数、SVG 模板出图；确认后才随题保存。播放动画只改当前画面，不会写库。</p>
    <div data-diagram-studio></div>
  </div>`;
  const done = () => { document.removeEventListener('keydown', onKey); back.remove(); };
  const onKey = (e) => { if (e.key === 'Escape') done(); };
  back.addEventListener('click', (e) => { if (e.target === back) done(); });
  back.querySelector('[data-x]').addEventListener('click', done);
  document.addEventListener('keydown', onKey);
  document.body.appendChild(back);
  const host = back.querySelector('[data-diagram-studio]');
  // L0 题在卡片里会被整卡隐藏，弹窗就成了空白。明确告知老师换一题，别让他以为是坏了。
  const hint = q.diagramHint ?? scoreDiagramHint(q);
  if (hint?.level === 'L0' && !q.diagram) {
    host.innerHTML = '<p class="hint" style="margin:10px 0">这道题没有可演示的图或函数关系（L0），换一道带图 / 函数 / 几何关系的题再试。</p>';
    return;
  }
  mountDiagramCard(host, q);
}
