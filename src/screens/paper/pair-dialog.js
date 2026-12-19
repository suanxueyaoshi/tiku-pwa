// 试卷讲评页：答案卷配对的两个弹窗（从 paper.js 拆出）
import { esc } from '../../ui/util.js';

/** 小弹窗：答案卷从第几题开始配（1-based） */
export function askStartAt({ answers, questions, suggest = 1 }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(440px,94vw)">
      <div class="row" style="margin-bottom:10px"><b>答案从第几题开始配？</b><span class="spacer"></span><button class="btn" data-cancel>取消</button></div>
      <p class="hint" style="margin:0 0 10px">答案卷切出 <b>${answers}</b> 份答案，这张卷子共 <b>${questions}</b> 题。按框选顺序一题一题往下配，不识别文字。</p>
      <label class="hint" style="display:flex;align-items:center;gap:8px">起始题号
        <input data-start type="number" min="1" max="${questions}" step="1" value="${suggest}" style="width:84px;padding:6px 8px">
      </label>
      <p class="hint" data-tip style="margin:10px 0 0"></p>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-cancel>取消</button><button class="btn btn-primary" data-ok>开始配对</button></div>
    </div>`;
    document.body.appendChild(back);
    const input = back.querySelector('[data-start]');
    const tip = back.querySelector('[data-tip]');
    const refresh = () => {
      const v = Math.max(1, Math.min(questions, Number(input.value) || 1));
      const to = v + answers - 1;
      tip.textContent = to <= questions
        ? `将配到：第 ${v} 题 ↔ 答案 1，……，第 ${to} 题 ↔ 答案 ${answers}`
        : `将配到：第 ${v} 题 ↔ 答案 1，……，第 ${questions} 题 ↔ 答案 ${questions - v + 1}；后面 ${to - questions} 份答案会剩下`;
    };
    input.addEventListener('input', refresh);
    refresh();
    const close = (val) => { document.removeEventListener('keydown', onKey); back.remove(); resolve(val); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => { if (e.target === back) close(null); });
    back.querySelectorAll('[data-cancel]').forEach((x) => x.addEventListener('click', () => close(null)));
    back.querySelector('[data-ok]').addEventListener('click', () => {
      close(Math.max(1, Math.min(questions, Number(input.value) || 1)));
    });
    setTimeout(() => { input.focus(); input.select?.(); }, 30);
  });
}

/** 配对核对：看清哪几题配上了、哪几题还空着，再决定保留 / 重配 / 撤销 */
export function openPairCheck({ items = [], from = 1, paired = 0, extra = 0, total = items.length }) {
  return new Promise((resolve) => {
    const chips = items.map((it, i) => {
      const has = !!it.answerImage;
      return `<span class="badge ${has ? 'ok' : 'warn'}" title="${has ? '已配答案图' : '还没有答案图'}">${i + 1}${has ? '✓' : '·'}</span>`;
    }).join('');
    const first = items[from - 1];
    const last = items[from - 1 + paired - 1];
    const sample = (it, label) => (it ? `<div style="flex:1;min-width:0">
        <div class="hint" style="margin-bottom:4px">${label}</div>
        <div class="row" style="gap:6px;align-items:center">
          <img src="${esc(String(it.image ?? ''))}" alt="题目" style="width:44%;height:78px;object-fit:contain;background:#f8fafc;border:1px solid var(--line-soft);border-radius:6px">
          <span style="color:var(--ink-3)">→</span>
          <img src="${esc(String(it.answerImage ?? ''))}" alt="答案" style="width:44%;height:78px;object-fit:contain;background:#f8fafc;border:1px solid var(--line-soft);border-radius:6px">
        </div>
      </div>` : '');
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(620px,94vw);max-height:90vh">
      <div class="row" style="margin-bottom:10px"><b>配对核对</b><span class="spacer"></span><button class="btn" data-cancel>关闭</button></div>
      <div style="overflow:auto">
        <p class="hint" style="margin:0 0 8px">共 ${total} 题 ｜ 配上 <b>${paired}</b> 题（第 ${from}–${from + paired - 1} 题）${extra ? ` ｜ <b style="color:#b42318">多出 ${extra} 份没配上</b>` : ''}</p>
        <div class="row" style="gap:4px;flex-wrap:wrap;margin-bottom:10px">${chips}</div>
        <div class="row" style="gap:10px;align-items:flex-start;flex-wrap:wrap">
          ${sample(first, `第 ${from} 题`)}
          ${sample(last, `第 ${from + paired - 1} 题`)}
        </div>
        <p class="hint" style="margin:10px 0 0">按顺序配的，图上对不上就是起始题号不对——点「换个起始题重配」。</p>
      </div>
      <div class="row" style="gap:6px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap">
        <button class="btn" data-retry>换个起始题重配</button>
        <button class="btn btn-danger" data-undo>撤销这次配对</button>
        <button class="btn btn-primary" data-keep>就这样</button>
      </div>
    </div>`;
    document.body.appendChild(back);
    const close = (val) => { document.removeEventListener('keydown', onKey); back.remove(); resolve(val); };
    const onKey = (e) => { if (e.key === 'Escape') close('keep'); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => { if (e.target === back) close('keep'); });
    back.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => close('keep')));
    back.querySelector('[data-keep]').addEventListener('click', () => close('keep'));
    back.querySelector('[data-retry]').addEventListener('click', () => close('retry'));
    back.querySelector('[data-undo]').addEventListener('click', () => close('undo'));
  });
}
