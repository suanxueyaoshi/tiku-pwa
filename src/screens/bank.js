// 题库（真数据）：列表、筛选、新增/编辑、查重提示、提交共享库
import { openBankModal as modal } from './bank/modal.js';
import { askPrompt } from '../ui/ask.js';
import { confirmAction, toastError } from '../ui/action.js';
import { installPasteSanitizer, normalizeMixedMathText } from '../ui/clipboard.js';
import * as bank from '../modules/bank/index.js';
import { subjectOptionsHtml, displaySubject, normalizeSubject, getSubject, typeLabel, DEFAULT_SUBJECT, ALL_SUBJECTS } from '../modules/subject/index.js';
import * as data from '../modules/data/index.js';
import * as concept from '../modules/concept/index.js';
import { loadChapters, fillChapterSelect, chapterEditorField, chapterBadge, wireChapterManager } from './bank/chapter-wire.js';
import { collectQuestion } from './bank/editor-model.js';
import { suggestAll } from '../modules/concept/auto-tag.js';
import * as ocr from '../modules/ocr/index.js';
import { makeResizable } from '../ui/col-resize.js';
import * as auth from '../modules/auth/index.js';
import * as renderMod from '../modules/render/index.js';
import { toast, toastAction, goScreen } from '../modules/shell/index.js';
import { esc, paintPager as paintPagerShared } from '../ui/util.js';
import { stemCellHtml, subjectTagHtml } from './bank/views.js';
import { mountOnboarding } from '../ui/onboarding.js';
import { openTagReview } from './bank/tag-review.js';
import { openPreview, launchQuestionToBoard } from './bank/preview.js';
import { openPublicDedup, openMyDedup } from './bank/public-dedup.js';
import { wireBatch } from './bank/batch.js';
import { openFeedbackBox } from './bank/feedback-box.js';
import { openMyFeedback } from './bank/my-feedback.js';
import { openShareCheck } from './bank/share-check.js';
import { bankToolbar } from './bank/toolbar.js';
import { wireFilters } from './bank/filters.js';
import { openConceptPicker } from './bank/concept-picker.js';
import { openConceptFilter } from './bank/concept-filter.js';
import { favIds, isFav, toggleFav, recentIds, touchRecent } from './bank/favorites.js';
import { wireOnlyTabs, wireFavButtons } from './bank/favorites-ui.js';
import { cardHtml, metaLineHtml } from './bank/cards.js';
import { wireRowMenus } from './bank/row-menu.js';
import { makeDrawer } from './bank/drawer.js';
import { openQuestionCart, refreshQuestionCart } from '../ui/question-cart.js';
import { humanError } from '../ui/errors.js';
import { openCropImage } from '../ui/crop-image.js';
import { renderCheckResult } from './bank/check.js';
import { paintBatches } from './bank/batches.js';
import { paintConcepts } from './bank/concepts.js';
import { mountFinder } from './bank/finder.js';
import { createQuestionEditor, newQuestion } from './bank/question-editor.js';
import { EXAM_TYPES, yearOptions, REGIONS } from '../modules/bank/exam-meta.js';
import { createProgress } from '../ui/progress.js';
import { wireBankCartDrag, BANK_CART_DRAG_CSS } from './bank/cart-drag.js';
export const meta = { id: 'bank', title: '题库', group: '备课', badge: '真数据' };
const DIFF = { easy: '易', medium: '中', hard: '难' };
const TYPES = { choice: '单选', multi: '多选', judge: '判断', fill: '填空', solve: '解答' };
const GRADES = ['', '初一', '初二', '初三', '高一', '高二', '高三', '中职一', '中职二', '中职三'];
const SOURCES = ['', '真题', '模拟', '自编', '改编', '教材'];
const state = {
  q: { keyword: '', difficulty: '', tag: '', type: '', chapterPath: '' },
  only: '',            // '' | 'fav' | 'recent'
  page: 0,             // 当前第几页（从 0 开始）
  pageSize: 20,        // 一页多少条
  editing: null,       // { id?, stem, answer, difficulty, tags, type, visibility }
  rows: [],            // 当前这一页的题目
  selected: new Set(), // 勾选中的题 id（批量操作用）
  check: null,
  density: (() => { try { return localStorage.getItem('tiku.bank.density') || 'comfort'; } catch { return 'comfort'; } })(),
  subject: ALL_SUBJECTS,   // P1：默认看全部科目，别让语文/物理题一进题库就"消失"
  view: (() => { try { return localStorage.getItem('tiku.bank.view') || 'table'; } catch { return 'table'; } })(),
  sort: 'relevance',   // 相关度 / 最新 / 题号；找题条有可见开关
};
// 题库 ↔ 试题篮拖拽：每次进入本页注销上一次的监听，切屏后不留残留
let dragAbort = null;
export async function render(el, ctx = {}) {
  dragAbort?.abort();
  dragAbort = new AbortController();
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  if (ctx.keyword != null) { state.q.keyword = String(ctx.keyword); state.page = 0; }
  el.innerHTML = `
    ${bankToolbar(s, state)}
      <div data-onboarding></div>
      <!-- 2026-11-16 融合：找题区不再自带卡片壳，与上方工具条共用 .bank-shell 这一张卡 -->
      <div class="bank-work" data-bank-work data-finder-section>
      <!-- 找题条（四个入口；搜索框收在「直接搜」入口里）与展开后的左目录，由 finder.js 填充；
           display:contents 让它们参与下面这个两栏网格，收起时只占一条窄条。 -->
      <div data-bank-finder></div>
      <div class="bank-work-main" data-bank-work-main>
        <div class="bank-status" data-bank-status></div>
        <div data-advanced hidden style="margin:8px 0;padding:10px;border:1px solid var(--line-soft);border-radius:10px;background:#fbfcfd">
          <p class="hint" style="margin:0 0 8px">不常用的收在这里。「知识点来源 / 批次 / 含已停用」属于盘库状态，不在找题主路上。</p>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            <select data-f="grade" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              <option value="">全部年级</option>
              ${GRADES.filter(Boolean).map((g) => `<option value="${g}">${g}</option>`).join('')}
            </select>
            <select data-f="conceptSource" title="按知识点是怎么来的筛：方便核对自动标的" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              <option value="">全部知识点来源</option>
              <option value="auto">机器标的（待核对）</option>
              <option value="verified">已核对</option>
              <option value="manual">我手标的</option>
              <option value="none">还没标</option>
            </select>
            <select data-f="source" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              <option value="">全部来源</option>
              ${SOURCES.filter(Boolean).map((v) => `<option value="${v}">${v}</option>`).join('')}
            </select>
            <select data-f="year" title="按真题年份筛" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              <option value="">全部年份</option>
              ${yearOptions().map((y) => `<option value="${y}">${y}</option>`).join('')}
            </select>
            <select data-f="examType" title="春考/夏考" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              <option value="">全部考试类型</option>
              ${EXAM_TYPES.filter(([v]) => v).map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}
            </select>
            <select data-f="region" title="按命题地区筛" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              <option value="">全部地区</option>
              ${REGIONS.filter(Boolean).map((r) => `<option value="${r}">${r}</option>`).join('')}
            </select>
            <select data-f="conceptId" data-concept-select style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff;max-width:220px">
              <option value="">全部知识点</option>
            </select>
            <select data-f="chapterPath" data-chapter-select title="按教材进度找题：选章 = 整章，选节 = 只这一节" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff;max-width:220px">
              <option value="">全部章节</option>
            </select>
            <select data-f="batchId" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff;max-width:200px" data-batch-select>
              <option value="">全部批次</option>
            </select>
            <select data-f="difficulty" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              <option value="">全部难度</option><option value="easy">易</option><option value="medium">中</option><option value="hard">难</option>
            </select>
            <select data-f="type" style="padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              <option value="">全部题型</option>
              ${Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
            </select>
            <input data-f="tag" placeholder="标签" style="width:110px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">
            <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
              <input type="checkbox" data-f-retired> 含已停用
            </label>
          </div>
        </div>
        <div class="bank-split">
        <div class="card bank-questions">
          <div class="row" style="gap:8px;flex-wrap:wrap"><h2 style="margin:0">题目</h2><span class="badge" data-count></span><span class="hint" data-count-cart style="font-size:var(--f-xs)"></span>
            <span class="spacer"></span><span class="badge" data-cart-count>试题篮 0</span><button class="btn" data-cart-open disabled>查看试题篮</button></div>
          <div data-batch-bar hidden class="row" style="gap:8px;padding:8px 10px;margin-bottom:10px;background:var(--brand-soft);border-radius:10px">
            <b data-batch-count style="font-size:var(--f-sm)">已选 0 道</b>
            <button class="btn btn-xs" data-batch-cart>加入选题篮</button>
            <button class="btn btn-xs" data-batch-retire>停用</button>
            <button class="btn btn-xs" data-batch-unretire>恢复使用</button>
            <button class="btn btn-xs" data-batch-share>共享到公共题库</button>
            <button class="btn btn-xs" data-batch-chapter>设章节</button>
            <button class="btn btn-xs danger" data-batch-del>删除</button>
            <span class="spacer"></span>
            <button class="btn btn-xs" data-batch-clear>取消选择</button>
          </div>
          <div data-list style="margin-top:12px"><span class="badge">读取中…</span></div>
          <div data-pager></div>
        </div>
        <!-- 右下角常驻试题篮卡片已移除（2026-11-19）：试题篮统一走顶栏全局入口 + 列表头「查看选题篮」 -->
        </div>
      </div>
      <!-- 老筛选条接线仍需要这两个钩子；chips 由状态条统一显示，这里保持隐藏避免两套 -->
      <div class="row" data-filter-chips-bar hidden style="gap:6px;margin-top:8px;flex-wrap:wrap">
        <span data-filter-chips class="row" style="gap:4px;flex-wrap:wrap"></span>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-clear-filters title="把筛选条件全部清掉">清空筛选</button>
      </div>
      </div>
    </div>
    <div class="card" data-editor hidden></div>
    <div class="card" data-batches hidden></div>`;
  state.chapters = await loadChapters();
  fillChapterSelect(el, state.chapters, state.q.chapterPath ?? '');
  // 新首页先渲染（「直接搜」面板里的搜索框带 data-f="keyword"，全页唯一），再让老筛选条接线，两边共用同一份 state.q
  const finder = mountFinder({ el, state, refresh });
  wireFilters(el, state, refresh);
  // 按来源批次选题：演示页第 4 步。题库题入库时保留了 batchId，
  // 这里把它填进「全部批次」下拉；选中后 bank.list 会按 batchId 过滤。
  (async () => {
    const sel = el.querySelector('[data-batch-select]');
    if (!sel) return;
    const { rows: allQ = [] } = await bank.list({ limit: 100000, includeRetired: true }).catch(() => ({ rows: [] }));
    const byBatch = new Map();
    for (const r of allQ) {
      const k = String(r.batchId ?? '').trim();
      if (!k) continue;
      if (!byBatch.has(k)) byBatch.set(k, { n: 0, label: '' });
      const g = byBatch.get(k);
      g.n += 1;
      if (!g.label && (r.sourceFileName || r.source)) g.label = String(r.sourceFileName || r.source);
    }
    const prev = state.q.batchId ?? '';
    sel.innerHTML = '<option value="">全部批次</option>' + [...byBatch.entries()]
      .sort((a, b) => b[1].n - a[1].n)
      .map(([k, g]) => `<option value="${esc(k)}" ${k === prev ? 'selected' : ''}>${esc(g.label || '来源批次')} · ${g.n} 题</option>`).join('');
    if (prev && byBatch.has(prev)) sel.value = prev;
  })();
  el.querySelectorAll('[data-menu-toggle]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const name = btn.dataset.menuToggle;
    el.querySelectorAll('[data-menu-panel]').forEach((p) => {
      if (p.dataset.menuPanel !== name) p.hidden = true;
    });
    const panel = el.querySelector(`[data-menu-panel="${name}"]`);
    if (panel) panel.hidden = !panel.hidden;
  }));
  // 找题条默认收起，点「展开找题」就地展开（不再跳到页尾）。事件在 finder.js 内绑定。
  const applyDensity = () => {
    const table = el.querySelector('[data-list] table');
    if (!table) return;
    table.classList.remove('density-compact', 'density-comfort', 'density-spacious');
    table.classList.add(`density-${state.density}`);
    const pad = state.density === 'compact' ? 4 : state.density === 'spacious' ? 15 : 9;
    table.querySelectorAll('td').forEach((td) => {
      td.style.setProperty('padding-top', `${pad}px`, 'important');
      td.style.setProperty('padding-bottom', `${pad}px`, 'important');
    });
  };
  // 换学科时同步题型下拉，已在共享编辑器 question-editor.js 内绑定，这里不再重复。
  // P1：多了「全部科目」，点它不做归一化；其余按钮只可能是已注册 id
  el.querySelectorAll('[data-subject]').forEach((b) => b.addEventListener('click', () => {
    state.subject = b.dataset.subject === ALL_SUBJECTS ? ALL_SUBJECTS : normalizeSubject(b.dataset.subject);
    state.page = 0;
    el.querySelectorAll('[data-subject]').forEach((x) => x.classList.toggle('btn-primary', x.dataset.subject === state.subject));
    finder?.setSubject?.();  // 左目录跟着换科目：语文/英语的考点、教材才刷得出来
    refresh();
  }));
  el.querySelector('[data-density]')?.addEventListener('change', (e) => {
    state.density = e.target.value;
    try { localStorage.setItem('tiku.bank.density', state.density); } catch { /* 忽略 */ }
    applyDensity();
  });
  el.querySelector('[data-view]')?.addEventListener('change', (e) => {
    state.view = e.target.value;
    try { localStorage.setItem('tiku.bank.view', state.view); } catch { /* 忽略 */ }
    refresh();
  });
    /* ---------- 自动标一遍（不逐条看，只标高置信度） ---------- */
  el.querySelector('[data-autotag-fast]')?.addEventListener('click', async () => {
    const btn = el.querySelector('[data-autotag-fast]');
    btn.disabled = true;
    btn.textContent = '正在标…';
    createProgress(btn.parentElement).busy('正在自动打标签…（最多 5000 题，别关页面）');
    try {
      const { autoTagBank } = await import('../modules/concept/autotag-job.js');
      const r = await autoTagBank({ apply: true });
      if (!r.rows.length) toast(r.reason === 'no-concepts' ? '还没有知识点，先去「知识点」铺一套' : '没认出可标的题', 5000);
      else toast(`扫了 ${r.scanned} 题，自动标了 ${r.applied} 题（可点「知识点核对」看看对不对）`, 6000);
      refresh();
    } catch (err) { toastError(err, 5000); }
    btn.disabled = false;
    btn.textContent = '自动标一遍';
  });
  /* ---------- 知识点核对（代码在 bank/tag-review.js） ---------- */
  el.querySelector('[data-tag-review]')?.addEventListener('click', () => {
    openTagReview({
      onEdit: (q) => {
        state.editing = {
          id: q.id, type: q.type, stem: q.stem,
          answer: q.parts?.[0]?.answer ?? '',
          solution: q.parts?.[0]?.solution ?? '',
          optionsText: (q.options ?? []).join('\n'),
          images: q.images ?? [], difficulty: q.difficulty ?? 'medium',
          grade: q.grade ?? '', source: q.source ?? '',
          year: q.year ?? '', examType: q.examType ?? '', region: q.region ?? '',
          conceptIds: q.conceptIds ?? [], tags: (q.tags ?? []).join(','),
          chapterPath: q.chapterPath ?? '',
          visibility: q.visibility ?? 'private',
        };
        paintEditor();
        el.querySelector('[data-editor]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      },
    });
  });
  wireChapterManager(el, async () => {
    state.chapters = await loadChapters();
    fillChapterSelect(el, state.chapters, state.q.chapterPath ?? '');
    await refresh();
  });
  // 「＋ 新建题目」已搬到录题页「其他导入方式」（用户要求原样搬迁）。
  // 题库页只保留「编辑已有题目」；若旧链接/引导仍带着 tiku.bank.new 标记过来，
  // 就跳到录题页并自动展开新建题目区，不让老师找不到入口。
  /* ---------- 编辑抽屉（编辑器已抽到 bank/question-editor.js，题库页与录题页共用） ---------- */
  const drawer = makeDrawer({ el, close: () => { state.editing = null; paintEditor(); } });
  const editor = createQuestionEditor({
    host: el.querySelector('[data-editor]'),
    state,
    refresh: () => refresh(),
    drawer,
  });
  function paintEditor() { editor.paint(); }

  /** 分页条（共用实现，见 src/ui/util.js） */
  function paintPager(total) {
    const host = el.querySelector('[data-pager]');
    paintPagerShared(host, {
      total,
      page: state.page,
      pageSize: state.pageSize,
      onPage: (p) => {
        state.page = p;
        refresh();
        el.querySelector('[data-list]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      },
      onSize: (n) => { state.pageSize = n; state.page = 0; refresh(); },
    });
  }
  // 科目按钮上的题量：与列表共用同一套筛选口径，异步回填不阻塞列表渲染；
  // 快速连点时只认最后一次结果，避免旧数字盖掉新数字。
  let countSeq = 0;
  function paintSubjectCounts(q) {
    const seq = ++countSeq;
    const ids = state.only === 'fav' ? new Set(favIds())
      : state.only === 'recent' ? new Set(recentIds()) : null;
    bank.subjectCounts(q, ids).then((counts) => {
      if (seq !== countSeq) return;
      el.querySelectorAll('[data-subject-count]').forEach((n) => {
        const key = n.dataset.subjectCount;
        // 科目徽标按「题库可见 + 篮里」显示，题目进出篮不改变这里的总数。
        const v = (counts.visible?.[key] ?? counts[key]) + (counts.cart?.[key] ?? 0);
        n.textContent = v == null ? '' : String(v);
      });
    }).catch(() => {});
  }

  // 2026-11-16：工具条按钮常驻 DOM，refresh() 不会重建它们 —— 事件只能绑一次。
  // 原来绑在 refresh() 里，每刷一次多一层监听：点「收藏」会被来回切回原值，
  // 点「全部/我的题目」会连刷 N 次，看起来就是「点了下面没变」。
  let wiredPersistent = false;
  async function refresh() {
    // 名字表：列表里显示知识点标签用
    const allConcepts = await concept.list().catch(() => []);
    const conceptNames = new Map(allConcepts.map((c) => [c.id, c.name]));
    // 选了知识点：把它的子孙也算进来（筛"函数"要带出"单调性"下面的题）
    // 新首页的多选条件 / 智能搜索结果合进查询；老字段一个没动，extras 只带非默认值
    const ex = finder?.extras() ?? {};
    const q = { ...state.q, ...ex, onlyMine: false, scope: state.scope ?? 'all', includeRetired: Boolean(el.includeRetired) };
    if (q.conceptId) {
      const all = await concept.list().catch(() => []);
      q.conceptIds = concept.withDescendants(all, q.conceptId);
    }
    // 分页：一页 20 条
    q.limit = state.only ? 1000 : state.pageSize;
    q.offset = state.only ? 0 : state.page * state.pageSize;
    q.subject = state.subject;
    // 题库页「一处显示」：在篮里的题不进列表，但仍算在总数里（cartTotal）。
    // 只在题库页开这个开关，组卷换题 / 归档 / 统计走的还是 bank.list 默认口径。
    q.excludeCart = true;
    paintSubjectCounts(q);   // 科目按钮题量：同一口径异步回填
    let { rows, total, cartTotal = 0 } = await bank.list(q);
    // 当前页空了（删题/换条件后），自动退回有数据的页——不要给用户看空列表
    if (!rows.length && state.page > 0) {
      state.page = Math.max(0, Math.ceil(total / state.pageSize) - 1);
      q.offset = state.page * state.pageSize;
      ({ rows, total, cartTotal = 0 } = await bank.list(q));
    }
    state.rows = rows;
    // 总数恒定：显示 = 题库可见(total) + 篮中命中(cartTotal)
    finder?.sync(total + cartTotal, cartTotal, total);
    if (state.only === 'fav') {
      const ids = new Set(favIds());
      rows = rows.filter((r) => ids.has(r.id));
      total = rows.length;
      state.rows = rows;
    } else if (state.only === 'recent') {
      const ids = new Set(recentIds());
      rows = rows.filter((r) => ids.has(r.id));
      total = rows.length;
      state.rows = rows;
    }
    const ownerNames = await bank.ownerNames().catch(() => new Map());
    const cartIds = await bank.cart();
    el.querySelector('[data-count]').textContent = `${total} 条`;
    const cartHint = el.querySelector('[data-count-cart]');
    if (cartHint) cartHint.textContent = cartTotal ? `（另 ${cartTotal} 题在试题篮）` : '';
    bank.listMyFeedback().then((list) => {
      const b = el.querySelector('[data-my-feedback-count]');
      if (b) { b.hidden = !list.length; b.textContent = String(list.length); }
    }).catch(() => {});
    if (s.role === 'admin') bank.listFeedback().then((list) => {
      const b = el.querySelector('[data-feedback-count]');
      if (b) { b.hidden = !list.length; b.textContent = String(list.length); }
    }).catch(() => {});
    el.querySelector('[data-cart-count]').textContent = `试题篮 ${cartIds.length}`;
    el.querySelector('[data-cart-open]').disabled = cartIds.length === 0;
    refreshQuestionCart();
    el.querySelector('[data-list]').innerHTML = rows.length ? `
      <table>
        <thead><tr><th style="width:34px"><input type="checkbox" data-check-all title="全选这一页"></th><th>题干（点一下预览；竖线可拖）</th><th>题型</th><th>难度</th><th style="width:92px;white-space:nowrap">操作</th></tr></thead>
        <tbody>
        ${rows.map((r) => `<tr data-drag-card data-from="bank" data-qid="${esc(r.id)}" data-stem="${esc(String(r.stem ?? '').slice(0, 60))}">
          <td><span class="bank-drag-handle" data-drag-handle title="按住拖到试题篮">⠿</span><input type="checkbox" data-select="${esc(r.id)}"></td>
          <td class="clickable" data-preview="${esc(r.id)}" title="点一下看完整题目" style="white-space:normal;word-break:break-word;line-height:1.65">
            ${subjectTagHtml(r, state.subject === ALL_SUBJECTS)}
            ${stemCellHtml(r)}
            ${r.batchId ? `<span class="dm-chip blue" title="来源批次：${esc(r.sourceFileName || r.source || r.batchId)}">来源卷 · ${esc(String(r.sourceFileName || r.source || r.batchId).slice(0, 18))}</span>` : ''}
            ${metaLineHtml(r, { userId: s.user.id, conceptNames, ownerNames })}
          </td>
          <td>${typeLabel(r.subject, r.type)}</td>
          <td><span class="badge">${DIFF[r.difficulty] ?? r.difficulty}</span></td>
          <td style="white-space:nowrap;position:relative">
            <button class="btn btn-xs" data-boardq="${esc(r.id)}" title="去黑板讲这题">讲</button>${r.ownerId !== s.user.id ? `<button class="btn btn-xs" data-copy="${esc(r.id)}">复制</button>` : ''}
            <button class="btn btn-xs" data-row-more title="更多操作">⋯</button>
            <div data-row-menu hidden style="position:absolute;right:0;top:30px;z-index:20;background:#fff;border:1px solid var(--line);border-radius:10px;padding:5px;min-width:130px;box-shadow:0 8px 24px rgba(0,0,0,.12)">
              <button class="btn btn-xs" data-add-cart="${esc(r.id)}" style="width:100%;justify-content:flex-start">${cartIds.includes(r.id) ? '已在选题篮' : '加入选题篮'}</button>
              ${r.ownerId === s.user.id ? `
                <button class="btn btn-xs" data-edit="${esc(r.id)}" style="width:100%;justify-content:flex-start">编辑</button>
                <button class="btn btn-xs" data-retire="${esc(r.id)}" data-stage="${esc(r.stage ?? '')}" style="width:100%;justify-content:flex-start">${r.stage === 'retired' ? '恢复使用' : '停用'}</button>
                <button class="btn btn-xs" data-share="${esc(r.id)}" data-vis="${r.visibility ?? 'private'}" style="width:100%;justify-content:flex-start">${r.visibility === 'school' ? '取消共享' : '共享到公共题库'}</button>
                <button class="btn btn-xs" data-supersede="${esc(r.id)}" style="width:100%;justify-content:flex-start">标记已被替代</button>
                <button class="btn btn-xs danger" data-del="${esc(r.id)}" style="width:100%;justify-content:flex-start">删除</button>` : r.visibility === 'school' ? `<button class="btn btn-xs" data-feedback="${esc(r.id)}" style="width:100%;justify-content:flex-start">反馈这题</button>${s.role === 'admin' ? `<button class="btn btn-xs" data-supersede="${esc(r.id)}" style="width:100%;justify-content:flex-start">标记已被替代</button>` : ''}
              <button class="btn btn-xs" data-copy="${esc(r.id)}" style="width:100%;justify-content:flex-start">复制并编辑</button>` : '<span style="display:block;padding:6px;color:var(--ink-3);font-size:var(--f-xs)">别人的题：只读</span>'}
            </div>
          </td>
        </tr>`).join('')}
        </tbody>
      </table>` : (state.scope === 'shared' ? '<p style="color:var(--ink-3);margin:0">公共题库还是空的。别的老师把题「共享到公共题库」后，这里就能看到。</p>' : '<p style="color:var(--ink-3);margin:0">没有题目。点右上「新建题目」。</p>');
    if (state.view === 'card' && rows.length) {
      el.querySelector('[data-list]').innerHTML = `<div class="bank-cards">${rows.map((r) => cardHtml(r, { userId: s.user.id, cartIds, favIds: favIds(), conceptNames, ownerNames, showSubject: state.subject === ALL_SUBJECTS })).join('')}</div>`;
    }
    // 空结果给台阶：别只留一句「没有题目」，告诉老师怎么退回去
    if (!rows.length) {
      const host = el.querySelector('[data-list]');
      const hasCond = Object.values(state.q ?? {}).some((v) => String(v ?? '').trim())
        || (finder?.extras?.() && Object.keys(finder.extras()).some((k) => !['conceptMode', 'sort'].includes(k)));
      if (hasCond) {
        host.innerHTML = `<div class="bank-empty-help">
          <b>这个圈法一道题都没有</b>
          <p>别急着全部清空，试试下面任一个：</p>
          <div class="row" style="gap:6px;justify-content:center;flex-wrap:wrap">
            <button class="btn btn-xs" data-empty-clear>全部清空</button>
            <button class="btn btn-xs" data-empty-expand>展开找题面板改条件</button>
          </div>
          <p class="hint">也可以换个说法搜，或切到「按卷子找」看看别的卷子。</p>
        </div>`;
        host.querySelector('[data-empty-clear]')?.addEventListener('click', () => {
          el.querySelector('[data-clear-filters]')?.click();
          el.querySelector('[data-finder-clear-all]')?.click();
        });
        host.querySelector('[data-empty-expand]')?.addEventListener('click', () => {
          // 搜索框收在「直接搜」入口里，先切过去（会就地展开并聚焦），没找到再兜底展开
          const way = el.querySelector('[data-finder-way="search"]');
          if (way) way.click(); else el.querySelector('[data-finder-toggle]')?.click();
          el.querySelector('[data-finder-search]')?.focus({ preventScroll: true });
        });
      }
    }
    wireRowMenus(el);
    // 常驻按钮只绑一次（守卫见 refresh 上方的 wiredPersistent 注释）
    if (!wiredPersistent) {
      wiredPersistent = true;
      // 顶部：全部 / 我的题目 / 公共题库（这三个是「筛选」）
      el.querySelectorAll('[data-scope]').forEach((b) => {
        b.setAttribute('aria-pressed', String((state.scope ?? 'all') === b.dataset.scope));
        b.addEventListener('click', async () => {
          state.scope = b.dataset.scope;
          state.page = 0;
          el.querySelectorAll('[data-scope]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.scope === state.scope)));
          el.querySelectorAll('[data-public-dedup],[data-my-dedup]').forEach((x) => { x.hidden = false; });
          await refresh();
        });
      });
      // 「试卷归档」不是筛选，是入口：切到独立的归档页面（左边目录、右边标准卷）。
      el.querySelector('[data-open-archive]')?.addEventListener('click', () => goScreen('paper-archive'));
      wireOnlyTabs({ el, state, refresh });
      el.querySelector('[data-cart-open]')?.addEventListener('click', () => openQuestionCart());

      el.querySelector('[data-public-dedup]')?.addEventListener('click', () => {
        openPublicDedup({ modal, refresh, userId: s.user.id });
      });
      el.querySelector('[data-feedback-box]')?.addEventListener('click', () => openFeedbackBox({ modal, refresh }));
      el.querySelector('[data-go-fill]')?.addEventListener('click', () => goScreen('answer-fill'));
      el.querySelector('[data-real-lab]')?.addEventListener('click', () => goScreen('real-lab'));
      el.querySelector('[data-my-feedback]')?.addEventListener('click', () => openMyFeedback({ modal, refresh, userId: s.user.id, onEdit: openEdit }));

      el.querySelector('[data-my-dedup]')?.addEventListener('click', () => {
        openMyDedup({ modal, refresh });
      });
    }

    wireBatch({ el, rows, state, refresh, openEdit });
    const cartIdsNow = cartIds;

    paintPager(total);
    const listTable = el.querySelector('[data-list] table');
    if (listTable) makeResizable(listTable, 'bank-list');
    applyDensity();
    el.querySelectorAll('[data-preview]').forEach((cell) => cell.addEventListener('click', async () => {
      const q = await bank.get(cell.dataset.preview);
      touchRecent(q.id);
      openPreview({
        q, cartIds, mine: q.ownerId === s.user.id, modal, refresh,
        isFav: isFav(q.id),
        onFav: async () => { toast(toggleFav(q.id) ? '已收藏' : '已取消收藏'); },
        onEdit: () => {
          state.editing = {
            id: q.id, type: q.type, stem: q.stem,
            answer: q.parts?.[0]?.answer ?? '',
            solution: q.parts?.[0]?.solution ?? '',
            optionsText: (q.options ?? []).join('\n'),
            images: q.images ?? [],
            difficulty: q.difficulty ?? 'medium',
            grade: q.grade ?? '',
            source: q.source ?? '',
            year: q.year ?? '', examType: q.examType ?? '', region: q.region ?? '',
            conceptIds: q.conceptIds ?? [],
            chapterPath: q.chapterPath ?? '',
            tags: (q.tags ?? []).join(','), visibility: q.visibility ?? 'private',
          };
          paintEditor();
        },
      });
    }));

    el.querySelectorAll('[data-add-cart]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.addCart;
      const inCart = (await bank.cart()).includes(id);
      if (inCart) {
        await bank.cartRemove(id);
        await refresh();
        toast('已移出试题篮', 2600);
      } else {
        const r = await bank.cartAdd(id);
        await refresh();
        if (r.count === bank.CART_SOFT_LIMIT) {
          toast(`试题篮已攒到 ${r.count} 题，差不多可以组卷了`, 4000);
        } else {
          toast('已加入试题篮：这道题从题库隐藏，点右上角「试题篮」可移出', 3600);
        }
      }
    }));
    wireFavButtons({ el, refresh, toast });

    el.querySelectorAll('[data-boardq]').forEach((b) => b.addEventListener('click', async () => {
      try {
        const q = await bank.get(b.dataset.boardq);
        await launchQuestionToBoard(q);
      } catch (err) { toastError(err, 5000); }
    }));


    function openEdit(q) {
      state.editing = { id: q.id, subject: displaySubject(q.subject), type: q.type, stem: q.stem, answer: q.parts?.[0]?.answer ?? '', score: q.parts?.[0]?.score ?? 5, solution: q.parts?.[0]?.solution ?? '', optionsText: (q.options ?? []).join('\n'), images: q.images ?? [], difficulty: q.difficulty ?? 'medium', grade: q.grade ?? '', source: q.source ?? '', year: q.year ?? '', examType: q.examType ?? '', region: q.region ?? '', conceptIds: q.conceptIds ?? [], chapterPath: q.chapterPath ?? '', tags: (q.tags ?? []).join(','), visibility: q.visibility ?? 'private' };
      paintEditor();
      el.querySelector('[data-editor]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', async () => openEdit(await bank.get(b.dataset.edit))));
    el.querySelectorAll('[data-feedback]').forEach((b) => b.addEventListener('click', async () => {
      const note = await askPrompt('反馈这道题（问题/更好版本题号）', '');
      if (note === null) return;
      try { await bank.submitFeedback(b.dataset.feedback, { note }); toast('已反馈，管理员能看到'); }
      catch (err) { toastError(err); }
    }));
    el.querySelectorAll('[data-supersede]').forEach((b) => b.addEventListener('click', async () => {
      const nid = await askPrompt('输入替代它的新题号（旧题会从题库列表隐藏，旧卷子仍能打开）', '');
      if (!nid) return;
      try { await bank.markSuperseded(b.dataset.supersede, String(nid).trim()); toast('已标记，旧题已隐藏'); await refresh(); }
      catch (err) { toastError(err); }
    }));
    el.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
      try { openEdit(await bank.copyQuestion(b.dataset.copy)); toast('已复制到我的题库，原题不变'); }
      catch (err) { toastError(err); }
    }));

    el.querySelectorAll('[data-retire]').forEach((b) => b.addEventListener('click', async () => {
      const retired = b.dataset.stage === 'retired';
      if (retired) { await bank.unretire(b.dataset.retire); toast('已恢复：又能组卷用了'); }
      else { await bank.retire(b.dataset.retire); toast('已停用：旧卷子还能用，组卷不再推荐', 4000); }
      await refresh();
    }));

    el.querySelectorAll('[data-share]').forEach((b) => b.addEventListener('click', async () => {
      try {
        const id = b.dataset.share;
        if (b.dataset.vis === 'school') { await bank.unshare(id); toast('已取消共享'); await refresh(); return; }
        const check = await bank.checkBeforeShare(id);
        if (check.level !== 'none') {
          const q = await bank.get(id);
          openShareCheck({ items: [{ q, check }], modal, onShare: async () => { await bank.shareToSchool(id, { force: true }); toast('已共享'); await refresh(); }, onEdit: (qq) => openEdit(qq) });
          return;
        }
        await bank.shareToSchool(id); toast('已提交到公共题库'); await refresh();
      } catch (err) { toastError(err); }
    }));

    el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.del;
      const res = await bank.remove(id);
      await refresh();
      toastAction(
        res.references.length
          ? `已移到回收站（仍被 ${res.references.length} 处引用）`
          : '已移到回收站',
        [{
          label: '撤销',
          primary: true,
          onClick: async () => {
            try {
              const restored = await bank.restore(id);
              await refresh();
              toast(restored.indexPending ? '已恢复，但搜索索引暂未更新（已记为待补）' : '已恢复', restored.indexPending ? 6000 : 3000);
            } catch (err) { toastError(err); }
          },
        }],
        8000,
      );
    }));

    await paintBatches({ el, onRefresh: refresh });
    await paintConcepts({ sel: el.querySelector('[data-concept-select]') });


  }

  // 从试题篮拖回的题按当前排序可能落在别的页：先算它在第几页，再滚动高亮。
  async function locateQuestion(qid) {
    try {
      const ex = finder?.extras?.() ?? {};
      const q = {
        ...state.q, ...ex, scope: state.scope ?? 'all',
        includeRetired: Boolean(el.includeRetired), subject: state.subject, excludeCart: true,
      };
      const { rows } = await bank.list({ ...q, limit: 100000, offset: 0 });
      const idx = rows.findIndex((r) => r.id === qid);
      if (idx < 0) return;
      const want = Math.floor(idx / state.pageSize);
      if (want !== state.page) {
        state.page = want;
        await refresh();
      }
      const node = el.querySelector('[data-qid="' + String(qid).replace(/"/g, '') + '"]');
      if (node) {
        node.classList.add('located');
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch { /* 定位失败不影响已经完成的移出 */ }
  }

  el.insertAdjacentHTML('afterbegin', `<style>${BANK_CART_DRAG_CSS}</style>`);
  wireBankCartDrag({
    el,
    refresh: () => refresh(),
    locate: locateQuestion,
    signal: dragAbort.signal,
  });

  await refresh();
  // 右下角常驻试题篮卡片已移除（2026-11-19）：试题篮统一由顶栏全局面板 + 列表头「查看选题篮」承接，
  // 顶栏角标与列表头计数由 question-cart.js 的 refresh() 统一刷新，本页无需再监听 tiku:cart-change。
  // 选题篮已由 main.js 全局挂在顶栏，这里不再重复创建实例。
  if (localStorage.getItem('tiku.bank.new') === '1') {
    localStorage.removeItem('tiku.bank.new');
    try { sessionStorage.setItem('tiku.import.openEditor', '1'); } catch { /* 无痕模式也能跳 */ }
    await goScreen('import');
  }
  await mountOnboarding(el.querySelector('[data-onboarding]')).catch(() => {});
}
