// 公式源码编辑弹窗：只改 $...$ 内部，中文原样保留；采用前先给 KaTeX 预览。
import { esc } from '../../ui/util.js';
import * as renderMod from '../../modules/render/index.js';
import { extractFormulas, applyFormulaSources, validateFormula } from '../../modules/proof/formula-source.js';

export function openFormulaSourceEditor(text, { title = '公式源码', onApply = null } = {}) {
  const formulas = extractFormulas(text);
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(920px,96vw);max-height:92vh">
    <div class="modal-head"><b>${esc(title)}</b><span class="hint">只改公式，不动中文</span><span class="spacer"></span><button class="btn" data-close>取消</button></div>
    <div class="modal-body" style="overflow:auto">
      ${formulas.length ? formulas.map((f, i) => `<div class="card" style="margin:0 0 10px;padding:12px" data-formula="${i}">
        <div class="row" style="margin-bottom:6px"><b style="font-size:var(--f-sm)">公式 ${i + 1}${f.display ? ' · 独立公式' : ''}</b><span class="spacer"></span><span class="hint" data-err="${i}"></span></div>
        <textarea data-src="${i}" rows="3" style="width:100%;padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:13px/1.6 ui-monospace,Consolas,monospace">${esc(f.source)}</textarea>
        <div class="live-math" data-preview="${i}" style="margin-top:8px">${renderMod.mathStr('$' + f.source + '$')}</div>
      </div>`).join('') : '<p class="hint">这段文字里没有 $...$ 公式；请在正文里用 $...$ 包住公式后再打开。</p>'}
    </div>
    <div class="modal-foot"><span class="hint" data-summary></span><span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn btn-primary" data-apply ${formulas.length ? '' : 'disabled'}>采用源码</button></div>
  </div>`;
  document.body.appendChild(back);
  const vals = formulas.map((f) => f.source);
  const errs = formulas.map(() => '');
  const paint = () => {
    let bad = 0;
    back.querySelectorAll('[data-src]').forEach((ta) => {
      const i = Number(ta.dataset.src);
      vals[i] = ta.value;
      const v = validateFormula(ta.value);
      errs[i] = v.ok ? '' : v.errors.join('；');
      const err = back.querySelector(`[data-err="${i}"]`);
      if (err) err.textContent = errs[i];
      if (errs[i]) bad += 1;
      const pv = back.querySelector(`[data-preview="${i}"]`);
      if (pv) pv.innerHTML = renderMod.mathStr('$' + ta.value + '$');
    });
    const apply = back.querySelector('[data-apply]');
    if (apply) apply.disabled = bad > 0 || !formulas.length;
    const sum = back.querySelector('[data-summary]');
    if (sum) sum.textContent = bad ? `${bad} 处源码不配对，先修好再采用` : `共 ${formulas.length} 处公式，采用后仍只是草稿`;
  };
  back.querySelectorAll('[data-src]').forEach((ta) => ta.addEventListener('input', paint));
  paint();
  const close = (val) => { back.remove(); if (val) onApply?.(val); };
  back.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close(null)));
  back.addEventListener('click', (e) => { if (e.target === back) close(null); });
  back.querySelector('[data-apply]').addEventListener('click', () => {
    if (errs.some(Boolean)) return;
    close(applyFormulaSources(text, formulas.map((f, i) => ({ ...f, source: vals[i] }))));
  });
  return { close: () => close(null) };
}
