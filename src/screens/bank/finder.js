// 题库找题区（2026-11-15 改版）
// ---------------------------------------------------------------------------
// 骨架（对照 docs/题库检索分类-改版方案-2026-11-15.md）：
//   ① 顶部一条窄找题条：四个入口 + 结果数，默认收起 → 首屏仍是题目
//     （2026-11-15 晚再改：顶部常驻搜索框删掉，搜索框收进「直接搜」入口面板里 ——
//      之前顶部一个搜索框 + 「直接搜」一个入口，两处名义重复，用户看着困惑）
//   ② 点「展开找题」/ 点任一入口 → 就地展开，左目录 + 右侧结果同屏，改条件不用滚
//   ③ 四个入口都是真数据：按考点（知识树）/ 按进度（教材章节）/ 按卷子（导入批次）/ 直接搜（搜索 + 我常找的）
//   ④ 只留题型、难度常驻；盘库字段收进「更多筛选」；状态条与可删除 chips 贴着题目列表
//   ⑤ 术语换人话：并集/交集 → 任一个/同时考这几个；常用筛选 → 我常找的
//   ⑥ 2026-11-15 晚：展开态升级成「组卷网式」两栏（方案一，全网对标后用户拍板）——
//      左目录通天，空白从结构上消失；窄屏退回单栏。
//      用户反馈全屏 fixed 盖住了最左边的导航按钮、进出全屏太麻烦 → 改为就地展开：
//      左树 sticky 撑满一屏并内部滚动，题目顺着页面正常滚，无遮罩、无 ESC、无提示条。
//      2026-11-18：左栏底部选题篮小卡删掉（与顶栏全局入口重复、占地方）；
//      选题篮只保留顶栏一个入口，组卷仍从那里走，功能没丢。
//
// 关键约束（别踩）：
//   · 全局只有一个 keyword 搜索框，在本模块内（toolbar.js 不能有）
//   · data-advanced / data-clear-filters / data-filter-chips-bar 等旧钩子保留，filters.js 还要用
//   · 旧字段 state.q 与 extras() 合并逻辑不变；bank.list() 只在题库页开 excludeCart，默认口径零回归
// ---------------------------------------------------------------------------
import { esc } from '../../ui/util.js';
import { askPrompt } from '../../ui/ask.js';
import { toast, goScreen } from '../../modules/shell/index.js';
import * as concept from '../../modules/concept/index.js';
import * as chapter from '../../modules/bank/chapter.js';
import * as bank from '../../modules/bank/index.js';
import { parsePlan } from '../../modules/assistant/studio/intent.js';
import {
  parseSmartQuery, planToFilters, describeFilters, filterCount,
  parseSaved, addSaved,
} from '../../modules/bank/query.js';
import {
  buildConceptTree, buildChapterTree, searchTree, togglePick, MAX_CONCEPT_PICKS,
} from '../../modules/bank/tree.js';
import { TYPES, DIFF } from './views.js';
import { ALL_SUBJECTS, normalizeSubject } from '../../modules/subject/index.js';

const SAVED_KEY = 'tiku.bank.savedFilters';
const PENDING_KEY = 'tiku.compose.pending';
const EXPANDED_KEY = 'tiku.bank.finderExpanded';
const SOURCE_LIST = ['真题', '模拟', '自编', '改编', '教材'];
const MULTI = [
  { key: 'types', label: '题型', values: Object.entries(TYPES) },
  { key: 'difficulties', label: '难度', values: Object.entries(DIFF) },
];

/** 四个入口：文案说人话，点一下自动展开对应目录 */
const WAYS = [
  { id: 'concept', icon: '◆', title: '按考点找', desc: '「我今天讲导数」' },
  { id: 'chapter', icon: '▤', title: '按进度找', desc: '「讲到必修二第 3 章」' },
  { id: 'batch', icon: '▣', title: '按卷子找', desc: '「上次月考那套卷」' },
  { id: 'search', icon: '⌕', title: '直接搜', desc: '记得几个字或题号' },
];

/**
 * 知识点树的「篮中题数」：树按全库算不扣篮里的，但要标出其中几题在篮里，
 * 否则老师看到「树说 5 题、题库只剩 3 题」会以为题丢了。
 * 父节点累加子孙，口径与 buildConceptTree 的 count 一致。
 */
