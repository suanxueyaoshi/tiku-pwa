// 试卷归档：从题库顶部「试卷归档」按钮进来的**独立页面**（不是弹窗预览）。
//
// 用户定稿（2026-11-20）：
//   · 归档里一定是 A3 版式（界面上不再给 A4 预览开关，换纸只在导出时临时选）；
//   · 每份卷可重命名（改档案不改题；撞名提示后允许）；
//   · 两个版本：纯试卷 / 试卷+解析（解析单独一张纸放卷末，不占题目位置）；
//   · 导出是独立面板：版式、内容、格式、保存位置一次选完；
//   · 档案只存索引（卷名/题号/版式），绝不复制题目——题仍然只有题库那一份。
// localStorage 只记界面偏好（目录宽、缩放比例），不存任何题目数据。
import * as data from '../../modules/data/index.js';
import * as auth from '../../modules/auth/index.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { createProgress } from '../../ui/progress.js';
import { toast, goScreen } from '../../modules/shell/index.js';
import {
  standardPaperHtml, PREVIEW_CSS, buildPrintableHtml, EXPORT_SIZES,
} from '../../modules/standard-paper/index.js';
import { buildArchiveDocx } from '../../modules/standard-paper/docx.js';
import { legacyPaperGroups } from '../../modules/standard-paper/archive.js';
import * as registry from '../../modules/standard-paper/registry.js';
import { saveFile, canPickSaveLocation, saveLocationHint } from '../../ui/save-file.js';
import { openExportPanel, EXPORT_PANEL_CSS } from '../../ui/export-panel.js';
import { mountPaperViewer, initialZoom } from '../../ui/paper-viewer.js';

export const meta = { id: 'paper-archive', title: '试卷归档', group: '工作', icon: '▧' };

/** 归档界面专用样式（随模块自带；打印时只留标准卷） */
export const ARCHIVE_CSS = `
.pa-page{display:flex;flex-direction:column;height:calc(100dvh - var(--top-h) - 52px);min-height:520px}
.pa-top{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:4px}
.pa-top .h1{margin:0}
.pa-lede{margin:0 0 10px}
.pa-work{flex:1;min-height:0;display:grid;grid-template-columns:var(--pa-side-w,270px) 10px minmax(0,1fr);
  border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface)}
.pa-side{border-right:1px solid var(--line);padding:12px;overflow:auto;display:flex;flex-direction:column;gap:8px;min-height:0;background:#fff}
.pa-search{width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff}
.pa-side-list{overflow:auto;display:flex;flex-direction:column;gap:6px}
.pa-item{display:flex;flex-direction:column;gap:2px;text-align:left;padding:9px 10px;border:1px solid var(--line);border-radius:9px;background:#fff;cursor:pointer;font:inherit;color:var(--ink)}
.pa-item:hover{border-color:var(--brand)}
.pa-item.on{border-color:var(--brand);background:var(--brand-soft)}
.pa-item b{font-size:var(--f-sm);font-weight:600;word-break:break-all}
.pa-item span{font-size:var(--f-xs);color:var(--ink-3)}
.pa-splitter{cursor:col-resize;background:var(--line-soft);display:flex;align-items:center;justify-content:center;touch-action:none;user-select:none}
.pa-splitter i{display:block;width:3px;height:46px;border-radius:2px;background:#c7cede}
.pa-splitter:hover i,.pa-splitter.drag i{background:var(--brand)}
.pa-main{display:flex;flex-direction:column;min-width:0;min-height:0;background:#fff}
.pa-toolbar{display:flex;gap:8px;align-items:center;padding:9px 12px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.pa-toolbar b{font-size:var(--f-sm);word-break:break-all}
.pa-rename{font:inherit;font-size:var(--f-sm);padding:4px 8px;border:1px solid var(--brand);border-radius:7px;min-width:220px}
.pa-seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.pa-seg button{border:0;background:#fff;font:inherit;font-size:var(--f-xs);padding:5px 10px;cursor:pointer;color:var(--ink-2)}
.pa-seg button.on{background:var(--brand);color:#fff}
.pa-stage{flex:1;min-height:0;overflow:auto;background:var(--surface-2);cursor:grab;touch-action:pan-x pan-y}
.pa-stage.panning{cursor:grabbing;user-select:none}
.pa-canvas{display:inline-block;min-width:100%;padding:6px 14px 18px}
.pa-empty{max-width:420px;margin:40px auto;text-align:center;color:var(--ink-2);line-height:1.9}
.pa-empty b{display:block;font-size:var(--f-md);color:var(--ink);margin-bottom:8px}
.pa-legacy{max-width:640px;margin:16px auto;padding:14px 16px;border:1px solid #f2c46d;background:#fffaf0;border-radius:12px;line-height:1.8}
.pa-legacy-host:empty{display:none}
.pa-legacy b{display:block;margin-bottom:4px}
.pa-legacy .names{color:var(--ink-2);font-size:var(--f-sm)}
@media(max-width:820px){
  .pa-page{height:auto;min-height:0}
  .pa-work{grid-template-columns:1fr;grid-template-rows:auto 8px minmax(0,1fr)}
  .pa-side{max-height:170px;border-right:0;border-bottom:1px solid var(--line)}
  .pa-splitter{cursor:default;display:none}
}
@media print{
  .no-print,.pa-top,.pa-lede,.pa-side,.pa-splitter,.pa-toolbar,.pa-progress,.pa-legacy{display:none!important}
  .pa-page,.pa-work,.pa-main,.pa-stage{display:block;height:auto;overflow:visible;border:0;background:#fff;padding:0}
  .pa-canvas{zoom:1!important;padding:0}
  .stdpaper .sheet,.stdpaper .half{zoom:1!important;box-shadow:none!important}
}
`;

