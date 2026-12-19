// 双通道互校弹窗：B（未切题原文）/ A（切题结果）/ 结论与证据 三栏并排。
// 只做展示 + 让老师二选一，落库走回调（上层调 proof.update，自带 change_log）。
// 铁律：不自动用 B 覆盖 A；采用才写草稿；查不出对错（同源），别在这里假装能判对错。
import { esc } from '../../ui/util.js';
import { mathStr } from '../../modules/render/index.js';
import { verdictNote } from '../../modules/proof/cross-check.js';

const VERDICT_STYLE = {
  consistent: { label: '一致', bg: '#eef7ee', fg: '#067647', border: '#b7e1c1' },
  split: { label: '分歧', bg: '#fff8e6', fg: '#8a6100', border: '#f5d78e' },
  bothMissing: { label: '两边都缺 · 可能漏题', bg: '#fdf1f0', fg: '#b42318', border: '#f3c1bd' },
};

/**
 * @param {object} opts
 *   d        草稿
 *   judge    judgeCrossCheck 的结果 { verdict, evidence }
 *   source   'word' | 'pdf'
 *   onAdopt (which) => void   采用 A / B 的回调；一致场景不出现
 *   onPass  () => void        确认通过（只跳过仲裁卡，仍要逐题确认入库）
 *   onFlag  (reasonCode) => void  打疑点
 */
export function openCrossCheck({ d = {}, judge, source = 'word', onAdopt, onPass, onFlag } = {}) {
  const v = VERDICT_STYLE[judge?.verdict] ?? VERDICT_STYLE.split;
  const ev = judge?.evidence ?? {};
  const isConsistent = judge?.verdict === 'consistent';
  const bRaw = String(d.sourceText ?? '');
  const aStem = String(d.stem ?? '');
  const aOptions = Array.isArray(d.options) ? d.options : [];
  const bLines = bRaw.split('\n').filter(Boolean);
  const col = 'flex:1;min-width:0;max-height:46vh;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:10px;font-size:var(--f-sm);line-height:1.8;background:#fff';

  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:18px';
  const rows = (arr, mark) => arr.map((t, i) => `<div style="margin-bottom:5px;padding:2px 5px;border-radius:4px;${mark ? 'background:#fff4f4;color:#b42318' : ''}"><span style="color:var(--ink-3);font-size:var(--f-xs)">${String(i + 1).padStart(2, '0')}</span> ${mathStr(String(t).slice(0, 300))}</div>`).join('');
  const flagMatch = (line) => ev.fingerprintB && ev.fingerprintA && (ev.fingerprintB.includes(ev.fingerprintA) || ev.fingerprintA.includes(ev.fingerprintB));

  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(1180px,96vw);padding:18px 20px">
    <div class="row" style="margin-bottom:10px"><b style="font-size:var(--f-md)">双通道内容互校 · 第 ${esc(String(d.no ?? '?'))} 题</b>
      <span class="tag">${source === 'pdf' ? 'PDF 来源' : 'Word 来源'}</span><span class="spacer"></span><button class="btn btn-xs" data-close>关闭</button></div>
    <div style="margin-bottom:12px;padding:9px 12px;border-radius:9px;background:${v.bg};border:1px solid ${v.border};color:${v.fg}">
      <b>${v.label}</b> · ${esc(verdictNote(judge?.verdict))}
      <div style="font-size:var(--f-xs);margin-top:4px;opacity:.9">同源互校只查「内容丢没丢 / 切分错没错」，查不出「读错没」。${source === 'word' ? 'Word 没有独立页面图，要查对错请另存 PDF 后走看原页。' : ''}</div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px">
      <div><div class="row" style="margin-bottom:5px"><b style="font-size:var(--f-sm)">B · 未切题原文</b><span class="hint" style="margin:0">卷里这一段原样</span></div>
        <div style="${col}">${bLines.length ? rows(bLines, false) : '<span class="hint">这道题没取到原文片段</span>'}</div></div>
      <div><div class="row" style="margin-bottom:5px"><b style="font-size:var(--f-sm)">A · 切题结果</b><span class="hint" style="margin:0">草稿，点哪改哪</span></div>
        <div style="${col}"><div style="margin-bottom:6px">${aStem ? mathStr(aStem) : '（题干为空）'}</div>
          ${aOptions.map((o, i) => `<div style="margin-bottom:3px;color:var(--ink-2)">${'ABCD'[i] || i + 1}. ${mathStr(String(o))}</div>`).join('')}</div></div>
      <div><div class="row" style="margin-bottom:5px"><b style="font-size:var(--f-sm)">结论与依据</b></div>
        <div style="${col}">
          <div style="margin-bottom:7px"><span class="hint">对齐键</span><div>题号 ${esc(String(ev.no ?? '?'))} · 行区间（导入时物化）</div></div>
          <div style="margin-bottom:7px"><span class="hint">题干对照</span><div>${flagMatch() ? '两边题干对得上' : '两边题干写法不同，自己看上面两栏定'}</div></div>
          <div style="margin-bottom:7px"><span class="hint">对照</span><div style="color:${flagMatch() ? 'var(--ok)' : 'var(--bad)'}">${flagMatch() ? '指纹互相包含，题干对得上' : esc(ev.diff || '两边正文情况不同，需人工定夺')}</div></div>
          <div><span class="hint">说明</span><div>这里只比对内容，不做自动覆盖；采用与否你说了算。</div></div>
        </div></div>
    </div>
    <div class="row" style="gap:8px;margin-top:14px;flex-wrap:wrap">
      ${isConsistent
        ? '<span class="hint" style="margin:0">一致：这里关掉即可，仍需逐题确认才会入库。</span>'
        : '<button class="btn btn-xs" data-adopt="a">采用 A（维持切题结果）</button><button class="btn btn-xs btn-primary" data-adopt="b">采用 B（用原文题干覆盖）</button><button class="btn btn-xs" data-flag>标记疑点待补</button>'}
      <span class="spacer"></span><button class="btn btn-xs" data-pass>确认通过</button>
    </div>
  </div>`;
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('[data-close]').addEventListener('click', close);
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  mask.querySelectorAll('[data-adopt]').forEach((b) => b.addEventListener('click', () => { close(); onAdopt?.(b.dataset.adopt); }));
  mask.querySelector('[data-flag]')?.addEventListener('click', () => {
    close();
    onFlag?.(judge?.verdict === 'bothMissing' ? 'no-messed' : 'split-wrong');
  });
  mask.querySelector('[data-pass]').addEventListener('click', () => { close(); onPass?.(); });
}