function conceptCartUsage(roots = [], cartRows = []) {
  const out = new Map();
  const walk = (n) => {
    let own = 0;
    for (const q of cartRows) {
      if ((q.conceptIds ?? []).some((c) => String(c) === n.id)) own++;
    }
    let total = own;
    for (const c of n.children ?? []) total += walk(c);
    out.set(n.id, total);
    return total;
  };
  (Array.isArray(roots) ? roots : []).forEach(walk);
  return out;
}

/** 内容树节点 HTML；label 带题量，只有末级能勾 */
function treeHtml(roots, { picked, chapter: curChapter, mode, cartUsage = null }) {
  const walk = (n) => {
    const on = picked.includes(n.id) || (curChapter && curChapter === n.id);
    const leaf = n.leaf;
    const inCart = cartUsage ? (cartUsage.get(n.id) || 0) : 0;
    const count = n.count
      ? `<span class="badge" title="这个节点下的题量（按全库算）">${n.count} 题</span>${inCart ? `<span class="badge bank-tree-cart" title="其中 ${inCart} 题在试题篮里">篮 ${inCart}</span>` : ''}`
      : '';
    const mark = on ? '✓ ' : '';
    return `<li class="bank-tree-node">
      <button class="btn btn-xs bank-tree-btn ${on ? 'btn-primary' : ''}" data-finder-pick="${esc(n.id)}" data-leaf="${leaf ? '1' : '0'}" title="${leaf ? '点一下加入筛选' : '展开后选末级'}">
        ${mark}${esc(n.name)} ${count}
      </button>
      ${n.children?.length ? `<ul>${n.children.map(walk).join('')}</ul>` : ''}
    </li>`;
  };
  const tip = mode === 'all'
    ? '同时考这几个：只留同时命中所有考点的综合题'
    : '任一个：命中其中任一个考点就显示';
  return `<div class="bank-tree-hint">${esc(tip)} · 最多 ${MAX_CONCEPT_PICKS} 个末级</div><ul class="bank-tree">${roots.map(walk).join('') || '<li class="hint">没有匹配的节点</li>'}</ul>`;
}

