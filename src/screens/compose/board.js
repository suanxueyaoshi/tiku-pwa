// 组卷「卷面编排」：左边常驻试题篮，右边是能直接拖的卷面。
//
// 用户 2026-11-21 定的形态：
//   ① 按住题卡上下拖 → 改顺序（落在哪道题的上半/下半，就插到它前/后）；
//   ② 题卡拖到左边试题篮 → 移出（题还在题库里，想反悔拖回来）；
//   ③ 篮里的题拖到卷面 → 加入（同时从篮里拿走，篮是"待用区"不是"收藏夹"）；
//   ④ 篮里的题拖到某题右侧的橙色「换这道」→ 替换，被换下的题回篮里。
//
// 界面上不新增开关：能拖的地方都能拖，拖到哪里有线/靶提示，松手写库并重排。
// 换纸、内容档位这些仍然是导出时的事，这里一个字不写（用户 2026-11-20 拍板）。
import * as compose from '../../modules/compose/index.js';
import * as bank from '../../modules/bank/index.js';
import * as renderMod from '../../modules/render/index.js';
import { TYPES } from '../bank/views.js';
import { toast, goScreen } from '../../modules/shell/index.js';
import { toastError } from '../../ui/action.js';
import { esc } from '../../ui/util.js';
import { mountPointerDrag, DRAG_EDIT_CSS } from '../../ui/drag-edit.js';
import { standardPaperHtml, buildPrintableHtml, PREVIEW_CSS } from '../../modules/standard-paper/index.js';
import { mountPaperViewer, initialZoom } from '../../ui/paper-viewer.js';
import { openPaperExport, printHtml } from './export.js';
import { precheck } from '../../modules/compose/precheck.js';
import { mountSealDrag } from './seal.js';

const PV_ZOOM_KEY = 'tiku.compose.previewZoom';
const SIDE_KEY = 'tiku.compose.sideW';
const OFF_KEY = 'tiku.compose.sideOff';
const SIDE_MIN = 180;
const SIDE_MAX = 420;
const UNDO_MAX = 20;

/** 侧栏宽度/折叠/筛词：只在内存里跟着页面走，宽度和折叠记本机 */
const ui = { sideW: 250, off: false, rightOff: false, filter: '', loaded: false, expanded: new Set() };
/** 每种拖拽操作的撤销栈（只在这次会话里，最多 20 步） */
const undo = new Map();

function loadUi() {
  if (ui.loaded) return;
  ui.loaded = true;
  try {
    const w = Number(localStorage.getItem(SIDE_KEY));
    if (Number.isFinite(w) && w >= SIDE_MIN && w <= SIDE_MAX) ui.sideW = w;
    ui.off = localStorage.getItem(OFF_KEY) === '1';
  } catch { /* 无痕模式忽略 */ }
}

