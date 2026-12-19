// 公共导出面板：组卷页和试卷归档页共用**同一份**代码。
//
// 为什么抽出来（2026-11-20 用户拍板）：
//   · 两边各写一套"选纸张/选内容/选格式/选位置"必然越改越歪，改一处漏一处；
//   · 归档页有 29 项回归测试兜着，公共化后跑一遍就知道有没有坏。
//
// 边界（写清楚，别夸大）：
//   · 面板只负责"收集选择 + 显示将要生成什么"，真正的导出由调用方传进来的 run() 做；
//   · 记住上次设置只存**枚举字面量**（纸张/内容/格式/位置），不存任何题目数据；
//   · 「选择保存位置」只有 Chromium 支持，别的地方自动退回默认下载，见 ui/save-file.js。
import { esc } from './util.js';
import { humanError } from './errors.js';

export const EXPORT_PANEL_CSS = `
.ep-mask{position:fixed;inset:0;background:rgba(16,20,32,.42);display:flex;align-items:center;justify-content:center;z-index:90;padding:20px}
.ep-dlg{width:min(880px,96vw);max-height:88vh;overflow:auto;background:#fff;border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.28);display:flex;flex-direction:column}
.ep-h{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.ep-h b{font-size:var(--f-md)}
.ep-b{display:grid;grid-template-columns:minmax(0,1fr) 280px;gap:18px;padding:16px 18px}
.ep-f{display:flex;gap:10px;justify-content:flex-end;padding:12px 18px;border-top:1px solid var(--line)}
.ep-grp{margin-bottom:16px}
.ep-grp h4{margin:0 0 8px;font-size:var(--f-sm);color:var(--ink-2);font-weight:600}
.ep-grp h4 .hint{font-weight:400;margin-left:4px}
.ep-opts{display:flex;gap:8px;flex-wrap:wrap}
.ep-opt{display:flex;flex-direction:column;gap:2px;min-width:150px;padding:8px 12px;border:1px solid var(--line);border-radius:10px;background:#fff;cursor:pointer;font:inherit;text-align:left;color:var(--ink)}
.ep-opt small{color:var(--ink-3);font-size:var(--f-xs)}
.ep-opt:hover{border-color:var(--brand)}
.ep-opt.on{border-color:var(--brand);background:var(--brand-soft)}
.ep-opt[disabled]{opacity:.55;cursor:not-allowed}
.ep-opt[disabled]:hover{border-color:var(--line)}
.ep-warn{margin:0 0 14px;padding:9px 12px;border:1px solid #f2c46d;background:#fffaf0;border-radius:10px;font-size:var(--f-sm);line-height:1.7}
.ep-warn b{display:block;margin-bottom:2px}
.ep-warn ul{margin:4px 0 0;padding-left:20px}
.ep-sum{border:1px solid var(--line);border-radius:12px;padding:14px;background:var(--surface-2);align-self:start}
.ep-sum dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:8px 10px;font-size:var(--f-sm)}
.ep-sum dt{color:var(--ink-3)}
.ep-sum dd{margin:0;word-break:break-all}
.ep-sum .ep-fname{font-family:var(--mono,monospace);font-size:var(--f-xs)}
.ep-tip{margin-top:10px;font-size:var(--f-xs);color:var(--ink-3);line-height:1.7}
@media(max-width:900px){.ep-b{grid-template-columns:1fr}.ep-sum{order:-1}}
@media print{.ep-mask{display:none!important}}
`;

const prefKey = (name) => `tiku.export.${name || 'default'}`;