const SIDE_KEY = 'tiku.pa.sideW';
const ZOOM_KEY = 'tiku.pa.zoom';
const VERSION_KEY = 'tiku.pa.version';
const BLANK_KEY = 'tiku.pa.blank';
const BLANK_OPTIONS = [0, 8, 16, 24];
const DEFAULT_SIDE = 270;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function prefNum(key, fallback) {
  try { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : fallback; } catch { return fallback; }
}
function savePref(key, val) { try { localStorage.setItem(key, String(val)); } catch { /* 隐私模式忽略 */ } }
function prefStr(key, fallback) {
  try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}

function safeName(title) {
  return (String(title || '标准卷').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)) || '标准卷';
}

function printPaper(html) {
  const w = window.open('', '_blank');
  if (!w) { toast('打印窗口被浏览器拦了，请允许弹窗，或改用「导出」', 5000); return false; }
  w.document.open();
  w.document.write(html);
  w.document.close();
  const go = () => { try { w.focus(); w.print(); } catch { /* 用户取消打印 */ } };
  if (w.document.readyState === 'complete') setTimeout(go, 250);
  else w.onload = () => setTimeout(go, 250);
  return true;
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  const side0 = clamp(prefNum(SIDE_KEY, DEFAULT_SIDE), 160, 560);
  const zoom0 = initialZoom(ZOOM_KEY, 100);
  let version = prefStr(VERSION_KEY, 'plain') === 'full' ? 'full' : 'plain';   // 纯试卷 / 含解析
  let blankMm = Number(prefStr(BLANK_KEY, '0'));                               // 每题留白（mm）
  if (!BLANK_OPTIONS.includes(blankMm)) blankMm = 0;

  el.innerHTML = `
    <div class="pa-page" data-pa-page>
      <div class="pa-top no-print">
        <button class="btn btn-xs" data-pa-back title="返回题库">← 题库</button>
        <h1 class="h1">试卷归档</h1>
        <span class="badge" data-pa-count></span>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-pa-print>打印</button>
        <button class="btn btn-xs" data-pa-export>导出…</button>
      </div>
      <p class="pa-lede lede no-print">整卷录入的卷子按高考卷式 <b>A3</b> 标准版归档在这里，卷名可以改。左边选卷、拖中间分隔条调目录宽窄；右边卷面可缩放、按住拖动平移。纯试卷版正文没有答案，含解析版把解析单独印在卷末，不占题目位置。</p>
      <div class="pa-work" data-pa-work style="--pa-side-w:${side0}px">
        <aside class="pa-side no-print">
          <input class="pa-search" data-pa-search placeholder="搜卷名…" aria-label="搜卷名">
          <div class="pa-side-list" data-pa-list></div>
        </aside>
        <div class="pa-splitter no-print" data-pa-splitter title="左右拖动调整目录宽度；双击复位"><i></i></div>
        <section class="pa-main">
          <div class="pa-toolbar no-print">
            <b data-pa-title>标准卷</b>
            <button class="btn btn-xs" data-pa-rename title="给这份卷改名">✎ 改名</button>
            <button class="btn btn-xs" data-pa-copy title="另存为副本（题还是那一份）">⧉ 副本</button>
            <button class="btn btn-xs" data-pa-remove title="只移出归档，题目不会删">移出归档</button>
            <span class="spacer"></span>
            <span class="hint" style="margin:0">版本</span>
            <div class="pa-seg" data-pa-ver>
              <button data-pa-v="plain" class="${version === 'plain' ? 'on' : ''}">纯试卷</button>
              <button data-pa-v="full" class="${version === 'full' ? 'on' : ''}">含解析</button>
            </div>
            <span class="hint" style="margin:0">留白</span>
            <select data-pa-blank title="每题下方留白，打印与导出同步" style="padding:4px 6px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
              <option value="0"${blankMm === 0 ? ' selected' : ''}>无</option>
              <option value="8"${blankMm === 8 ? ' selected' : ''}>小</option>
              <option value="16"${blankMm === 16 ? ' selected' : ''}>中</option>
              <option value="24"${blankMm === 24 ? ' selected' : ''}>大</option>
            </select>
            <span class="hint" style="margin:0">缩放</span>
            <button class="btn btn-xs" data-pa-zoom-out title="缩小">−</button>
            <span class="mono" data-pa-zoom-label style="min-width:46px;text-align:center">${Math.round(zoom0 * 100)}%</span>
            <button class="btn btn-xs" data-pa-zoom-in title="放大">＋</button>
            <button class="btn btn-xs" data-pa-zoom-fit title="按窗口宽度缩放">适应宽度</button>
            <button class="btn btn-xs" data-pa-zoom-reset title="回到 100%">100%</button>
          </div>
          <div class="pa-progress" data-pa-progress></div>
          <div class="pa-legacy-host" data-pa-legacy-host></div>
          <div class="pa-stage" data-pa-stage>
            <div class="pa-canvas" data-pa-canvas></div>
          </div>
        </section>
      </div>
      <style>${PREVIEW_CSS}${ARCHIVE_CSS}${EXPORT_PANEL_CSS}</style>
    </div>`;

  const work = el.querySelector('[data-pa-work]');
  const splitter = el.querySelector('[data-pa-splitter]');
  const stage = el.querySelector('[data-pa-stage]');
  const canvas = el.querySelector('[data-pa-canvas]');
  const listHost = el.querySelector('[data-pa-list]');
  const legacyHost = el.querySelector('[data-pa-legacy-host]');
  const titleEl = el.querySelector('[data-pa-title]');
  const countEl = el.querySelector('[data-pa-count]');
  const searchEl = el.querySelector('[data-pa-search]');
  const zoomLabel = el.querySelector('[data-pa-zoom-label]');
  const progress = createProgress(el.querySelector('[data-pa-progress]'));
  progress.busy('正在整理整卷…（题库大时稍等）');

  let items = [];      // [{ archive, questions }]
  let legacy = [];     // 老卷（还没挂档案）
  let activeIdx = 0;

  const active = () => items[activeIdx]?.archive ?? null;
  const activeQuestions = () => items[activeIdx]?.questions ?? [];

  /* ---- 缩放 + 卷面拖拽平移：与组卷「试卷预览」共用 ui/paper-viewer.js 那一份 ---- */
  const viewer = mountPaperViewer({ stage, canvas, zoomLabel, zoom: zoom0, zoomKey: ZOOM_KEY });
  el.querySelector('[data-pa-zoom-in]')?.addEventListener('click', () => viewer.applyZoom(viewer.zoom + 0.15));
  el.querySelector('[data-pa-zoom-out]')?.addEventListener('click', () => viewer.applyZoom(viewer.zoom - 0.15));
  el.querySelector('[data-pa-zoom-reset]')?.addEventListener('click', () => viewer.applyZoom(1));
  el.querySelector('[data-pa-zoom-fit]')?.addEventListener('click', () => viewer.fit());

  /* ---- 左侧目录拖拽调宽 ---- */
  let splitting = false, sx = 0, sw = 0;
  const curSideW = () => parseFloat(work.style.getPropertyValue('--pa-side-w')) || DEFAULT_SIDE;
  splitter.addEventListener('pointerdown', (e) => {
    splitting = true; sx = e.clientX; sw = curSideW();
    splitter.setPointerCapture?.(e.pointerId);
    splitter.classList.add('drag');
    document.body.style.cursor = 'col-resize';
    e.preventDefault();
  });
  splitter.addEventListener('pointermove', (e) => {
    if (!splitting) return;
    const w = clamp(Math.round(sw + e.clientX - sx), 160, Math.min(560, work.clientWidth - 260));
    work.style.setProperty('--pa-side-w', `${w}px`);
  });
  const endSplit = () => {
    if (!splitting) return;
    splitting = false;
    splitter.classList.remove('drag');
    document.body.style.cursor = '';
    savePref(SIDE_KEY, curSideW());
  };
  splitter.addEventListener('pointerup', endSplit);
  splitter.addEventListener('pointercancel', endSplit);
  splitter.addEventListener('dblclick', (e) => {
    e.preventDefault();
    work.style.setProperty('--pa-side-w', `${DEFAULT_SIDE}px`);
    savePref(SIDE_KEY, DEFAULT_SIDE);
  });

  /* ---- 标题区 ---- */
  const paintTitle = () => {
    const a = active();
    titleEl.textContent = a ? a.title : '标准卷';
  };

  /* ---- 卷面渲染 ---- */
  const renderPaper = () => {
    const a = active();
    if (!a) return;
    canvas.innerHTML = standardPaperHtml({
      title: a.title,
      meta: items[activeIdx]?.meta ?? '',
      questions: activeQuestions(),
      answers: version === 'full' ? 'appendix' : 'none',   // 纯试卷版正文绝不出现答/解
      sizeToggle: false,                                    // 归档恒 A3，不给 A4 预览开关
      blankMm,
    });
    viewer.applyZoom(viewer.zoom, false);   // innerHTML 重来一遍，缩放倍数要补回去
  };

  const showPaper = (idx) => {
    if (!items[idx]) return;
    activeIdx = idx;
    paintTitle();
    listHost.querySelectorAll('[data-pa-idx]').forEach((b) => b.classList.toggle('on', Number(b.dataset.paIdx) === idx));
    renderPaper();
    stage.scrollTop = 0; stage.scrollLeft = 0;
  };

  const paintList = (kw = '') => {
    const k = kw.trim().toLowerCase();
    const shown = items.map((it, i) => ({ it, i })).filter(({ it }) => !k || it.archive.title.toLowerCase().includes(k));
    listHost.innerHTML = shown.length
      ? shown.map(({ it, i }) => `<button class="pa-item${i === activeIdx ? ' on' : ''}" data-pa-idx="${i}"><b>${esc(it.archive.title)}</b><span>${esc(it.meta || '0 题')}</span></button>`).join('')
      : '<div class="hint" style="font-size:var(--f-xs);padding:8px">没有匹配的卷子</div>';
    listHost.querySelectorAll('[data-pa-idx]').forEach((b) => b.addEventListener('click', () => showPaper(Number(b.dataset.paIdx))));
  };

  const emptyHtml = () => `<div class="pa-empty">
      <b>还没有整卷录入的卷子</b>
      <p>以整卷（PDF / Word / 图片）形式导入、或带卷名的题，入库后会自动归到这里，按高考卷式 A3 标准版呈现。</p>
      <p>单题录入的题不进归档，仍留在题库列表里，随时能点开看题。</p>
    </div>`;

  /* ---- 载入 ---- */
  const reload = async ({ keepActive = true } = {}) => {
    const archives = await registry.listArchives();
    const withQ = await Promise.all(archives.map(async (a) => {
      const questions = await registry.questionsOf(a);
      return { archive: a, questions, meta: registry.summarize(a, questions).meta };
    }));
    items = withQ;
    countEl.textContent = `共 ${items.length} 份卷`;
    if (!items.length) {
      activeIdx = 0;
      paintTitle();
      canvas.innerHTML = emptyHtml();
      paintList(searchEl.value);
      return;
    }
    activeIdx = keepActive ? clamp(activeIdx, 0, items.length - 1) : 0;
    paintList(searchEl.value);
    showPaper(activeIdx);
  };

  /* ---- 老卷接管（用户点了确认才动数据） ---- */
  const legacyBanner = () => {
    if (!legacy.length) return '';
    const names = legacy.slice(0, 5).map((g) => g.title).join('、') + (legacy.length > 5 ? ` 等 ${legacy.length} 份` : '');
    return `<div class="pa-legacy no-print">
      <b>检测到 ${legacy.length} 份老卷还没进归档</b>
      <div class="names">${esc(names)}</div>
      <div class="hint" style="margin:6px 0 10px">接管只建索引（卷名 + 题号 + 版式），不改题、不复制题目。你也可以先不接管，题照旧在题库里。</div>
      <div class="row" style="gap:8px">
        <button class="btn btn-xs" data-pa-adopt>接管并归档</button>
        <button class="btn btn-xs" data-pa-dismiss>先不接管</button>
      </div>
    </div>`;
  };

  const scanLegacy = async () => {
    try {
      const { rows } = await data.list('question', { limit: 100000 });
      const archivedKeys = new Set(items.map((it) => it.archive.key));
      legacy = legacyPaperGroups(rows).filter((g) => !archivedKeys.has(g.key));
    } catch { legacy = []; }
  };

  const wireLegacy = () => {
    el.querySelector('[data-pa-adopt]')?.addEventListener('click', async () => {
      const names = legacy.map((g) => `· ${g.title}（${g.questionIds.length} 题）`).join('\n');
      if (!window.confirm(`把下面 ${legacy.length} 份卷接管进归档？\n\n${names}\n\n只建索引，不改题、不删题。`)) return;
      progress.busy('正在接管老卷…');
      let ok = 0;
      for (const g of legacy) {
        try { await registry.adoptLegacy(g); ok += 1; } catch { /* 单份失败不拦其余 */ }
      }
      legacy = [];
      legacyHost.innerHTML = '';
      await reload({ keepActive: false });
      await scanLegacy();
      progress.done(`已接管 ${ok} 份卷`);
      setTimeout(() => progress.hide(), 1600);
    });
    el.querySelector('[data-pa-dismiss]')?.addEventListener('click', () => {
      el.querySelector('.pa-legacy')?.remove();
    });
  };

  /* ---- 改名 ---- */
  el.querySelector('[data-pa-rename]')?.addEventListener('click', () => {
    const a = active();
    if (!a) return;
    const host = titleEl;
    host.innerHTML = `<input class="pa-rename" data-pa-rename-input maxlength="80" aria-label="卷名">`;
    const inp = host.querySelector('input');
    inp.value = a.title;
    inp.focus();
    inp.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const v = commit ? inp.value.trim() : '';
      if (!commit || !v || v === a.title) { paintTitle(); return; }
      registry.renameArchive(a.id, v).then((r) => {
        a.title = r.title;
        items[activeIdx].archive.title = r.title;
        paintTitle();
        paintList(searchEl.value);
        renderPaper();      // 卷头也要跟着改名，别只改左边目录
        if (r.duplicates.length) toast(`已改名。注意：还有一份卷也叫「${v}」，建议区分一下`, 3600);
        else toast(`已改名为「${r.title}」`);
      }).catch((e) => { toast(humanError(e, '改名失败')); paintTitle(); });
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
  });

  /* ---- 副本 / 移出 ---- */
  el.querySelector('[data-pa-copy]')?.addEventListener('click', async () => {
    const a = active();
    if (!a) return;
    try {
      const r = await registry.duplicateArchive(a.id);
      await reload({ keepActive: false });
      const idx = items.findIndex((it) => it.archive.id === r.id);
      if (idx >= 0) showPaper(idx);
      toast(`已另存副本「${r.title}」`);
    } catch (e) { toast(humanError(e, '另存副本失败')); }
  });

  el.querySelector('[data-pa-remove]')?.addEventListener('click', async () => {
    const a = active();
    if (!a) return;
    if (!window.confirm(`把「${a.title}」移出归档？\n\n只移出归档，题目一道都不会删，随时能重新导入或接管回来。`)) return;
    try {
      await registry.removeArchive(a.id);
      await reload({ keepActive: false });
      toast('已移出归档（题目仍在题库）');
    } catch (e) { toast(humanError(e, '移出失败')); }
  });

  /* ---- 双版本切换 ---- */
  el.querySelectorAll('[data-pa-v]').forEach((b) => b.addEventListener('click', () => {
    version = b.dataset.paV === 'full' ? 'full' : 'plain';
    savePref(VERSION_KEY, version);
    el.querySelectorAll('[data-pa-v]').forEach((x) => x.classList.toggle('on', x.dataset.paV === version));
    renderPaper();
    toast(version === 'full' ? '含解析版：解析单独印在卷末，不占题目位置' : '纯试卷版：正文不含答案', 2200);
  }));

  el.querySelector('[data-pa-blank]')?.addEventListener('change', (e) => {
    const n = Number(e.target.value);
    blankMm = BLANK_OPTIONS.includes(n) ? n : 0;
    savePref(BLANK_KEY, blankMm);
    renderPaper();
    toast(blankMm ? `每题下方留白 ${blankMm}mm，打印和导出同步生效` : '已取消留白', 2200);
  });

  /* ---- 导出面板 ---- */
  // 与组卷页共用 ui/export-panel.js（用户 2026-11-20 拍板：两边不各写一套，改一处就都改到）
  const pagesOf = (qCount, content, size) => {
    const base = content === 'key' ? 0 : 4;
    if (content === 'plain') return base;
    const per = size === 'a4' ? 8 : 16;      // 每页能放多少道解析（粗估）
    return base + Math.max(1, Math.ceil(qCount / per));
  };

  const nameOf = (st, title) => {
    const tag = st.content === 'key' ? '答案解析' : st.content === 'student' ? '含解析' : '纯试卷';
    const ext = st.format === 'docx' ? 'docx' : st.format === 'pdf' ? 'pdf' : 'html';
    return `${safeName(title)}-${tag}-${EXPORT_SIZES[st.size].label.slice(0, 2)}.${ext}`;
  };

  /** 真导出：按面板选项出文件（版式只作用于这一次，档案里的 A3 不动） */
  const doExport = async (st) => {
    const a = active();
    if (!a) return { ok: false, error: '没有选中的卷' };
    const meta = items[activeIdx]?.meta ?? '';
    const questions = activeQuestions();
    const withAnswers = st.content === 'student';
    const answersOnly = st.content === 'key';
    const picker = st.where === 'pick';
    const name = nameOf(st, a.title);

    if (st.format === 'docx') {
      const bytes = buildArchiveDocx({
        title: a.title, meta, questions,
        size: st.size, withAnswers, answersOnly, blankMm,
      });
      const r = await saveFile(bytes, name, { mime: DOCX_MIME, description: 'Word 文档', picker });
      if (r.ok) toast(r.where === 'picked' ? '已保存到所选位置' : '已导出 Word（在下载目录）');
      return r;
    }

    const html = buildPrintableHtml({
      title: a.title, meta, questions,
      size: st.size, withAnswers, answersOnly, blankMm,
    });

    if (st.format === 'pdf') {
      if (!printPaper(html)) return { ok: false, error: '打印窗口被拦，请允许弹窗后重试' };
      toast('在打印对话框里把「目标」选成「另存为 PDF」即可', 5200);
      return { ok: true, where: 'print' };
    }

    const r = await saveFile(html, name, { mime: 'text/html;charset=utf-8', description: '网页（可打印）', picker });
    if (r.ok) toast(r.where === 'picked' ? '已保存到所选位置' : '已导出 HTML（在下载目录）');
    return r;
  };

  const openExport = () => {
    const a = active();
    if (!a) return;
    const qn = activeQuestions().length;
    openExportPanel({
      title: `导出「${a.title}」`,
      subtitle: '归档版式 A3 · 导出可换纸',
      remember: 'archive',
      groups: [
        {
          key: 'size',
          title: '版式（只影响这次导出，不改归档）',
          options: [
            { v: 'a3', label: 'A3 横向两栏', sub: '归档标准 · 420×297' },
            { v: 'a4', label: 'A4 纵向单栏', sub: '普通打印机 · 210×297' },
            { v: 'b4', label: 'B4 横向两栏', sub: '常见试卷纸 · 364×257' },
          ],
        },
        {
          key: 'content',
          title: '内容',
          options: [
            { v: 'plain', label: '纯试卷', sub: '正文不含答案' },
            { v: 'student', label: '试卷 + 解析', sub: '解析单独起页放卷末' },
            { v: 'key', label: '只要答案解析', sub: '不印题目' },
          ],
        },
        {
          key: 'format',
          title: '文件格式',
          options: [
            { v: 'html', label: 'HTML', sub: '排版最稳，可打印存 PDF' },
            { v: 'pdf', label: 'PDF', sub: '走打印对话框另存为' },
            { v: 'docx', label: 'Word (.docx)', sub: '公式可编辑，个别分栏会重排' },
          ],
        },
        {
          key: 'where',
          title: '保存位置',
          options: [
            { v: 'pick', label: '选择文件夹', sub: canPickSaveLocation() ? '弹系统另存为' : '这台浏览器不支持', disabled: !canPickSaveLocation() },
            { v: 'download', label: '默认下载目录', sub: '最省事，一定有' },
          ],
        },
      ],
      summarize: (st) => ({
        fileName: nameOf(st, a.title),
        rows: [
          ['纸张', EXPORT_SIZES[st.size].label],
          ['页数', `约 ${pagesOf(qn, st.content, st.size)} 页`],
          ['答案', st.content === 'plain' ? '不含（纯试卷）' : st.content === 'student' ? '含（卷末单独起页）' : '只有答案'],
          ['题数', `${qn} 题`],
          ['保存', st.where === 'pick' ? '弹系统另存为' : '默认下载目录'],
        ],
        tip: saveLocationHint(),
      }),
      run: doExport,
    });
  };

  el.querySelector('[data-pa-export]')?.addEventListener('click', openExport);
  el.querySelector('[data-pa-print]')?.addEventListener('click', () => {
    const a = active();
    if (!a) return;
    const html = buildPrintableHtml({
      title: a.title, meta: items[activeIdx]?.meta ?? '', questions: activeQuestions(),
      size: 'a3', withAnswers: version === 'full', answersOnly: false, blankMm,
    });
    printPaper(html);
  });

  searchEl?.addEventListener('input', () => paintList(searchEl.value));
  el.querySelector('[data-pa-back]')?.addEventListener('click', () => goScreen('bank'));

  /* ---- 启动 ---- */
  (async () => {
    try {
      await reload({ keepActive: false });
      await scanLegacy();
      if (legacy.length) {
        legacyHost.innerHTML = legacyBanner();
        wireLegacy();
      } else {
        legacyHost.innerHTML = '';
      }
      progress.done(items.length ? `已整理 ${items.length} 份卷` : '暂无整卷');
      setTimeout(() => progress.hide(), 1500);
    } catch (e) {
      progress.fail('读取失败：' + humanError(e));
      canvas.innerHTML = emptyHtml();
    }
  })();

  // 导出依赖的常量在测试里也会被断言，挂到页面上便于排查
  el.querySelector('[data-pa-page]')?.setAttribute('data-pa-sizes', Object.keys(EXPORT_SIZES).join(','));
}