function readSaved() {
  try { return parseSaved(localStorage.getItem(SAVED_KEY)); } catch { return []; }
}
function writeSaved(list) {
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(list)); } catch { /* 隐私模式下不记也能用 */ }
}
function readExpanded() {
  // 默认收起：首屏先看题目（这是用户当初明确要求过的，别推翻）
  try {
    const saved = localStorage.getItem(EXPANDED_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
    return typeof window !== 'undefined' && window.matchMedia?.('(min-width: 1100px)').matches;
  } catch { return false; }
}
function writeExpanded(v) {
  try { localStorage.setItem(EXPANDED_KEY, v ? '1' : '0'); } catch { /* 忽略 */ }
}

/**
 * @param {{el:HTMLElement,state:object,refresh:Function}} ctx
 * @returns {{extras:Function,names:Function,sync:Function,repaintTree:Function}}
 */
export function mountFinder({ el, state, refresh }) {
  const host = el.querySelector('[data-bank-finder]');
  if (!host) return { extras: () => ({}), sync: () => {}, repaintTree: () => {} };

  const store = {
    // 带着关键词回来（切屏再进）时，自动落到「直接搜」，别让人找搜索框
    way: state.q.keyword ? 'search' : 'concept', kind: 'concept', kw: '', mode: 'any', picked: [], chapter: '',
    types: [], difficulties: [], sources: [],
    saved: readSaved(), planText: '', plan: null, smart: null,
    expanded: readExpanded(), batches: [],
    tree: { roots: [], byId: new Map() },
    names: { concepts: {}, types: Object.fromEntries(Object.entries(TYPES)), diffs: Object.fromEntries(Object.entries(DIFF)) },
  };

  // 窄找题条 + 展开目录。display:contents 让子元素参与外层 .bank-work 的两栏网格。
  // 搜索框（keyword 字段，全页唯一）收在「直接搜」面板顶部，way==='search' 才显示。
  host.innerHTML = `
    <div class="bank-finder">
      <!-- 2026-11-16：「展开找题 / 清空」挪进状态条「更多筛选」前（见 paintStatus），
           这里不再单独占一条，四个入口与下方内容整体上移。 -->
      <div class="tabs4" data-finder-ways>
        ${WAYS.map((w) => `<button class="tab4" data-finder-way="${w.id}">
          <span class="ic">${w.icon}</span><span class="t">${w.title}</span><span class="d">${w.desc}</span>
        </button>`).join('')}
      </div>
      <aside class="bank-finder-tree" data-finder-tree-box>
        <div class="bank-finder-searchbox" data-finder-searchbox hidden>
          <input data-f="keyword" data-finder-search placeholder="搜题干里的几个字、题号，或直接说「高二导数 中等难度 10 题」" autocomplete="off">
          <span class="bank-finder-hint" data-finder-hint hidden></span>
        </div>
        <div class="bank-finder-plan" data-finder-plan hidden></div>
        <div class="row" style="gap:6px;align-items:center">
          <b data-finder-tree-title style="font-size:var(--f-sm)">知识点</b>
          <span class="spacer"></span>
          <select data-finder-saved hidden title="我常找的：存好的条件，一键套用"></select>
        </div>
        <div class="row" data-finder-mode-row style="gap:4px;margin-bottom:6px">
          <button class="btn btn-xs" data-finder-mode="any">任一个</button>
          <button class="btn btn-xs" data-finder-mode="all">同时考这几个</button>
          <span class="hint" style="margin:0">多个考点怎么算</span>
        </div>
        <input data-finder-tree-kw placeholder="搜节点名…" style="width:100%;margin:6px 0">
        <div class="row" style="gap:4px;margin-bottom:6px">
          <button class="btn btn-xs" data-finder-tree-clear>清空这一栏</button>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-finder-save title="把当前条件存起来，下次一键套用">存为「我常找的」</button>
        </div>
        <div class="bank-tree-scroll" data-finder-tree></div>
      </aside>
    </div>`;

  const $ = (sel) => host.querySelector(sel);
  const $$ = (sel) => [...host.querySelectorAll(sel)];
  const searchInput = $('[data-finder-search]');
  const treeHost = $('[data-finder-tree]');
  const advanced = el.querySelector('[data-advanced]');
  const work = el.querySelector('[data-bank-work]');
  const statusHost = el.querySelector('[data-bank-status]');

  /** 状态条：共 N 题 + 可删除 chips + 常驻题型难度 + 更多筛选 */
  function paintStatus() {
    if (!statusHost) return;
    const chips = describeFilters(state.q, extras(), names());
    const n = filterCount(state.q, extras());
    statusHost.innerHTML = `
      <div class="bank-status-row">
        <span class="bank-status-count">共 ${state.lastTotal ?? 0} 题<span class="bank-cart-split" data-bank-split> ＝ 题库 ${state.lastVisible ?? state.lastTotal ?? 0} ＋ 试题篮 ${state.lastCartTotal ?? 0}</span></span>
        <span class="hint">符合条件</span>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-finder-toggle title="展开/收起目录，和题目在同一屏">▤ ${store.expanded ? '收起找题' : '展开找题'}</button>
        <button class="btn btn-xs" data-finder-clear-all title="把条件全部清掉">清空</button>
        <button class="btn btn-xs" data-finder-more>更多筛选${n ? `（已设 ${n} 个条件）` : ''} ▾</button>
        <button class="btn btn-xs" data-finder-saved-toggle>我常找的 ▾</button>
      </div>
      ${chips.length ? `<div class="bank-status-chips" data-finder-chips>
        <span class="hint">现在看的是：</span>${chips.map((c) => `<button class="btn btn-xs chip-sel" data-finder-chip="${esc(c.key)}" title="点一下去掉">${esc(c.text)} ×</button>`).join('')}
      </div>` : ''}
      <div class="bank-saved-panel" data-finder-saved-panel hidden></div>
      <div class="bank-status-quick">
        ${MULTI.map((g) => `<div class="bank-multi-group"><b>${esc(g.label)}</b>${g.values.map(([v, label]) => `<button class="btn btn-xs bank-multi-chip" data-finder-multi="${g.key}" data-v="${esc(v)}">${esc(label)}</button>`).join('')}</div>`).join('')}
        <div class="bank-multi-group"><b>排序</b>
          <button class="btn btn-xs bank-multi-chip" data-finder-sort="relevance">相关度</button>
          <button class="btn btn-xs bank-multi-chip" data-finder-sort="latest">最新</button>
          <button class="btn btn-xs bank-multi-chip" data-finder-sort="no">题号</button>
        </div>
      </div>`;
    statusHost.querySelectorAll('[data-finder-chip]').forEach((b) => b.addEventListener('click', () => onChip(b.dataset.finderChip)));
    statusHost.querySelectorAll('[data-finder-multi]').forEach((b) => b.addEventListener('click', () => onMulti(b.dataset.finderMulti, b.dataset.v)));
    statusHost.querySelectorAll('[data-finder-sort]').forEach((b) => b.addEventListener('click', () => onSort(b.dataset.finderSort)));
    const more = statusHost.querySelector('[data-finder-more]');
    if (more) more.addEventListener('click', () => {
      if (advanced) advanced.hidden = !advanced.hidden;
      more.setAttribute('aria-pressed', String(!advanced?.hidden));
    });
    const savedToggle = statusHost.querySelector('[data-finder-saved-toggle]');
    if (savedToggle) savedToggle.addEventListener('click', () => {
      const panel = statusHost.querySelector('[data-finder-saved-panel]');
      if (panel) panel.hidden = !panel.hidden;
    });
    paintQuick();
    paintSavedPanel();
  }

  function extras() {
    const out = { conceptMode: store.mode, sort: state.sort ?? 'relevance', subject: state.subject };
    const smart = store.smart ?? { intent: 'plain' };
    // 关键词被翻译成更精确的条件时，别再拿整句话去匹配题干（否则永远 0 题）
    if (smart.intent === 'plan' || smart.intent === 'concept' || smart.intent === 'number' || smart.intent === 'tag') out.keyword = '';
    if (smart.intent === 'tag' && smart.tag) out.tag = smart.tag;
    if (smart.intent === 'number' && smart.questionNo) out.questionNo = smart.questionNo;
    if (smart.intent === 'concept' && smart.conceptIds?.length) {
      out.conceptIds = smart.conceptIds;
      out.conceptMode = 'any';
    }
    if (store.picked.length) { out.conceptIds = store.picked.slice(); out.conceptMode = store.mode; }
    if (store.chapter) out.chapterPath = store.chapter;
    if (store.types.length) out.types = store.types.slice();
    if (store.difficulties.length) out.difficulties = store.difficulties.slice();
    if (store.sources.length) out.sources = store.sources.slice();
    return out;
  }

  function names() { return store.names; }

  function paintPlan() {
    const box = $('[data-finder-plan]');
    const hint = $('[data-finder-hint]');
    if (!box) return;
    const smart = store.smart;
    if (!smart || smart.intent === 'plain' || store.way !== 'search') { box.hidden = true; if (hint) hint.hidden = true; return; }
    if (hint) { hint.hidden = !smart.hint; hint.textContent = smart.hint ?? ''; }
    if (smart.intent !== 'plan') { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<span>这句话像一份卷子需求。已经先按关键词搜了，还可以：</span>
      <button class="btn btn-xs" data-finder-plan-filter>按条件筛选</button>
      <button class="btn btn-xs btn-primary" data-finder-plan-ai>去组卷页就地出卷</button>
      <span class="spacer"></span>
      <button class="btn btn-xs" data-finder-plan-x>×</button>`;
  }

  function paintQuick() {
    if (!statusHost) return;
    for (const btn of statusHost.querySelectorAll('[data-finder-multi]')) {
      const key = btn.dataset.finderMulti;
      btn.classList.toggle('btn-primary', (store[key] ?? []).includes(btn.dataset.v));
    }
    for (const btn of statusHost.querySelectorAll('[data-finder-sort]')) {
      btn.classList.toggle('btn-primary', btn.dataset.finderSort === (state.sort ?? 'relevance'));
    }
  }

  function paintWays() {
    for (const btn of $$('[data-finder-way]')) {
      btn.classList.toggle('on', btn.dataset.finderWay === store.way);
    }
    const title = $('[data-finder-tree-title]');
    if (title) {
      title.textContent = {
        concept: '知识点（按考点找）', chapter: '教材目录（按进度找）',
        batch: '卷子 / 导入批次', search: '我常找的 / 最近',
      }[store.way] ?? '知识点';
    }
    const modeRow = $('[data-finder-mode-row]');
    if (modeRow) modeRow.style.display = store.way === 'concept' ? '' : 'none';
    const kwBox = $('[data-finder-tree-kw]');
    if (kwBox) kwBox.style.display = ['concept', 'chapter'].includes(store.way) ? '' : 'none';
    // 搜索框只在「直接搜」里出现；顶部窄条不放常驻搜索框（用户 2026-11-15 要求去重）
    const searchBox = $('[data-finder-searchbox]');
    if (searchBox) searchBox.hidden = store.way !== 'search';
  }

  function paintSaved() {
    const sel = $('[data-finder-saved]');
    if (!sel) return;
    sel.innerHTML = '<option value="">我常找的…</option>' + store.saved.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join('');
  }

  function paintSavedPanel() {
    const box = statusHost?.querySelector('[data-finder-saved-panel]');
    if (!box) return;
    box.innerHTML = store.saved.length
      ? `<div class="hint" style="margin:6px 0 4px">我常找的（📌 置顶，点名字套用）</div>${store.saved.map((x, i) => `<div class="bank-saved-row"><button class="btn btn-xs bank-tree-btn" data-saved-pick="${i}">${x.pinned ? '📌' : '⭐'} ${esc(x.name)}</button><button class="btn btn-xs" data-saved-pin="${i}">${x.pinned ? '取消置顶' : '置顶'}</button><button class="btn btn-xs danger" data-saved-del="${i}">×</button></div>`).join('')}`
      : '<div class="hint" style="margin:6px 0">还没有保存过条件。设好筛选后点「存为我常找的」。</div>';
    box.querySelectorAll('[data-saved-pick]').forEach((b) => b.addEventListener('click', () => {
      const item = store.saved[Number(b.dataset.savedPick)]; if (item) applySaved(item);
    }));
    box.querySelectorAll('[data-saved-pin]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.savedPin); const item = store.saved[i]; if (!item) return;
      item.pinned = !item.pinned;
      store.saved.sort((a, b2) => Number(Boolean(b2.pinned)) - Number(Boolean(a.pinned)));
      writeSaved(store.saved); paintSaved(); paintSavedPanel(); repaintTree().catch(() => {});
      toast(item.pinned ? `已置顶「${item.name}」` : `已取消置顶「${item.name}」`, 3000);
    }));
    box.querySelectorAll('[data-saved-del]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.savedDel); const item = store.saved[i]; if (!item) return;
      store.saved.splice(i, 1); writeSaved(store.saved); paintSaved(); paintSavedPanel(); repaintTree().catch(() => {});
      toast(`已删除「${item.name}」`, 3000);
    }));
  }

  function setExpanded(on, { persist = true } = {}) {
    store.expanded = on;
    if (work) work.classList.toggle('expanded', on);
    if (advanced) advanced.hidden = true;
    const btn = el.querySelector('[data-finder-toggle]'); // 按钮已挪到状态条，不在 host 里
    if (btn) btn.textContent = on ? '▤ 收起找题' : '▤ 展开找题';
    if (persist) writeExpanded(on);
  }

  async function repaintTree() {
    // 左目录跟随顶部科目：只拉当前科目的知识点 / 教材，避免语文、英语铺好了却只看到数学。
    // 「全部科目」才不过滤（与 bank.list 的 subject 口径一致）。
    const subject = state.subject === ALL_SUBJECTS ? null : state.subject;
    if (store.way === 'concept') {
      const [nodes, usage, cartRows] = await Promise.all([
        concept.list(subject ? { subject } : {}).catch(() => []),
        concept.usage().catch(() => new Map()),
        bank.cartQuestions().catch(() => []),
      ]);
      store.tree = buildConceptTree(nodes, usage);
      store.names.concepts = Object.fromEntries((nodes ?? []).map((n) => [String(n.id), n.name]));
      const roots = searchTree(store.tree.roots, store.kw);
      treeHost.innerHTML = treeHtml(roots, {
        picked: store.picked, chapter: store.chapter, mode: store.mode,
        cartUsage: conceptCartUsage(store.tree.roots, cartRows),
      });
      return;
    }
    if (store.way === 'chapter') {
      const rows = await chapter.list(subject ? { subject } : {}).catch(() => []);
      store.tree = buildChapterTree(rows);
      const roots = searchTree(store.tree.roots, store.kw);
      treeHost.innerHTML = treeHtml(roots, { picked: store.picked, chapter: store.chapter, mode: store.mode });
      return;
    }
    if (store.way === 'batch') {
      const rows = await bank.recentBatches().catch(() => []);
      store.batches = rows;
      const cur = String(state.q.batchId ?? '');
      treeHost.innerHTML = rows.length
        ? `<div class="bank-tree-hint">点一套卷子，只看这一批导入的题</div><ul class="bank-tree">${rows.map((b) =>
            `<li class="bank-tree-node"><button class="btn btn-xs bank-tree-btn ${cur === b.batchId ? 'btn-primary' : ''}" data-finder-batch="${esc(b.batchId)}">
              ${cur === b.batchId ? '✓ ' : ''}${esc(b.batchId.slice(-8))} <span class="badge">${b.count} 题</span>
            </button><div class="hint" style="padding-left:10px">${new Date(b.at).toLocaleDateString('zh-CN')}</div></li>`
          ).join('')}</ul>`
        : '<li class="hint">还没有导入批次。先去「导入」录一份卷子。</li>';
      return;
    }
    // 直接搜：我常找的 + 快捷入口
    const saved = store.saved.length
      ? store.saved.map((x, i) => `<li class="bank-tree-node" style="display:flex;gap:4px;align-items:center"><button class="btn btn-xs bank-tree-btn" data-finder-saved-pick="${i}" style="flex:1">${x.pinned ? '📌' : '⭐'} ${esc(x.name)}</button><button class="btn btn-xs" data-finder-saved-pin="${i}" title="${x.pinned ? '取消置顶' : '置顶这组筛选'}" aria-label="${x.pinned ? '取消置顶' : '置顶'} ${esc(x.name)}">${x.pinned ? '取消置顶' : '置顶'}</button><button class="btn btn-xs" data-finder-saved-del="${i}" title="删除这组筛选" aria-label="删除 ${esc(x.name)}">×</button></li>`).join('')
      : '<li class="hint">还没存过条件。设好条件后点「存为我常找的」。</li>';
    treeHost.innerHTML = `<div class="bank-tree-hint">常找的组合，点一下套用</div><ul class="bank-tree">${saved}
      <li class="bank-tree-node"><button class="btn btn-xs bank-tree-btn" data-finder-only="fav">收藏的题</button></li>
      <li class="bank-tree-node"><button class="btn btn-xs bank-tree-btn" data-finder-only="recent">最近看过的题</button></li>
      <li class="bank-tree-node"><button class="btn btn-xs bank-tree-btn" data-finder-nosource="1">还没标知识点的题</button></li>
    </ul>`;
  }

  function reset() {
    store.picked = [];
    store.chapter = '';
    store.types = [];
    store.difficulties = [];
    store.sources = [];
    store.smart = null;
    store.planText = '';
    store.plan = null;
    if (searchInput) searchInput.value = '';
    for (const k of Object.keys(state.q)) state.q[k] = '';
    paintPlan(); paintQuick(); paintStatus();
    repaintTree().catch(() => {});
  }

  function applySaved(item) {
    if (!item) return;
    reset();
    for (const [k, v] of Object.entries(item.q ?? {})) state.q[k] = v;
    const ex = item.extras ?? {};
    store.picked = Array.isArray(ex.conceptIds) ? ex.conceptIds.slice(0, MAX_CONCEPT_PICKS) : [];
    store.chapter = String(ex.chapterPath ?? '');
    store.mode = ex.conceptMode === 'all' ? 'all' : 'any';
    state.subject = ex.subject && ex.subject !== ALL_SUBJECTS ? normalizeSubject(ex.subject) : ALL_SUBJECTS;
    el.querySelectorAll('[data-subject]').forEach((x) => x.classList.toggle('btn-primary', x.dataset.subject === state.subject));
    for (const k of ['types', 'difficulties', 'sources']) store[k] = Array.isArray(ex[k]) ? ex[k].slice() : [];
    el.querySelectorAll('[data-f]').forEach((inp) => {
      const v = state.q[inp.dataset.f];
      if (v !== undefined && v !== null && v !== '') inp.value = v;
    });
    paintQuick(); paintStatus();
    repaintTree().catch(() => {});
    refresh();
  }

  function onChip(key) {
    if (['types', 'difficulties', 'sources', 'conceptIds'].includes(key)) {
      store[key === 'conceptIds' ? 'picked' : key] = [];
      if (key === 'conceptIds') { store.chapter = ''; state.q.chapterPath = ''; }
    } else if (state.q[key] !== undefined) state.q[key] = '';
    const inp = el.querySelector(`[data-f="${key}"]`);
    if (inp) inp.value = '';
    paintQuick(); paintStatus(); repaintTree().catch(() => {}); refresh();
  }
  function onMulti(key, v) {
    const arr = store[key] ?? [];
    store[key] = arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
    paintQuick(); paintStatus(); refresh();
  }
  function onSort(v) {
    state.sort = v;
    state.page = 0;
    paintQuick();
    refresh();
  }

  // 事件集中在 host 上，切屏重建不会留野监听
  host.addEventListener('input', (e) => {
    if (e.target.matches('[data-finder-search]')) {
      const raw = e.target.value;
      const concepts = Object.entries(store.names.concepts).map(([id, name]) => ({ id, name }));
      store.smart = parseSmartQuery(raw, concepts);
      store.planText = raw;
      store.plan = store.smart.intent === 'plan' ? parsePlan(raw, {}) : null;
      paintPlan(); paintStatus();
    }
    if (e.target.matches('[data-finder-tree-kw]')) {
      store.kw = e.target.value;
      repaintTree().catch(() => {});
    }
  });
  host.addEventListener('change', (e) => {
    if (e.target.matches('[data-finder-saved]')) {
      const i = Number(e.target.value);
      if (Number.isFinite(i) && store.saved[i]) applySaved(store.saved[i]);
      e.target.value = '';
    }
  });
  // 「展开找题 / 清空」挪进状态条后由 paintStatus() 重绘，事件委托挂在常驻的 el 上只绑一次。
  el.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-finder-toggle')) {
      setExpanded(!store.expanded);
      return;
    }
    if (btn.hasAttribute('data-finder-clear-all')) {
      reset();
      el.querySelector('[data-clear-filters]')?.click();   // 让老筛选条同步清干净
      refresh();
    }
  });

  host.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn || !host.contains(btn)) return;

    if (btn.hasAttribute('data-finder-way')) {
      store.way = btn.dataset.finderWay;
      store.kind = store.way === 'chapter' ? 'chapter' : 'concept';
      // 切入口只换左目录，不清已选条件：关键词 + 考点可以叠加，chips 上单独去掉
      setExpanded(true);
      paintWays(); paintQuick(); paintStatus(); repaintTree().catch(() => {});
      if (store.way === 'search') searchInput?.focus({ preventScroll: true });
      refresh();
      return;
    }
    if (btn.hasAttribute('data-finder-mode')) {
      store.mode = btn.dataset.finderMode === 'all' ? 'all' : 'any';
      paintWays(); repaintTree().catch(() => {}); refresh();
      return;
    }
    if (btn.hasAttribute('data-finder-batch')) {
      const id = btn.dataset.finderBatch;
      state.q.batchId = state.q.batchId === id ? '' : id;
      state.page = 0;
      const sel = el.querySelector('[data-batch-select]');
      if (sel) sel.value = state.q.batchId ?? '';
      repaintTree().catch(() => {}); paintStatus(); refresh();
      return;
    }
    if (btn.hasAttribute('data-finder-saved-pin')) {
      const i = Number(btn.dataset.finderSavedPin);
      const item = store.saved[i];
      if (!item) return;
      item.pinned = !item.pinned;
      store.saved.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
      writeSaved(store.saved);
      paintSaved();
      paintSavedPanel();
      repaintTree().catch(() => {});
      toast(item.pinned ? `已置顶「${item.name}」` : `已取消置顶「${item.name}」`, 3000);
      return;
    }
    if (btn.hasAttribute('data-finder-saved-del')) {
      const i = Number(btn.dataset.finderSavedDel);
      const removed = store.saved[i];
      if (!removed) return;
      store.saved.splice(i, 1);
      writeSaved(store.saved);
      paintSaved();
      paintSavedPanel();
      repaintTree().catch(() => {});
      toast(`已删除「${removed.name}」`, 3000);
      return;
    }
    if (btn.hasAttribute('data-finder-saved-pick')) {
      const i = Number(btn.dataset.finderSavedPick);
      if (store.saved[i]) applySaved(store.saved[i]);
      return;
    }
    if (btn.hasAttribute('data-finder-only')) {
      state.only = state.only === btn.dataset.finderOnly ? '' : btn.dataset.finderOnly;
      state.page = 0;
      el.querySelectorAll('[data-only]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.only === state.only)));
      refresh();
      return;
    }
    if (btn.hasAttribute('data-finder-nosource')) {
      state.q.conceptSource = state.q.conceptSource === 'none' ? '' : 'none';
      state.page = 0;
      paintStatus(); refresh();
      return;
    }
    if (btn.hasAttribute('data-finder-pick')) {
      const id = btn.dataset.finderPick;
      if (store.way === 'chapter') {
        store.chapter = store.chapter === id ? '' : id;
        const sel = el.querySelector('[data-chapter-select]');
        if (sel) sel.value = store.chapter;
        state.q.chapterPath = store.chapter;
      } else {
        const r = togglePick(store.picked, id, { leaf: btn.dataset.leaf === '1' });
        if (r.rejected) { toast(r.rejected); return; }
        store.picked = r.ids;
      }
      paintStatus(); repaintTree().catch(() => {}); refresh();
      return;
    }
    if (btn.hasAttribute('data-finder-multi')) { onMulti(btn.dataset.finderMulti, btn.dataset.v); return; }
    if (btn.hasAttribute('data-finder-chip')) { onChip(btn.dataset.finderChip); return; }
    if (btn.hasAttribute('data-finder-tree-clear')) {
      store.picked = []; store.chapter = ''; state.q.chapterPath = ''; state.q.batchId = '';
      paintStatus(); repaintTree().catch(() => {}); refresh();
      return;
    }
    if (btn.hasAttribute('data-finder-save')) {
      const suggested = describeFilters(state.q, extras(), names()).map((x) => x.text).join(' · ').slice(0, 24)
        || `我常找的 ${store.saved.length + 1}`;
      const name = await askPrompt('给这组筛选条件起个名字（下次一键套用）', suggested);
      if (!name || !String(name).trim()) return;
      store.saved = addSaved(store.saved, String(name).trim(), state.q, extras());
      store.saved.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
      writeSaved(store.saved);
      paintSaved();
      paintSavedPanel();
      repaintTree().catch(() => {});
      toast(`已保存筛选「${String(name).trim()}」`, 3000);
      return;
    }
    if (btn.hasAttribute('data-finder-plan-filter')) {
      const f = planToFilters(store.plan ?? {});
      if (f.subject) state.subject = f.subject;
      if (f.grade) state.q.grade = f.grade;
      if (f.difficulty) state.q.difficulty = f.difficulty;
      if (f.types?.length) store.types = f.types.slice();
      if (f.conceptIds?.length) store.picked = f.conceptIds.slice();
      if (searchInput) searchInput.value = '';
      state.q.keyword = '';
      store.smart = null;
      paintPlan(); paintQuick(); paintStatus(); refresh();
      return;
    }
    if (btn.hasAttribute('data-finder-plan-ai')) {
      // 就地化：把这句卷子需求带到组卷页的就地出卷台，不再绕去 AI 助理。
      try { sessionStorage.setItem(PENDING_KEY, store.planText); } catch { /* 无痕模式也能跳过去 */ }
      goScreen('compose');
      return;
    }
    if (btn.hasAttribute('data-finder-plan-x')) {
      store.planText = '';
      if (searchInput) searchInput.value = '';
      state.q.keyword = '';
      store.smart = null;
      paintPlan(); paintStatus(); refresh();
    }
  });

  // 老「清空筛选」按钮在 filters.js 里绑；这里顺手把新条件一起清掉
  el.querySelector('[data-clear-filters]')?.addEventListener('click', () => { reset(); });

  paintSaved(); paintWays(); paintPlan(); paintStatus();
  setExpanded(store.expanded, { persist: false });
  repaintTree().catch(() => {});

  return {
    extras,
    names,
    // 题目进出试题篮只改分布，总数恒定：total 已是「题库可见 + 篮中命中」。
    sync(total, cartTotal = 0, visibleTotal = null) {
      state.lastTotal = total;
      state.lastCartTotal = cartTotal;
      state.lastVisible = visibleTotal == null ? total - cartTotal : visibleTotal;
      paintStatus();
    },
    repaintTree,
    // 顶部换科目：清掉上一个科目的考点/章节（跨科考点留着必然 0 题），再按新科目重画左树
    setSubject() {
      store.picked = [];
      store.chapter = '';
      state.q.chapterPath = '';
      paintStatus();
      repaintTree().catch(() => {});
    },
  };
}