function shortStem(q, n = 14) {
  const s = String(q?.stem ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

async function pushUndo(paperId, items, note) {
  const arr = undo.get(paperId) ?? [];
  // 试题篮也要一起记：拖进/拖出都会同时改卷子和篮，只回滚卷子会让同一道题
  // 既在卷里又留在篮里（反过来也一样），越撤越乱。
  let cart = null;
  try { cart = await bank.cart(); } catch { cart = null; }
  arr.push({ items: JSON.parse(JSON.stringify(items ?? [])), cart, note });
  while (arr.length > UNDO_MAX) arr.shift();
  undo.set(paperId, arr);
}

/**
 * 挂载卷面编排区。
 * ctx: { paperId, paper, questions, onChange, onListChange, trashPush }
 *   onChange    —— 数据变了之后重画整个详情（页面负责）
 *   trashPush   —— 移出/替换时把原条目记进回收区（页面负责，题不销毁）
 */
export async function mountBoard(host, ctx = {}) {
  const paperId = ctx.paperId;
  let paper = ctx.paper;
  if (!host || !paperId || !paper) return { destroy() { /* 没有卷子可编 */ } };
  loadUi();

  let questions = ctx.questions ?? {};
  const onChange = ctx.onChange ?? (async () => {});
  const onListChange = ctx.onListChange ?? (async () => {});
  const trashPush = ctx.trashPush ?? (() => {});
  const onAdjust = ctx.onAdjust ?? (() => {});
  const ac = new AbortController();
  const listen = (target, type, fn, extra) => {
    target.addEventListener(type, fn, { ...(extra ?? {}), signal: ac.signal });
  };

  let basket = await bank.cartQuestions().catch(() => []);
  let items = paper.items ?? [];
  let inPaper = new Set(items.map((it) => it.questionId));

  /* ---------------- 渲染 ---------------- */

  // 用户 2026-11-21：预览下方的题卡列表整块删掉。卷面只在「试卷预览」里呈现（归档同款 A3），
  // 拖题、换题、移出都在那张卷上完成；单题分值用体检条「套分」，空卷/追加用卷面空白处落点。
  // 分组仍留在数据里（卷内索引、整组排序照旧），只是不再渲染成一行行题卡。

  const basketGroups = () => {
    const kw = ui.filter.trim().toLowerCase();
    const shown = kw
      ? basket.filter((q) => String(q.stem ?? '').toLowerCase().includes(kw)
        || String(TYPES[q.type] ?? '').includes(kw))
      : basket;
    const map = new Map();
    for (const q of shown) {
      const t = q.type || 'other';
      if (!map.has(t)) map.set(t, []);
      map.get(t).push(q);
    }
    return map;
  };

  const basketItemHtml = (q) => {
    const used = inPaper.has(q.id);
    const dead = Boolean(q.__invalid);
    const tag = dead ? '<span class="cb-bk-tag bad">失效</span>' : used ? '<span class="cb-bk-tag">已在卷中</span>' : '';
    return `<div class="cb-bk${used || dead ? ' cb-bk-used' : ''}" data-drag-card data-from="basket"
        data-qid="${esc(q.id)}" data-type="${esc(q.type || '')}" ${used || dead ? 'data-nodrag="1"' : ''}>
      <div class="cb-bk-grip" data-drag-handle>⠿</div>
      <div class="cb-bk-body">
        <span class="cb-bk-stem">${dead ? esc(q.stem) : renderMod.mathStr(String(q.stem ?? '').slice(0, 46))}</span>
        ${tag}
      </div>
    </div>`;
  };

  const basketListHtml = () => {
    const map = basketGroups();
    if (!basket.length) {
      return '<p class="cb-bk-empty">篮子是空的。<br>在题库里点「+ 加入篮」攒题，回来就能拖进卷子。</p>';
    }
    if (!map.size) return '<p class="cb-bk-empty">没有匹配的题，换个词。</p>';
    return [...map.entries()].map(([type, list]) => `<div class="cb-bk-grp">
      <div class="cb-bk-grp-h">${esc(TYPES[type] ?? type)}<span>${list.length}</span></div>
      ${list.map(basketItemHtml).join('')}
    </div>`).join('');
  };

  /* ---------------- 卷面区顶部：横向体检 + 试卷预览（原右栏内容，用户 2026-11-21 要求搬上来） ---------------- */

  // 预览每次重绘都会换掉容器节点，旧阅览器要一起撤掉，别让滚轮/拖拽监听越攒越多
  let previewViewer = null;

  function issueList() {
    const out = [];
    const seen = new Map();
    items.forEach((it, i) => {
      const q = questions[it.questionId];
      const no = i + 1;
      if (!q) { out.push({ no, qid: it.questionId, text: '题目已删除' }); return; }
      const key = String(it.questionId);
      if (seen.has(key)) out.push({ no, qid: it.questionId, text: `与第 ${seen.get(key)} 题重复` });
      else seen.set(key, no);
      const hasAns = q.parts?.[0]?.answer || q.answer || q.parts?.[0]?.solution || q.solution;
      if (!hasAns) out.push({ no, qid: it.questionId, text: '缺答案' });
    });
    return out;
  }

  function paintRight() {
    // 体检横条 + 试卷预览都挂在卷面区顶部；右栏已取消，仍复用 paintRight 这个名字避免动调用点
    const right = host.querySelector('[data-check]');
    const pvHost = host.querySelector('[data-preview]');
    if (!right || !pvHost) return;
    const check = precheck(paper, questions, { content: 'teacher' });
    const diff = { easy: 0, medium: 0, hard: 0 };
    for (const it of items) {
      const d = questions[it.questionId]?.difficulty;
      if (d === 'easy' || d === 'medium' || d === 'hard') diff[d] += 1;
    }
    const issues = issueList();
    const gap = check.stats.declared ? check.stats.declared - check.stats.scoreSum : 0;
    // 分组头去掉后，整组排序挪到这里（只有一组时没得排，不显示）
    const groupNames = [...new Set(items.map((it) => it.group || '试题'))];
    const grpTools = groupNames.length > 1
      ? `<div class="cr-grps">${groupNames.map((g, gi) => `<span class="cr-grp">
          ${esc(g)}
          <button class="btn btn-xs" data-grp-move="${esc(g)}:-1" ${gi === 0 ? 'disabled' : ''} title="整组上移">↑</button>
          <button class="btn btn-xs" data-grp-move="${esc(g)}:1" ${gi === groupNames.length - 1 ? 'disabled' : ''} title="整组下移">↓</button>
        </span>`).join('')}</div>`
      : '';
    // 预览直接套用试卷归档那一套：同一份 standardPaperHtml（A3 四页同屏），
    // 不再自己画一张简化 A4 纸，也不给"跟随/A3/A4"开关——换纸只在导出时选。
    const pvQuestions = () => items.map((it, i) => {
      const q = questions[it.questionId]
        ?? { id: it.questionId, type: 'solve', stem: `（第 ${i + 1} 题已删除）` };
      // 卷面按题型重排过，拖拽落点不能靠题号猜：直接把卷内索引/组带过去
      return { ...q, _i: i, _group: it.group || '试题' };
    });
    const pvMeta = () => {
      const h = paper.header ?? {};
      return [h.subject ? `${h.subject}试卷` : '', h.duration ? `时间：${h.duration} 分钟` : '',
        h.totalScore ? `满分：${h.totalScore} 分` : ''].filter(Boolean).join('　　');
    };

    right.innerHTML = `
      <div class="cr-health">
        <b class="cr-title">卷面体检</b><span class="badge">实时</span>
        <div class="cr-kpis">
          <div><b>${items.length}</b><span>题</span></div>
          <div><b>${check.stats.scoreSum}</b><span>分</span></div>
          <div><b class="${issues.length ? 'bad' : ''}">${issues.length}</b><span>疑点</span></div>
        </div>
        <div class="cr-dist">易 ${diff.easy} · 中 ${diff.medium} · 难 ${diff.hard}</div>
        ${gap ? `<div class="cr-gap">距卷头满分 ${gap > 0 ? '差' : '超'} ${Math.abs(gap)} 分</div>` : ''}
        ${issues.length
          ? `<div class="cr-issues">${issues.slice(0, 6).map((x) => `<button class="cr-issue" data-locate="${esc(x.qid)}">第 ${x.no} 题 · ${esc(x.text)}</button>`).join('')}</div>`
          : '<div class="cr-ok">✓ 没发现明显问题</div>'}
        <div class="cr-adjust">
          <button class="btn btn-xs" data-adjust="settings">卷头</button>
          <button class="btn btn-xs" data-adjust="score">套分</button>
          <button class="btn btn-xs" data-adjust="spec">细目表</button>
          <button class="btn btn-xs" data-adjust="sheet">答题卡</button>
          ${grpTools}
        </div>
      </div>`;
    previewViewer?.destroy();
    const pvZoom0 = initialZoom(PV_ZOOM_KEY, 100);
    pvHost.innerHTML = `
      <div class="cr-pv-h"><b>试卷预览</b><span class="badge">归档同款 A3</span><span class="spacer"></span>
        <button class="btn btn-xs" data-pv-print title="按归档 A3 版打印这张卷">打印</button>
        <button class="btn btn-xs" data-pv-export title="版式、内容、格式一次选完（不改卷子）">导出…</button>
        <span class="hint" style="margin:0">缩放</span>
        <button class="btn btn-xs" data-pv-zoom-out title="缩小">−</button>
        <span class="mono" data-pv-zoom-label style="min-width:46px;text-align:center">${Math.round(pvZoom0 * 100)}%</span>
        <button class="btn btn-xs" data-pv-zoom-in title="放大">＋</button>
        <button class="btn btn-xs" data-pv-zoom-fit title="适应窗口宽度">适应宽度</button>
        <button class="btn btn-xs" data-pv-zoom-reset title="回到 100%">100%</button>
      </div>
      <div class="cr-pv" data-pv data-pv-stage><div class="cr-pv-canvas" data-pv-canvas></div></div>`;
    const pvStage = pvHost.querySelector('[data-pv-stage]');
    const pvCanvas = pvHost.querySelector('[data-pv-canvas]');
    previewViewer = mountPaperViewer({
      stage: pvStage, canvas: pvCanvas,
      zoomLabel: pvHost.querySelector('[data-pv-zoom-label]'),
      zoom: pvZoom0, zoomKey: PV_ZOOM_KEY,
    });
    pvCanvas.innerHTML = standardPaperHtml({
      title: paper.title || '未命名试卷', meta: pvMeta(),
      questions: pvQuestions(), answers: 'none', sizeToggle: false, interactive: true,
    });
    previewViewer.applyZoom(previewViewer.zoom, false);   // 换了 innerHTML，缩放补回去

    host.querySelectorAll('[data-locate]').forEach((b) => b.addEventListener('click', () => {
      // 下面题卡列表已删，疑点只在「试卷预览」的卷面上定位：高亮那道题并把它滚进预览可视区。
      const card = [...host.querySelectorAll('[data-pv-stage] [data-drag-card][data-from="paper"]')]
        .find((c) => c.dataset.qid === b.dataset.locate);
      if (!card) return;
      const stage = host.querySelector('[data-pv-stage]');
      if (stage) {
        const cr = card.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        stage.scrollBy({ top: cr.top - sr.top - 12, left: cr.left - sr.left - 12, behavior: 'smooth' });
      }
      card.classList.add('cb-flash');
      setTimeout(() => card.classList.remove('cb-flash'), 1800);
    }));
    host.querySelectorAll('[data-adjust]').forEach((b) => b.addEventListener('click', () => {
      ctx.onAdjust?.(b.dataset.adjust);
    }));
    host.querySelector('[data-pv-zoom-in]')?.addEventListener('click', () => previewViewer.applyZoom(previewViewer.zoom + 0.15));
    host.querySelector('[data-pv-zoom-out]')?.addEventListener('click', () => previewViewer.applyZoom(previewViewer.zoom - 0.15));
    host.querySelector('[data-pv-zoom-reset]')?.addEventListener('click', () => previewViewer.applyZoom(1));
    host.querySelector('[data-pv-zoom-fit]')?.addEventListener('click', () => previewViewer.fit());
    host.querySelector('[data-pv-export]')?.addEventListener('click', () => openPaperExport(paperId));
    host.querySelector('[data-pv-print]')?.addEventListener('click', () => {
      printHtml(buildPrintableHtml({
        title: paper.title || '未命名试卷', meta: pvMeta(), questions: pvQuestions(),
        size: 'a3', withAnswers: false, answersOnly: false,
      }), '在打印对话框里把「目标」选成「另存为 PDF」即可存 PDF');
    });
    // 体检条重绘后整组按钮是新的节点，每次重绘后在这里重绑
    host.querySelectorAll('[data-check] [data-grp-move]').forEach((b) => b.addEventListener('click', async () => {
      const [g, dir] = String(b.dataset.grpMove).split(':');
      try {
        const r = await compose.moveGroup(paperId, g, Number(dir));
        if (!r.ok) { toast(Number(dir) < 0 ? '已经是第一组了' : '已经是最后一组了'); return; }
        await done();
      } catch (err) { toastError(err); }
    }));
  }

  const usable = basket.filter((q) => !q.__invalid && !inPaper.has(q.id)).length;

  host.innerHTML = `
    <style>${PREVIEW_CSS}${DRAG_EDIT_CSS}${BOARD_CSS}</style>
    <div class="cb${ui.off ? ' cb-off' : ''}" style="--cbw:${ui.sideW}px">
      <aside class="cb-side" data-basket>
        <div class="cb-side-h">
          <b>试题篮</b><span class="badge" data-basket-n>${basket.length}</span>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-side-toggle title="${ui.off ? '展开试题篮' : '收起试题篮'}">${ui.off ? '›' : '‹'}</button>
        </div>
        <div class="cb-side-b">
          <input class="cb-filter" data-basket-q placeholder="筛题干 / 题型" value="${esc(ui.filter)}">
          <div data-basket-list>${basketListHtml()}</div>
        </div>
        <div class="cb-side-f">
          <span>篮里可用 <b data-basket-usable>${usable}</b> 题</span>
          <button class="btn btn-xs" data-go-bank>去题库加题</button>
        </div>
      </aside>
      <div class="cb-split" data-split title="拖动调整试题篮宽度"></div>
      <div class="cb-main">
        <div class="cb-tip" data-cb-tip>
          在「试卷预览」的卷面上直接拖题：上下拖改顺序，拖到左边试题篮＝移出，拖回来＝加入，拖到题右侧＝换这道。<b>Ctrl+Z</b> 撤销。
          <span class="spacer"></span>
          <button class="btn btn-xs" data-right-toggle>${ui.rightOff ? '展开体检与预览' : '收起体检与预览'}</button>
        </div>
        <div class="cb-top" data-cb-top>
          <div data-check></div>
          <div data-preview></div>
        </div>
      </div>
    </div>`;

  // 卷面区顶部：横向体检 + 试卷预览（不用点开就能看见）
  paintRight();
  mountSealDrag(host, paperId, { openDetail: onChange });

  const basketEl = host.querySelector('[data-basket]');
  const tipEl = host.querySelector('[data-cb-tip]');
  const tipBase = tipEl.innerHTML;
  const setTip = (html) => { tipEl.innerHTML = html ? `<span class="cb-tip-live">${html}</span>` : tipBase; };

  /* ---------------- 落点判定 ---------------- */

  const hitTest = (x, y, payload) => {
    const el = document.elementFromPoint(x, y);
    // 侧栏用矩形判（往外放宽一圈）：老师习惯"往左边一扔"，扔到侧栏下方的空白也该算数
    if (basketEl) {
      const br = basketEl.getBoundingClientRect();
      const bottom = Math.max(br.bottom, Math.min(window.innerHeight - 12, br.top + 340));
      if (x >= br.left - 14 && x <= br.right + 14 && y >= br.top - 14 && y <= bottom) {
        return { kind: 'basket', el: basketEl };
      }
    }
    if (!el) return null;
    const card = el.closest?.('[data-drag-card]');
    if (card && host.contains(card)) {
      const r = card.getBoundingClientRect();
      // 从篮里拖过来时，卡片右侧 54px 是「换这道」靶区；卷内排序时不出这个靶
      if (payload.from === 'basket' && x > r.right - 54) {
        // place 一定要给：引擎靠它区分「替换靶」和普通高亮
        return { kind: 'replace', place: 'replace', el: card, qid: card.dataset.qid, i: Number(card.dataset.i), before: null };
      }
      return {
        kind: 'card',
        el: card,
        qid: card.dataset.qid,
        i: Number(card.dataset.i),
        g: card.dataset.g,
        before: y < r.top + r.height / 2,
      };
    }
    // 预览卷面按题型重排，题卡列表已删；卷面上的题都带 data-g，落到某题上就跟着那题的组走。
    // 空白处（页边/栏间/密封线区）：从篮拖过来＝追加到卷末。
    if (el.closest?.('[data-pv-stage]')) {
      const stage = host.querySelector('[data-pv-stage]');
      return { kind: 'append', group: '', el: stage?.querySelector('.cr-pv-canvas') ?? stage };
    }
    return null;
  };

  const hoverText = (t, payload) => {
    if (!t) return '';
    if (t.kind === 'basket') return payload.from === 'paper' ? '松开：<b>移出到试题篮</b>（题库不删）' : '';
    if (t.kind === 'replace') return '松开：<b>换掉第 ' + (t.i + 1) + ' 题</b>，原题回试题篮';
    if (t.kind === 'card') {
      const no = t.before ? t.i + 1 : t.i + 2;
      const verb = payload.from === 'basket' ? '插入到' : '移到';
      return '松开：' + verb + '第 ' + no + ' 题' + (t.before ? '前' : '后');
    }
    if (t.kind === 'append') {
      return t.group ? '松开：<b>追加到「' + esc(t.group) + '」末尾</b>' : '松开：<b>追加到卷末</b>';
    }
    return '';
  };

  const ghostOf = (payload) => {
    const q = payload.from === 'basket'
      ? basket.find((x) => x.id === payload.qid)
      : questions[payload.qid];
    if (!q) return null;
    const g = document.createElement('div');
    g.innerHTML = `<span class="gh-tag">${esc(TYPES[q.type] ?? '题目')}</span>
      <div class="gh-stem">${renderMod.mathStr(String(q.stem ?? '').slice(0, 80))}</div>`;
    return g;
  };

  /* ---------------- 数据操作 ---------------- */

  /**
   * 局部重绘：拖拽 / 改分 / 换题只更新这三块，不把整个详情（含抽屉和面板）推倒重画。
   * 这样老师视线不跳、右栏体检与印样跟着变，Ctrl+Z 的撤销栈也不会因为重建而断。
   */
  async function repaintLocal() {
    const fresh = await compose.get(paperId);
    paper = fresh ?? paper;
    items = paper.items ?? [];
    const qids = items.map((it) => it.questionId);
    const qmap = {};
    for (const qid of qids) {
      try { qmap[qid] = await bank.get(qid); } catch { qmap[qid] = null; }
    }
    questions = qmap;
    basket = await bank.cartQuestions().catch(() => []);
    inPaper = new Set(qids);

    host.querySelector('[data-basket-list]').innerHTML = basketListHtml();
    const n = host.querySelector('[data-basket-n]');
    if (n) n.textContent = String(basket.length);
    const usable = host.querySelector('[data-basket-usable]');
    if (usable) usable.textContent = String(basket.filter((q) => !q.__invalid && !inPaper.has(q.id)).length);
    paintRight();
    await onChange();
  }

  const done = async (msg) => {
    if (msg) toast(msg, 2400);
    await repaintLocal();
    await onListChange();
  };

  const latest = async () => {
    const p = await compose.get(paperId);
    return p?.items ?? [];
  };

  /** 卷内改顺序（可能同时换组） */
  const moveInPaper = async (qid, target) => {
    const list = await latest();
    const from = list.findIndex((it) => it.questionId === qid);
    if (from < 0) return;
    let to;
    let g = list[from].group;
    if (target.kind === 'card') {
      to = target.before ? target.i : target.i + 1;
      g = target.g;
      if (from < to) to -= 1;
    } else if (target.kind === 'append') {
      if (target.group) g = target.group;
      to = target.group
        ? list.reduce((acc, it, i) => ((it.group || '试题') === target.group ? i + 1 : acc), 0)
        : list.length;
      if (from < to) to -= 1;
    } else return;
    to = Math.max(0, Math.min(list.length - 1, to));
    if (to === from) return done('原地没动，顺序没变');
    await pushUndo(paperId, list, '调整顺序');
    await compose.moveItemTo(paperId, qid, { index: to, group: g });
    return done('已移到第 ' + (to + 1) + ' 题');
  };

  /** 从篮里加入卷面（加完就从篮拿走，篮是待用区） */
  const addFromBasket = async (qid, target) => {
    const list = await latest();
    let index = list.length;
    let group = '';
    if (target.kind === 'card') {
      index = target.before ? target.i : target.i + 1;
      group = target.g;
    } else if (target.kind === 'append' && target.group) {
      group = target.group;
      index = list.reduce((acc, it, i) => ((it.group || '试题') === target.group ? i + 1 : acc), 0);
    }
    await pushUndo(paperId, list, '加入题目');
    const r = await compose.addQuestion(paperId, qid, { index, group });
    await bank.cartRemove(qid);
    return done('已加入第 ' + (r.index + 1) + ' 题');
  };

  /** 替换：新题从篮来，旧题回篮（并在回收区留一份，能反悔） */
  const replaceAt = async (targetQid, newQid, idx) => {
    const list = await latest();
    const old = list.find((it) => it.questionId === targetQid);
    if (!old) return done('这道题已经不在这张卷子里了');
    await pushUndo(paperId, list, '换题');
    await compose.replaceItemAt(paperId, targetQid, newQid);
    await bank.cartRemove(newQid);
    await bank.cartAdd(targetQid);
    trashPush({ item: old, index: Number.isFinite(idx) ? idx : 0, stem: shortStem(questions[targetQid]) });
    return done('已换题，原题回到试题篮');
  };

  /** 移出：卷面 → 篮。题不销毁，只在卷子里拿掉。 */
  const removeToBasket = async (qid) => {
    const list = await latest();
    const idx = list.findIndex((it) => it.questionId === qid);
    if (idx < 0) return;
    await pushUndo(paperId, list, '移出题目');
    await compose.removeItem(paperId, qid);
    await bank.cartAdd(qid);
    trashPush({ item: list[idx], index: idx, stem: shortStem(questions[qid]) });
    return done('已移出到试题篮，想反悔再拖回来');
  };

  const onDrop = async (target, payload) => {
    setTip('');
    if (!target) return toast('没放到位置，题没动', 2000);
    try {
      if (payload.from === 'paper' && target.kind === 'basket') return await removeToBasket(payload.qid);
      if (payload.from === 'paper' && (target.kind === 'card' || target.kind === 'append')) {
        return await moveInPaper(payload.qid, target);
      }
      if (payload.from === 'basket' && target.kind === 'replace') {
        return await replaceAt(target.qid, payload.qid, target.i);
      }
      if (payload.from === 'basket' && (target.kind === 'card' || target.kind === 'append')) {
        return await addFromBasket(payload.qid, target);
      }
      // 篮里拖回篮里、卷面扔到自己身上：都是原地不动
      return done('原地没动');
    } catch (err) {
      toastError(err);
    }
  };

  // 拖拽时贴在界面上的位置牌：源卡标「原第 N 题」，落点标「放到第 M 题 / 移出到篮 / 追加到卷末」。
  // 牌是 fixed 的，不随 A3 卷面缩放，缩到多小都能看清题目具体落到哪。
  const originLabelOf = (payload) => (payload.from === 'basket' ? '试题篮 · 拿走' : '原第 ' + (Number(payload.i) + 1) + ' 题');
  const markLabelOf = (t, payload) => {
    if (!t) return '';
    if (t.kind === 'basket') return payload.from === 'paper' ? '移出到试题篮' : '放回试题篮';
    if (t.kind === 'replace') return '换掉第 ' + (t.i + 1) + ' 题';
    if (t.kind === 'card') return '放到第 ' + (t.before ? t.i + 1 : t.i + 2) + ' 题';
    if (t.kind === 'append') return t.group ? '追加到「' + t.group + '」末尾' : '追加到卷末';
    return '';
  };

  const drag = mountPointerDrag({
    root: host,
    signal: ac.signal,
    ghostOf,
    hitTest,
    originLabelOf,
    markOf: markLabelOf,
    onHover: (t, payload) => setTip(hoverText(t, payload)),
    onDrop,
    canStart: (card) => !card.dataset.nodrag,
  });

  /* ---------------- 侧栏：宽度 / 折叠 / 筛选 / 去题库 ---------------- */

  host.querySelector('[data-split]')?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const root = host.querySelector('.cb');
    const startX = e.clientX;
    const startW = ui.sideW;
    const move = (ev) => {
      ui.sideW = Math.max(SIDE_MIN, Math.min(SIDE_MAX, Math.round(startW + (ev.clientX - startX))));
      root?.style.setProperty('--cbw', ui.sideW + 'px');
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      try { localStorage.setItem(SIDE_KEY, String(ui.sideW)); } catch { /* 无痕模式忽略 */ }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, { signal: ac.signal });

  host.querySelector('[data-side-toggle]')?.addEventListener('click', () => {
    ui.off = !ui.off;
    host.querySelector('.cb').classList.toggle('cb-off', ui.off);
    try { localStorage.setItem(OFF_KEY, ui.off ? '1' : '0'); } catch { /* 无痕模式忽略 */ }
  });

  host.querySelector('[data-basket-q]')?.addEventListener('input', (e) => {
    ui.filter = e.target.value;
    host.querySelector('[data-basket-list]').innerHTML = basketListHtml();
  });

  host.querySelector('[data-go-bank]')?.addEventListener('click', () => { goScreen('bank'); });

  /* ---------------- 右栏折叠（只切 class，不重绘 DOM） ---------------- */
  // 单题分值用体检条「套分」；换题＝从篮拖到目标题右侧；移出＝拖到篮；整组排序在 paintRight 里绑。
  // 下方题卡列表删掉后，这里不再有分值框/换题/移出按钮，也就不必再绑。

  host.querySelector('[data-right-toggle]')?.addEventListener('click', (e) => {
    ui.rightOff = !ui.rightOff;
    host.querySelector('.cb')?.classList.toggle('cb-right-off', ui.rightOff);
    e.currentTarget.textContent = ui.rightOff ? '展开体检与预览' : '收起体检与预览';
  });

  /* ---------------- 撤销（Ctrl/⌘+Z 或顶栏按钮） ---------------- */

  async function undoLast() {
    const arr = undo.get(paperId);
    if (!arr?.length) { toast('这一次组卷里还没有可撤销的操作', 2000); return; }
    const last = arr.pop();
    try {
      await compose.updateItems(paperId, last.items);
      // 卷子和篮是两步写库，撤销也要两步一起退回去，否则同一道题会两处都在
      if (Array.isArray(last.cart)) await bank.cartSetIds(last.cart);
      await done('已撤销：' + last.note);
    } catch (err) { toastError(err); }
  }

  listen(window, 'keydown', async (e) => {
    if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== 'z') return;
    if (e.target?.closest?.('input,textarea,select')) return;   // 输入框里交给浏览器自己撤销
    const arr = undo.get(paperId);
    if (!arr?.length) return;
    e.preventDefault();
    await undoLast();
  });

  return {
    destroy() {
      drag.destroy();
      previewViewer?.destroy();
      ac.abort();
    },
    undo: undoLast,
  };
}

/** 卷面编排区的样式（cb- 前缀，不与页面其它块抢类名） */
export const BOARD_CSS = `
.cb{display:grid;grid-template-columns:var(--cbw,250px) 8px minmax(0,1fr);align-items:start;gap:0 10px}
.cb-off{grid-template-columns:46px minmax(0,1fr)}
.cb-right-off .cb-top{display:none}
.cb-off .cb-split,.cb-off .cb-side-b,.cb-off .cb-side-f,.cb-off .cb-side-h b,.cb-off .cb-side-h .badge{display:none}
.cb-off .cb-side{min-height:120px;background:#f1f5fb}
.cb-off .cb-side-h{flex-direction:column;padding:10px 4px;gap:6px}
.cb-side{position:sticky;top:10px;max-height:calc(100vh - 96px);display:flex;flex-direction:column;
  border:1px solid var(--line);border-radius:12px;background:#fbfcfe;overflow:hidden}
.cb-side-h{display:flex;align-items:center;gap:6px;padding:9px 10px;border-bottom:1px solid var(--line);font-size:var(--f-sm)}
.cb-side-b{flex:1;overflow:auto;padding:8px 10px}
.cb-side-f{display:flex;align-items:center;gap:6px;padding:8px 10px;border-top:1px solid var(--line);
  font-size:var(--f-xs);color:var(--ink-3);flex-wrap:wrap}
.cb-filter{width:100%;padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit;
  font-size:var(--f-xs);margin-bottom:8px;background:#fff}
.cb-split{cursor:col-resize;align-self:stretch;min-height:200px;border-radius:4px;margin:0 2px}
.cb-split:hover{background:var(--brand-soft)}
.cb-main{min-width:0;padding-left:12px}
.cb-tip{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;
  padding:7px 10px;border:1px dashed var(--line);border-radius:9px;background:#fbfcfd;
  font-size:var(--f-xs);color:var(--ink-3)}
.cb-tip b{color:var(--ink-2)}
.cb-tip-live{color:var(--brand);font-weight:600}
.cb-top{margin-bottom:10px}
/* 下方题卡列表已删，疑点在卷面上高亮这一下还需要 */
.cb-flash{outline:2px solid var(--brand);outline-offset:2px;background:var(--brand-soft)!important}
.cb-bk-grp{margin-bottom:10px}
.cb-bk-grp-h{display:flex;align-items:center;gap:6px;font-size:var(--f-xs);color:var(--ink-3);margin:0 0 4px 2px}
.cb-bk-grp-h span{background:var(--surface-2);border-radius:6px;padding:0 5px}
.cb-bk{position:relative;display:grid;grid-template-columns:12px minmax(0,1fr);gap:5px;align-items:start;
  padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:#fff;margin:4px 0;
  cursor:grab;font-size:var(--f-xs)}
.cb-bk:hover{border-color:#c7dbff}
.cb-bk.cb-bk-used{opacity:.62;cursor:default;background:var(--surface-2)}
.cb-bk-grip{color:#c2c9d6;line-height:1.4}
.cb-bk-body{min-width:0;line-height:1.5;color:var(--ink-2)}
.cb-bk-stem{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cb-bk-tag{display:inline-block;margin-top:2px;font-size:10px;color:#067647;background:#e8f6ee;
  border-radius:4px;padding:0 4px}
.cb-bk-tag.bad{color:#b42318;background:#fdecea}
/* 体检横条：题数/分数/疑点 + 难度 + 疑点定位 + 快捷调整，一行铺开 */
.cr-health{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap;border:1px solid var(--line);
  border-radius:11px;background:#fff;padding:8px 12px;margin-bottom:8px}
.cr-title{font-size:var(--f-sm)}
.cr-kpis{display:flex;gap:6px}
.cr-kpis div{border:1px solid var(--line);border-radius:8px;background:var(--surface-2);padding:4px 12px;text-align:center}
.cr-kpis b{font-size:16px;margin-right:3px}
.cr-kpis b.bad{color:var(--bad)}
.cr-kpis span{font-size:var(--f-xs);color:var(--ink-3)}
.cr-dist{font-size:var(--f-xs);color:var(--ink-2)}
.cr-gap{font-size:var(--f-xs);color:var(--warn);background:var(--warn-soft);border-radius:6px;padding:4px 7px}
.cr-ok{font-size:var(--f-xs);color:var(--ok)}
.cr-issues{display:flex;gap:4px;flex-wrap:wrap}
.cr-issue{border:1px solid #f3d9ab;background:var(--warn-soft);color:var(--warn);border-radius:6px;
  padding:3px 7px;font:inherit;font-size:var(--f-xs);text-align:left;cursor:pointer}
.cr-issue:hover{border-color:var(--warn)}
.cr-adjust{display:flex;gap:4px;flex-wrap:wrap;align-items:center}
.cr-grps{display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding-left:8px;border-left:1px solid var(--line)}
.cr-grp{display:inline-flex;gap:2px;align-items:center;font-size:var(--f-xs);color:var(--ink-2)}
/* 试卷预览：归档同款 A3 标准卷，同一套缩放/拖拽平移，限高不挡卷面 */
.cr-pv-h{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:var(--f-sm);padding:2px 2px 6px}
.cr-pv{height:clamp(320px,calc(100vh - 340px),720px);overflow:auto;background:var(--surface-2);border:1px solid var(--line);
  border-radius:9px;cursor:grab;touch-action:pan-x pan-y}
.cr-pv.panning{cursor:grabbing;user-select:none}
.cr-pv-canvas{display:inline-block;min-width:100%;padding:4px 12px 14px}
/* 卷面上的题可拖：插入线要贴着题，所以这里给相对定位 */
.cr-pv .q[data-drag-card]{position:relative;cursor:grab}
.cr-pv .q[data-drag-card]:hover{background:#f5f9ff;outline:1px dashed #c7dbff}
@media(max-width:1180px){
  .cb{grid-template-columns:1fr}
  .cb-split{display:none}
  .cb-side{position:static;max-height:180px;margin-bottom:8px}
  .cb-main{padding-left:0}
  .cb-off,.cb.cb-right-off.cb-off{grid-template-columns:1fr}
}
`;