function readPref(name) {
  try {
    const raw = JSON.parse(localStorage.getItem(prefKey(name)) || 'null');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function savePref(name, val) {
  try { localStorage.setItem(prefKey(name), JSON.stringify(val)); } catch { /* 无痕模式忽略 */ }
}

/** 一组里的第一项「可用」值（跳过 disabled） */
function firstUsable(group) {
  return (group.options ?? []).find((o) => !o.disabled)?.v ?? '';
}

/** 上次的选择还合法就沿用，否则用这组的第一项 */
function normalizeState(groups, saved) {
  const out = {};
  for (const g of groups) {
    const usable = (g.options ?? []).some((o) => o.v === saved?.[g.key] && !o.disabled);
    out[g.key] = usable ? saved[g.key] : firstUsable(g);
  }
  return out;
}

/**
 * 打开导出面板。
 * @param {object} o
 *   host        挂载点，默认 document.body
 *   title       面板标题，如「导出「高二数学十月月考」」
 *   subtitle    标题右边的小标签，如「归档版式 A3 · 导出可换纸」
 *   groups      选项组：
 *     [{ key:'size', title:'版式', hint:'', options:[{ v, label, sub, disabled }] }]
 *               第一组第一项同时是"默认值"；disabled 的选项看得见但点不动（用于"第二批上线"）。
 *   warn        顶部黄条：字符串 / 字符串数组 / (state)=>字符串或数组（会随选择实时重算，不拦导出）
 *   remember    记住上次设置的 key（如 'compose' / 'archive'）；不传就不记
 *   summarize   (state) => { fileName, rows:[[名, 值], ...], tip }
 *   run         async (state) => { ok, where:'picked'|'download'|'print'|'cancel', error }
 *   onClose     关闭后回调
 * @returns {{ close: () => void, state: object }}
 */
export function openExportPanel(opts = {}) {
  const {
    host = document.body, title = '导出', subtitle = '', groups = [], warn = '',
    remember = '', run, onClose = null,
  } = opts;
  // 摘要回调：不写在解构默认值里，单独的 const 更清楚（也躲开静态检查器的解构解析盲区）
  const summarize = opts.summarize ?? (() => ({ fileName: '', rows: [] }));
  const state = normalizeState(groups, remember ? readPref(remember) : {});
  const existing = host.querySelector?.('[data-ep-mask]');
  existing?.remove();

  const opt = (g, o) => `<button class="ep-opt${state[g.key] === o.v ? ' on' : ''}" data-ep-g="${esc(g.key)}" data-ep-v="${esc(o.v)}" ${o.disabled ? 'disabled' : ''}>
      <span>${esc(o.label)}</span>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</button>`;

  const warnOf = (st) => {
    const v = typeof warn === 'function' ? warn(st) : warn;
    return (Array.isArray(v) ? v : (v ? [v] : [])).filter(Boolean);
  };

  const mask = document.createElement('div');
  mask.className = 'ep-mask';
  mask.dataset.epMask = '1';
  mask.tabIndex = -1;
  mask.innerHTML = `<div class="ep-dlg" role="dialog" aria-label="导出">
    <div class="ep-h"><b>${esc(title)}</b>${subtitle ? `<span class="badge">${esc(subtitle)}</span>` : ''}<span class="spacer"></span><button class="btn btn-xs" data-ep-close>关闭</button></div>
    <div class="ep-b">
      <div>
        <div class="ep-warn" data-ep-warn hidden><b>导出前体检（不影响导出，只是提醒）</b><ul></ul></div>
        ${groups.map((g) => `<div class="ep-grp"><h4>${esc(g.title)}${g.hint ? `<span class="hint">${esc(g.hint)}</span>` : ''}</h4>
          <div class="ep-opts">${(g.options ?? []).map((o) => opt(g, o)).join('')}</div></div>`).join('')}
      </div>
      <aside class="ep-sum">
        <div style="font-size:var(--f-sm);font-weight:600;margin-bottom:8px">将生成</div>
        <dl data-ep-sum></dl>
        <div class="ep-tip" data-ep-tip></div>
      </aside>
    </div>
    <div class="ep-f">
      <button class="btn btn-xs" data-ep-close>取消</button>
      <button class="btn btn-sm" data-ep-go>导出</button>
    </div>
  </div>`;
  host.appendChild(mask);

  const paint = () => {
    mask.querySelectorAll('[data-ep-g]').forEach((b) => {
      b.classList.toggle('on', state[b.dataset.epG] === b.dataset.epV);
    });
    const s = summarize(state) ?? {};
    const dl = mask.querySelector('[data-ep-sum]');
    const rows = s.rows ?? [];
    dl.innerHTML = (s.fileName ? `<dt>文件名</dt><dd class="ep-fname">${esc(s.fileName)}</dd>` : '')
      + rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    mask.querySelector('[data-ep-tip]').textContent = s.tip ?? '';

    // 体检结论跟着当前选择走：选「纯试卷」就别再唠叨"这几题没答案"
    const ws = warnOf(state);
    const box = mask.querySelector('[data-ep-warn]');
    box.hidden = !ws.length;
    box.querySelector('ul').innerHTML = ws.map((w) => `<li>${esc(w)}</li>`).join('');
  };
  paint();

  mask.querySelectorAll('[data-ep-g]').forEach((b) => b.addEventListener('click', () => {
    if (b.disabled) return;
    state[b.dataset.epG] = b.dataset.epV;
    paint();
  }));

  const close = () => {
    mask.remove();
    if (remember) savePref(remember, state);
    onClose?.();
  };
  mask.querySelectorAll('[data-ep-close]').forEach((b) => b.addEventListener('click', close));
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  mask.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  mask.querySelector('[data-ep-go]').addEventListener('click', async () => {
    const btn = mask.querySelector('[data-ep-go]');
    btn.disabled = true;
    btn.textContent = '导出中…';
    try {
      const r = await run(state);
      if (r?.ok) { close(); return; }
      if (r?.where !== 'cancel' && r?.error) {
        mask.querySelector('[data-ep-tip]').textContent = r.error;
      }
    } catch (e) {
      // 错误提示的具体措辞交给调用方 toast；这里只保证面板不卡死、按钮能再点
      mask.querySelector('[data-ep-tip]').textContent = `导出失败：${humanError(e, '未知错误')}`;
    }
    if (mask.isConnected) { btn.disabled = false; btn.textContent = '导出'; }
  });

  mask.focus?.();
  return { close, state };
}
