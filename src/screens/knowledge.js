// 知识体系：把知识点从"分类树"变成"先修图"，老师按逻辑找前置/后续/缺口。
// P1：教师版只读（知识树 / 学习路径 / 教材视图 / 枢纽排行）。
import * as concept from '../modules/concept/index.js';
import { confirmAction, toastError } from '../ui/action.js';
import * as chapter from '../modules/bank/chapter.js';
import * as bank from '../modules/bank/index.js';
import * as data from '../modules/data/index.js';
import * as klass from '../modules/class/index.js';
import * as auth from '../modules/auth/index.js';
import * as renderMod from '../modules/render/index.js';
import { goScreen, toast } from '../modules/shell/index.js';
import { esc, download, downloadText } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import {
  buildGraph, levels, ancestors, descendants, impact, nextAfter, prereqPath,
  neighborhood, hubs, gaps, subtreeCounts, moduleGroups, recommend,
} from '../modules/concept/graph.js';
import { masteryFromAttempts, attemptsOfMembers, masteryPct, masteryColor, masteryText, masteryMapToRates } from '../modules/concept/mastery.js';

export const meta = { id: 'knowledge', title: '知识体系', studentTitle: '知识地图', group: '备课', badge: '知识树' };

const COLORS = ['#2563eb', '#7c3aed', '#0d9488', '#d97706', '#dc2626', '#0891b2', '#65a30d', '#9333ea', '#c2410c', '#475569', '#be123c', '#0369a1'];
const colorOf = (module) => {
  let h = 0;
  for (const ch of String(module ?? '')) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return COLORS[h % COLORS.length];
};

import { subjectOptions, getSubject } from '../modules/subject/index.js';
import { createProgress } from '../ui/progress.js';

const state = {
  subject: 'math', nodes: [], edges: [], graph: null, levels: new Map(),
  selectedId: '', targetId: '', view: 'catalog', full: false, depth: 1,
  query: '', module: '', counts: new Map(), subCounts: new Map(),
  chapters: [], qrows: [],
  student: false, mastery: new Map(), onlyGaps: false,
  classes: [], classId: '', classMode: false, classMastery: new Map(), attempts: [],
  zoom: 1, pan: { x: 20, y: 20 },
};

export async function render(el) {
  const sn = getSubject(state.subject).name;
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  state.student = s.role === 'student';

  el.innerHTML = '<div class="card"><span class="badge">读取知识树…</span></div>';
  try {
    const g = await concept.graph();
    const ids = new Set(g.nodes.filter((n) => (n.subject || 'math') === state.subject).map((n) => n.id));
    state.nodes = g.nodes.filter((n) => ids.has(n.id));
    state.edges = g.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
    state.graph = buildGraph(g.nodes, g.edges);
    state.levels = levels(state.graph).levels;
    state.counts = new Map();
    state.subCounts = new Map();

    if (!state.nodes.length) {
      el.innerHTML = emptyHtml(state.student);
      bindEmpty(el);
      return;
    }

    // 题目数量：直接挂 + 含子孙
    const listed = await bank.list({ limit: 5000 }).catch(() => ({ rows: [] }));
    state.qrows = listed.rows ?? [];
    const direct = new Map();
    for (const q of state.qrows) {
      for (const cid of q.conceptIds ?? []) direct.set(cid, (direct.get(cid) ?? 0) + 1);
    }
    state.counts = direct;
    state.subCounts = subtreeCounts(state.graph, direct);

    // 学生：自己的作答 → 每个知识点的掌握度
    state.mastery = new Map();
    if (state.student) {
      try {
        const attempts = (await data.list('attempt', { limit: 5000 })).rows;
        const questionMap = Object.fromEntries(state.qrows.map((q) => [q.id, q]));
        state.mastery = masteryFromAttempts(attempts, state.graph, { questionMap });
      } catch { state.mastery = new Map(); }
    }

    state.chapters = await chapter.tree({ subject: state.subject }).catch(() => []);
    if (!state.student) {
      state.classes = await klass.list().catch(() => []);
      if (!state.classId || !state.classes.some((c) => c.id === state.classId)) {
        state.classId = state.classes[0]?.id ?? '';
      }
      state.attempts = (await data.list('attempt', { limit: 5000 }).catch(() => ({ rows: [] }))).rows;
      if (state.classMode) await loadClassMastery();
    }
    if (!state.selectedId || !state.graph.byId.has(state.selectedId)) {
      const preferred = state.nodes.find((n) => n.name === '函数的概念')
        ?? state.nodes.find((n) => n.name === '集合')
        ?? hubs(state.graph, 1)[0];
      state.selectedId = preferred?.id ?? state.nodes[0].id;
    }
    if (!state.targetId) state.targetId = state.selectedId;

    el.innerHTML = pageHtml(s);
    bindShell(el);
    paintAll(el);
  } catch (err) {
    el.innerHTML = state.student
      ? '<div class="card"><span class="badge bad">知识树读取失败</span><p class="hint" style="margin:8px 0 0">请刷新页面再试，或让老师先铺知识树。</p></div>'
      : `<div class="card"><span class="badge bad">${esc(humanError(err))}</span>
      <p class="hint" style="margin:8px 0 0">可以先点下面按钮铺一套数学知识树。</p>
      <button class="btn btn-primary" data-seed style="margin-top:10px">铺一套「${sn}」知识树</button></div>`;
    bindEmpty(el);
  }
}

function emptyHtml(student = false) {
  const sn = getSubject(state.subject).name;
  const subjectBar = `<div class="row" style="gap:6px;margin-bottom:10px;justify-content:center;flex-wrap:wrap">${subjectOptions().map((x) => `<button class="btn btn-xs ${state.subject === x.id ? 'btn-primary' : ''}" data-ksubject="${x.id}">${x.name}</button>`).join('')}</div>`;
  if (student) {
    return `<h1 class="h1">知识地图</h1>
      <p class="lede">老师还没铺知识树。等老师铺好后，这里会显示先修关系和你的掌握情况。</p>
      <div class="card" style="text-align:center;padding:36px 20px">${subjectBar}
        <div style="font-size:40px;line-height:1">🌱</div>
        <p class="hint" style="margin:10px 0 0">先去「我的学习」做作业或刷题，等老师铺好知识树再回来。</p>
      </div>`;
  }
  return `<h1 class="h1">知识体系</h1>
    <p class="lede">把知识点按「先学什么、后学什么」连成一张图，而不是一排标签。</p>
    <div class="card" style="text-align:center;padding:36px 20px">
      <div style="font-size:40px;line-height:1">🌳</div>
      <h2 style="margin:10px 0 6px">还没有知识树</h2>
      <p class="hint" style="margin:0 0 14px">先铺一套「${sn}」的节点，之后可以自己改。</p>
      <button class="btn btn-primary" data-seed>铺一套「${sn}」知识树</button>
      <p class="hint" style="margin:12px 0 0">不联网、不花钱；先起步，后续可补先修关系。</p>
    </div>`;
}

function bindEmpty(el) {
  el.querySelector('[data-seed]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '正在铺…';
    createProgress(btn.parentElement).busy('正在铺知识树…（可能要几秒）');
    try {
      const r = state.subject === 'math' ? await concept.seedMathGraph() : await concept.seed(state.subject);
      await chapter.seedSubjectChapters(state.subject).catch(() => {});
      toast(`知识树已铺：${r.created ?? r.createdNodes ?? 0} 个新节点${r.createdEdges != null ? `、${r.createdEdges} 条边` : ''}`, 5000);
      await render(el);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = `铺一套「${getSubject(state.subject).name}」知识树`;
      toastError(err, 6000);
    }
  });
}

function pageHtml(s) {
  const subjectBar = `<div class="row" style="gap:6px;margin-bottom:10px"><b>学科</b>${subjectOptions().map((x) => `<button class="btn btn-xs ${state.subject === x.id ? 'btn-primary' : ''}" data-ksubject="${x.id}">${x.name}</button>`).join('')}</div>`;
  const mods = [...new Set(state.nodes.map((n) => String(n.module ?? '未分组')))];
  const student = state.student;
  return `${subjectBar}
    ${state.chapters.length ? '<button class="btn btn-xs" data-clear-chapters>清空本学科章节</button>' : ''}<button class="btn btn-xs" data-seed-chapters>补教材目录</button>
    <h1 class="h1">${student ? '知识地图' : '知识体系'}</h1>
    <p class="lede">${student
      ? '看「先学什么、后学什么」，颜色是你的掌握度：<b>绿=稳、黄=要补、红=薄弱、灰=没练过</b>。'
      : '按数学逻辑看「先学什么、后学什么」：<b>箭头 = 先修</b>，可以查前置、后续、影响面和题量。'}</p>

    <div class="card khead">
      <div class="row" style="gap:10px;flex-wrap:wrap">
        <div class="ktabs" data-ktabs>
          <button data-kview="catalog" aria-pressed="${state.view === 'catalog'}">教材目录</button>
          <button data-kview="tree" aria-pressed="${state.view === 'tree'}">${student ? '知识地图' : '知识树'}</button>
          <button data-kview="path" aria-pressed="${state.view === 'path'}">学习路径</button>
          <button data-kview="hubs" aria-pressed="${state.view === 'hubs'}">${student ? '重点排行' : '缺口分析'}</button>
        </div>
        <input data-ksearch placeholder="搜知识点…" style="width:180px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;font:inherit">
        <select data-kmodule style="padding:8px 10px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff;max-width:150px">
          <option value="">全部模块</option>
          ${mods.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
        </select>
        <label class="row" style="gap:6px;font-size:var(--f-sm)">上下
          <select data-kdepth style="padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            <option value="1" selected>1 层</option>
            <option value="2">2 层</option>
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm)"><input type="checkbox" data-kfull> 全图</label>
        ${!student && state.classes.length ? `<label class="row" style="gap:5px;font-size:var(--f-sm)" title="按全班学生的作答给知识点着色">
          <input type="checkbox" data-kclassmode ${state.classMode ? 'checked' : ''}> 班级掌握
        </label>
        <select data-kclass style="padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:var(--f-sm);background:#fff;max-width:160px">
          ${state.classes.map((c) => `<option value="${esc(c.id)}" ${c.id === state.classId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>` : ''}
        <span class="spacer"></span>
        <span class="badge" data-kstat>${state.nodes.length} 个点 · ${state.edges.length} 条边</span>
        ${student ? '<span class="badge">学生版</span>' : '<button class="btn" data-kseed title="补齐缺失的节点/边，不覆盖你手改的内容">重铺种子</button>'}
      </div>
    </div>

    <div class="knowledge-layout">
      <aside class="card knowledge-side" data-koutline></aside>
      <section class="card knowledge-canvas">
        <div class="row kcanvas-head">
          <b data-kctitle>知识树</b>
          <span class="badge" data-kcsub></span>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-kexport title="把当前视图导出成 PNG 图片">导出图片</button>
          <button class="btn btn-xs" data-kfit title="缩放到适合窗口">适合窗口</button>
          <button class="btn btn-xs" data-kzoom-out>−</button>
          <span class="hint" data-kzoom style="min-width:42px;text-align:center">100%</span>
          <button class="btn btn-xs" data-kzoom-in>+</button>
        </div>
        <div class="knowledge-stage" data-kstage></div>
      </section>
      <aside class="card knowledge-detail" data-kdetail></aside>
    </div>`;
}

function bindShell(el) {
  el.querySelector('[data-map-chapters]')?.addEventListener('click', async () => { try { const r = await concept.autoMapChapters(state.subject); toast(`已对应 ${r.mapped} 个知识点${r.unmatched.length ? `，未匹配 ${r.unmatched.length} 个` : ''}`, 6000); await render(el); } catch (e) { toastError(e); } });
  el.querySelector('[data-clear-chapters]')?.addEventListener('click', async () => {
    if (!(await confirmAction(`删除「${getSubject(state.subject).name}」的全部章节？题目不会删，但章节关联会断开。`, { title: '清空章节', okText: '删除' }))) return;
    try { const r = await chapter.clearSubject(state.subject); toast(`已删除 ${r.removed} 个章节`); await render(el); } catch (e) { toastError(e); }
  });
  el.querySelector('[data-seed-chapters]')?.addEventListener('click', async () => { try { await chapter.seedSubjectChapters(state.subject); toast('教材目录已铺'); await render(el); } catch (e) { toastError(e); } });
  el.querySelectorAll('[data-ksubject]').forEach((b) => b.addEventListener('click', async () => { state.subject = b.dataset.ksubject; state.selectedId = ''; await render(el); }));
  el.querySelectorAll('[data-ksubject]').forEach((b) => b.addEventListener('click', async () => { state.subject = b.dataset.ksubject; state.selectedId = ''; await render(el); }));
  el.querySelectorAll('[data-kview]').forEach((b) => b.addEventListener('click', () => {
    state.view = b.dataset.kview;
    el.querySelectorAll('[data-kview]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.kview === state.view)));
    paintCanvas(el);
  }));

  const search = el.querySelector('[data-ksearch]');
  search?.addEventListener('input', () => {
    state.query = search.value.trim();
    paintOutline(el);
    if (state.view === 'tree') paintGraph(el);
  });
  search?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const first = filteredNodes()[0];
    if (first) selectNode(el, first.id);
  });

  el.querySelector('[data-kmodule]')?.addEventListener('change', (e) => {
    state.module = e.target.value;
    paintOutline(el);
    paintGraph(el);
  });
  el.querySelector('[data-kfull]')?.addEventListener('change', (e) => {
    state.full = e.target.checked;
    paintGraph(el);
  });
  el.querySelector('[data-kdepth]')?.addEventListener('change', (e) => {
    state.depth = Math.max(1, Math.min(2, Number(e.target.value) || 1));
    paintGraph(el);
  });
  el.querySelector('[data-kclassmode]')?.addEventListener('change', async (e) => {
    state.classMode = e.target.checked;
    if (state.classMode) await loadClassMastery();
    paintAll(el);
  });
  el.querySelector('[data-kclass]')?.addEventListener('change', async (e) => {
    state.classId = e.target.value;
    if (state.classMode) await loadClassMastery();
    paintAll(el);
  });
  el.querySelector('[data-kseed]')?.addEventListener('click', async () => {
    if (!(await confirmAction('重铺数学知识树的节点和先修边？\n已存在的不会重复；你手改的节点字段会被种子覆盖。', { title: '重铺知识树', okText: '重铺' }))) return;
    try {
      const r = await concept.seedMathGraph();
      toast(`补齐完成：新节点 ${r.createdNodes}、新边 ${r.createdEdges}`, 5000);
      await render(el);
    } catch (err) { toastError(err, 6000); }
  });
  el.querySelector('[data-kfit]')?.addEventListener('click', () => fitGraph(el));
  el.querySelector('[data-kzoom-in]')?.addEventListener('click', () => zoomGraph(el, 1.2));
  el.querySelector('[data-kzoom-out]')?.addEventListener('click', () => zoomGraph(el, 1 / 1.2));
  el.querySelector('[data-kexport]')?.addEventListener('click', () => exportGraphPng(el));
}

function filteredNodes() {
  const q = state.query.toLowerCase();
  return state.nodes.filter((n) => {
    if (state.module && String(n.module ?? '') !== state.module) return false;
    if (!q) return true;
    return String(n.name ?? '').toLowerCase().includes(q)
      || String(n.module ?? '').toLowerCase().includes(q)
      || String(n.note ?? '').toLowerCase().includes(q);
  });
}

async function loadClassMastery() {
  const cls = state.classes.find((c) => c.id === state.classId);
  if (!cls) { state.classMastery = new Map(); return; }
  const questionMap = Object.fromEntries((state.qrows ?? []).map((q) => [q.id, q]));
  const mine = attemptsOfMembers(state.attempts ?? [], cls.members ?? []);
  state.classMastery = masteryFromAttempts(mine, state.graph, { questionMap });
}

function masteryFor(id) {
  if (state.student) return state.mastery.get(id);
  if (state.classMode) return state.classMastery.get(id);
  return null;
}

function heatOn() {
  return state.student || state.classMode;
}

function paintAll(el) {
  paintOutline(el);
  paintCanvas(el);
  paintDetail(el);
}

/* ---------------- 左栏：模块 → 知识点 ---------------- */

function paintOutline(el) {
  const host = el.querySelector('[data-koutline]');
  if (!host) return;
  const visible = filteredNodes();
  const groups = moduleGroups(visible);
  const selected = state.selectedId;
  host.innerHTML = `<div class="row" style="margin-bottom:8px"><b>知识点</b><span class="spacer"></span><span class="hint">${visible.length} 个</span></div>
    ${groups.length ? groups.map((g) => `
      <div class="kmodule">${esc(g.module)}</div>
      ${g.nodes.sort((a, b) => (state.levels.get(a.id) ?? 99) - (state.levels.get(b.id) ?? 99)
        || String(a.name).localeCompare(String(b.name), 'zh')).map((n) => `
        <button class="koutline-item ${n.id === selected ? 'cur' : ''}" data-knode="${esc(n.id)}" title="${esc(n.note ?? '')}">
          <span class="kdot" style="background:${colorOf(n.module)}"></span>
          <span style="flex:1;text-align:left">${esc(n.name)}</span>
          <span class="hint">${state.subCounts.get(n.id) ?? 0}</span>
        </button>`).join('')}`).join('') : '<p class="hint" style="margin:0">没有匹配的知识点。</p>'}`;
  host.querySelectorAll('[data-knode]').forEach((b) => b.addEventListener('click', () => selectNode(el, b.dataset.knode)));
}

/* ---------------- 中栏：按视图切换 ---------------- */

function paintCanvas(el) {
  const host = el.querySelector('[data-kstage]');
  if (!host) return;
  const title = { tree: '知识树', path: '学习路径', catalog: '教材视图', hubs: '枢纽排行' }[state.view] ?? '知识树';
  el.querySelector('[data-kctitle]').textContent = title;
  if (state.view === 'path') return paintPath(el, host);
  if (state.view === 'catalog') return paintCatalog(el, host);
  if (state.view === 'hubs') return paintHubs(el, host);
  return paintGraph(el, host);
}

/* ---------------- 知识树 SVG ---------------- */

function paintGraph(el, hostArg) {
  const host = hostArg ?? el.querySelector('[data-kstage]');
  if (!host) return;
  const sel = state.graph.byId.get(state.selectedId);
  let nodes = state.full ? filteredNodes() : neighborhood(state.graph, state.selectedId, state.depth);
  if (!state.full) {
    const allowed = new Set(filteredNodes().map((n) => n.id));
    nodes = nodes.filter((n) => allowed.has(n.id));
  }
  if (!nodes.length) { host.innerHTML = '<p class="hint" style="padding:16px">没有可显示的知识点。</p>'; return; }

  const byLevel = new Map();
  for (const n of nodes) {
    const lv = state.levels.get(n.id) ?? 1;
    if (!byLevel.has(lv)) byLevel.set(lv, []);
    byLevel.get(lv).push(n);
  }
  const W = 150;
  const H = 56;
  const GAPX = 50;
  const GAPY = 24;
  const pos = new Map();
  let maxX = 0;
  let maxY = 0;
  for (const [lv, list] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => String(a.module).localeCompare(String(b.module), 'zh') || String(a.name).localeCompare(String(b.name), 'zh'));
    list.forEach((n, i) => {
      const x = (lv - 1) * (W + GAPX) + 20;
      const y = i * (H + GAPY) + 20;
      pos.set(n.id, { x, y });
      maxX = Math.max(maxX, x + W);
      maxY = Math.max(maxY, y + H);
    });
  }
  const svgW = maxX + 40;
  const svgH = maxY + 40;
  const visible = new Set(nodes.map((n) => n.id));
  const edges = state.graph.edges.filter((e) => visible.has(e.from) && visible.has(e.to));
  const edgeHtml = edges.map((e) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return '';
    const x1 = a.x + W;
    const y1 = a.y + H / 2;
    const x2 = b.x;
    const y2 = b.y + H / 2;
    const mx = (x1 + x2) / 2;
    const cls = (e.type === 'related' ? 'kedge related' : 'kedge');
    return `<path class="${cls}" d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" marker-end="url(#karrow)"></path>`;
  }).join('');

  const nodeHtml = nodes.map((n) => {
    const p = pos.get(n.id);
    const rec = masteryFor(n.id);
    const c = heatOn() ? masteryColor(rec?.rate) : colorOf(n.module);
    const cur = n.id === state.selectedId;
    const count = state.subCounts.get(n.id) ?? 0;
    const meta = state.student
      ? (rec?.rate != null ? `掌握 ${masteryPct(rec.rate)}% · ${rec.answered} 题` : '还没练过')
      : state.classMode
        ? (rec?.rate != null ? `班级 ${masteryPct(rec.rate)}% · ${rec.studentCount ?? 0} 人` : '还没练过')
        : `L${state.levels.get(n.id) ?? '?'} · ${count} 题${cur ? ' · 当前' : ''}`;
    return `<g class="knode ${cur ? 'sel' : ''}" data-knode="${esc(n.id)}" transform="translate(${p.x},${p.y})" tabindex="0" role="button">
      <title>${esc(n.name)}（${esc(n.module ?? '')}${heatOn() ? '·' + (rec?.rate != null ? '掌握 ' + masteryPct(rec.rate) + '%' : '还没练过') : '·第 ' + (state.levels.get(n.id) ?? '?') + ' 层'}）</title>
      <rect width="${W}" height="${H}" rx="12" fill="${c}14" stroke="${c}" stroke-width="${cur ? 3 : 1.4}"></rect>
      <text x="12" y="23" class="ktitle" fill="#1c1f23">${esc(String(n.name).slice(0, 11))}${String(n.name).length > 11 ? '…' : ''}</text>
      <text x="12" y="43" class="kmeta" fill="#667085">${esc(meta)}</text>
    </g>`;
  }).join('');

  host.innerHTML = `<div class="kgraph" data-kgraph>
    <svg data-ksvg width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" preserveAspectRatio="xMidYMid meet">
      <defs><marker id="karrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" fill="#98a2b3"></path>
      </marker></defs>
      <g data-kpan>
        ${edgeHtml}
        ${nodeHtml}
      </g>
    </svg>
  </div>`;
  const cls = state.classes.find((c) => c.id === state.classId);
  el.querySelector('[data-kcsub]').textContent = `${nodes.length} 个点 · ${edges.length} 条线${state.classMode && cls ? ' · ' + cls.name : ''}${sel ? ' · ' + sel.name : ''}`;
  host.querySelectorAll('[data-knode]').forEach((n) => {
    n.addEventListener('click', (e) => { e.stopPropagation(); selectNode(el, n.dataset.knode); });
    n.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectNode(el, n.dataset.knode); } });
  });
  bindPanZoom(el, svgW, svgH);
  applyTransform(el);
}

function applyTransform(el) {
  const g = el.querySelector('[data-kpan]');
  if (!g) return;
  g.setAttribute('transform', `translate(${state.pan.x},${state.pan.y}) scale(${state.zoom})`);
  const z = el.querySelector('[data-kzoom]');
  if (z) z.textContent = `${Math.round(state.zoom * 100)}%`;
}

function zoomGraph(el, factor) {
  state.zoom = Math.min(2.5, Math.max(0.3, state.zoom * factor));
  applyTransform(el);
}

function fitGraph(el) {
  state.zoom = 1;
  state.pan = { x: 0, y: 0 };
  applyTransform(el);
}

function bindPanZoom(el, W, H) {
  const host = el.querySelector('.kgraph');
  const svg = el.querySelector('[data-ksvg]');
  if (!host || !svg) return;
  let drag = null;
  host.addEventListener('pointerdown', (e) => {
    if (e.target.closest('[data-knode]')) return;
    const box = host.getBoundingClientRect();
    drag = { sx: e.clientX, sy: e.clientY, ox: state.pan.x, oy: state.pan.y, k: W / Math.max(1, box.width) };
    host.setPointerCapture?.(e.pointerId);
    host.style.cursor = 'grabbing';
  });
  host.addEventListener('pointermove', (e) => {
    if (!drag) return;
    state.pan = { x: drag.ox + (e.clientX - drag.sx) * drag.k, y: drag.oy + (e.clientY - drag.sy) * drag.k };
    applyTransform(el);
  });
  const end = () => { drag = null; host.style.cursor = ''; };
  host.addEventListener('pointerup', end);
  host.addEventListener('pointercancel', end);
  host.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomGraph(el, e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });
}

/* ---------------- 学习路径 ---------------- */

function paintPath(el, host) {
  const target = state.graph.byId.get(state.targetId) ?? state.graph.byId.get(state.selectedId);
  const path = target ? prereqPath(state.graph, target.id) : [];
  const rateMap = state.student ? state.mastery : (state.classMode ? state.classMastery : new Map());
  const rec = recommend(state.graph, masteryMapToRates(rateMap), target?.id ?? null);
  const options = state.nodes
    .slice()
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'))
    .map((n) => `<option value="${esc(n.id)}" ${n.id === target?.id ? 'selected' : ''}>${esc(n.name)}</option>`).join('');
  el.querySelector('[data-kcsub]').textContent = `${path.length} 步`;

  host.innerHTML = `<div data-kpath class="kpath">
    <div class="row" style="margin-bottom:12px;gap:8px;flex-wrap:wrap">
      <b>目标</b>
      <select data-ktarget style="padding:8px 10px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff;max-width:260px">${options}</select>
      <span class="hint">选一个目标，自动列出先修链；点节点看详情。</span>
    </div>
    ${path.length ? `<div class="kpath-list">${path.map((id, i) => {
      const n = state.graph.byId.get(id);
      const count = state.subCounts.get(id) ?? 0;
      const m = masteryFor(id);
      const isTarget = id === target?.id;
      return `<button class="kstep ${isTarget ? 'target' : ''}" data-knode="${esc(id)}">
        <span class="kstep-no">${i + 1}</span>
        <span style="flex:1;text-align:left">
          <b>${esc(n?.name ?? id)}</b>
          <span class="hint">L${state.levels.get(id) ?? '?'} · ${esc(n?.module ?? '')} · ${count} 题</span>
        </span>
        ${heatOn() && m?.rate != null ? `<span class="badge" style="color:${masteryColor(m.rate)};border-color:${masteryColor(m.rate)}">${state.student ? '掌握' : '班级'} ${masteryPct(m.rate)}%</span>` : ''}
        ${isTarget ? '<span class="badge ok">目标</span>' : ''}
      </button>`;
    }).join('')}</div>` : '<p class="hint">还没有选目标。</p>'}
    <div class="krec">
      <b>建议先补</b>
      <span class="hint">${state.student ? '按你的掌握度，前置里最薄弱的先补' : '按前置里最薄弱的点（学生掌握数据接入后会更准）'}</span>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px">
        ${rec.map((id) => `<button class="btn btn-xs" data-knode="${esc(id)}">${esc(state.graph.byId.get(id)?.name ?? id)}${heatOn() && masteryFor(id)?.rate != null ? ` · ${masteryPct(masteryFor(id).rate)}%` : ''}</button>`).join('') || '<span class="hint">暂无</span>'}
      </div>
    </div>
  </div>`;
  host.querySelectorAll('[data-knode]').forEach((b) => b.addEventListener('click', () => selectNode(el, b.dataset.knode)));
  host.querySelector('[data-ktarget]')?.addEventListener('change', (e) => {
    state.targetId = e.target.value;
    paintPath(el, host);
    paintDetail(el);
  });
}

/* ---------------- 教材视图 ---------------- */

function paintCatalog(el, host) {
  el.querySelector('[data-kcsub]').textContent = `${state.chapters.length} 个教材`;
  if (!state.chapters.length) {
    host.innerHTML = '<p class="hint" style="padding:16px">还没有教材章节。去题库 →「教材章节」先铺一套。</p>';
    return;
  }
  const counts = new Map();
  for (const q of state.qrows) {
    const p = String(q.chapterPath ?? '');
    if (p) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  host.innerHTML = `<div data-kcatalog class="kcatalog">
    ${state.chapters.map((v) => `<div class="kvol"><div class="kvol-name">${esc(v.textbook ? v.textbook + ' · ' + v.volume : v.volume)}</div>
      ${v.chapters.map((c) => `<div class="kchapter"><div class="kchapter-name">${esc(c.chapter)}</div>
        ${c.sections.map((s) => `<div class="ksec"><span>${esc(s.section || '（整章）')}</span><span class="hint">${counts.get(s.path) ?? 0} 题</span></div>`).join('') || '<div class="hint" style="padding:4px 0">（这章还没铺到节）</div>'}
      </div>`).join('')}
    </div>`).join('')}
  </div>`;
}

/* ---------------- 枢纽排行 ---------------- */

function paintHubs(el, host) {
  const gapRows = gaps(state.graph, state.subCounts, { minImpact: 5 });
  const list = state.student || !state.onlyGaps ? hubs(state.graph, 20) : gapRows;
  const gapIds = new Set(gapRows.map((x) => x.id));
  el.querySelector('[data-kcsub]').textContent = state.onlyGaps && !state.student
    ? `影响大但题少的 ${gapRows.length} 个`
    : `影响面最大的 ${list.length} 个`;
  host.innerHTML = `<div data-khubs class="khubs">
    <div class="row" style="margin-bottom:8px;gap:8px;flex-wrap:wrap">
      <p class="hint" style="margin:0;flex:1;min-width:260px">影响面 = 后面挂了多少个知识点；被依赖 = 多少个点拿它当前置。${state.student ? '颜色是你的掌握度，红/黄的重点补。' : '题少、掌握差的枢纽，最该先补。'}</p>
      ${state.student ? '' : `<label class="row" style="gap:5px;font-size:var(--f-sm)"><input type="checkbox" data-kgaps ${state.onlyGaps ? 'checked' : ''}> 只看缺口（影响大且题少，含 0 题）</label>
        <button class="btn btn-xs" data-kgap-export>导出缺口 CSV</button>`}
    </div>
    ${list.map((h, i) => {
      const m = masteryFor(h.id);
      const count = h.count ?? state.subCounts.get(h.id) ?? 0;
      const heat = heatOn() ? (m?.rate != null ? `${state.student ? '掌握' : '班级'} ${masteryPct(m.rate)}%` : '还没练过') : `${count} 题`;
      return `<button class="khub-row" data-knode="${esc(h.id)}">
      <span class="krank">${i + 1}</span>
      <span style="flex:1;text-align:left"><b>${esc(h.name)}</b><span class="hint">影响 ${h.impact} 个 · 被 ${h.deps} 个依赖 · ${heat}</span></span>
      ${!state.student && gapIds.has(h.id) ? '<span class="badge warn">缺口</span>' : ''}
      <span class="kbar"><i style="width:${Math.max(6, Math.min(100, h.impact * 4))}%"></i></span>
    </button>`;
    }).join('') || '<p class="hint">没有符合条件的知识点。</p>'}
  </div>`;
  host.querySelectorAll('[data-knode]').forEach((b) => b.addEventListener('click', () => selectNode(el, b.dataset.knode)));
  host.querySelector('[data-kgaps]')?.addEventListener('change', (e) => {
    state.onlyGaps = e.target.checked;
    paintHubs(el, host);
  });
  host.querySelector('[data-kgap-export]')?.addEventListener('click', () => {
    const rows = [['知识点', '模块', '影响面', '被依赖', '题数']];
    for (const g of gapRows) rows.push([g.name, g.module, g.impact, g.deps, g.count]);
    const csv = rows.map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    downloadText(csv, '知识树缺口.csv');
    toast(`已导出 ${gapRows.length} 个缺口`, 4000);
  });
}

/* ---------------- 右栏：节点详情 ---------------- */

function paintDetail(el) {
  const host = el.querySelector('[data-kdetail]');
  const n = state.graph.byId.get(state.selectedId);
  if (!host) return;
  if (!n) { host.innerHTML = '<p class="hint">选一个知识点。</p>'; return; }
  const pre = (state.graph.inn.get(n.id) ?? []).map((id) => state.graph.byId.get(id)).filter(Boolean);
  const next = nextAfter(state.graph, n.id).map((id) => state.graph.byId.get(id)).filter(Boolean);
  const imp = impact(state.graph, n.id);
  const direct = state.counts.get(n.id) ?? 0;
  const sub = state.subCounts.get(n.id) ?? 0;
  const rec = masteryFor(n.id);
  const showHeat = heatOn();
  const dot = showHeat ? masteryColor(rec?.rate) : colorOf(n.module);
  host.innerHTML = `
    <div class="row" style="margin-bottom:4px">
      <span class="kdot" style="background:${dot}"></span>
      <h2 style="margin:0">${esc(n.name)}</h2>
    </div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin:6px 0 10px">
      <span class="badge">${esc(n.module ?? '未分组')}</span>
      <span class="badge">第 ${state.levels.get(n.id) ?? '?'} 层</span>
      <span class="badge">影响 ${imp} 个</span>
      ${showHeat ? `<span class="badge" style="color:${dot};border-color:${dot}">${state.student ? esc(masteryText(rec)) : (rec?.rate != null ? `班级掌握 ${masteryPct(rec.rate)}%（${rec.studentCount ?? 0} 人）` : '班级还没练过')}</span>` : ''}
    </div>
    ${n.note ? `<p style="margin:0 0 8px;color:var(--ink-2);font-size:var(--f-sm);line-height:1.7">${esc(n.note)}</p>` : '<p class="hint" style="margin:0 0 8px">（还没有一句话定义）</p>'}
    ${n.formula ? `<div class="kformula">${esc(n.formula)}</div>` : ''}
    <div class="kmetric">
      ${state.student
        ? `<div><b>${rec?.rate != null ? masteryPct(rec.rate) + '%' : '—'}</b><span>我的掌握</span></div>
           <div><b>${rec?.answered ?? 0}</b><span>做过</span></div>
           <div><b>${next.length}</b><span>直接后续</span></div>`
        : state.classMode
          ? `<div><b>${rec?.rate != null ? masteryPct(rec.rate) + '%' : '—'}</b><span>班级掌握</span></div>
             <div><b>${rec?.studentCount ?? 0}</b><span>练过人数</span></div>
             <div><b>${rec?.answered ?? 0}</b><span>作答次数</span></div>`
          : `<div><b>${sub}</b><span>题（含子孙）</span></div>
             <div><b>${direct}</b><span>直接挂题</span></div>
             <div><b>${next.length}</b><span>直接后续</span></div>`}
    </div>
    <div class="krel">
      <div class="krel-h">前置（${pre.length}）</div>
      <div class="row" style="gap:5px;flex-wrap:wrap">${pre.map((x) => `<button class="btn btn-xs" data-knode="${esc(x.id)}">${esc(x.name)}</button>`).join('') || '<span class="hint">根节点，没有前置</span>'}</div>
      <div class="krel-h" style="margin-top:10px">后续（${next.length}）</div>
      <div class="row" style="gap:5px;flex-wrap:wrap">${next.map((x) => `<button class="btn btn-xs" data-knode="${esc(x.id)}">${esc(x.name)}</button>`).join('') || '<span class="hint">还没有后续</span>'}</div>
    </div>
    <div class="row" style="gap:6px;margin-top:14px;flex-wrap:wrap">
      ${state.student
        ? `<button class="btn btn-primary" data-kdrill>去练这个知识点（${sub}）</button>
           <button class="btn" data-ktarget>设为学习目标</button>`
        : `<button class="btn btn-primary" data-kquestions>看这节的题（${sub}）</button>
           <button class="btn" data-ktarget>设为学习目标</button>
           <button class="btn" data-kedge>编辑先修关系</button>
           <button class="btn" data-knodeedit>编辑定义/公式</button>
           <button class="btn" data-kbank>去题库</button>`}
    </div>`;
  host.querySelectorAll('[data-knode]').forEach((b) => b.addEventListener('click', () => selectNode(el, b.dataset.knode)));
  host.querySelector('[data-kquestions]')?.addEventListener('click', () => openQuestions(n));
  host.querySelector('[data-kedge]')?.addEventListener('click', () => openEdgeEditor(el, n));
  host.querySelector('[data-knodeedit]')?.addEventListener('click', () => openNodeEditor(el, n));
  host.querySelector('[data-kdrill]')?.addEventListener('click', () => {
    const ids = [n.id, ...descendants(state.graph, n.id)];
    try { localStorage.setItem('tiku.drill.preset', JSON.stringify({ mode: 'concept', conceptIds: ids })); } catch { /* 存不上就直接去刷题 */ }
    goScreen('drill');
  });
  host.querySelector('[data-ktarget]')?.addEventListener('click', () => {
    state.targetId = n.id;
    state.view = 'path';
    el.querySelectorAll('[data-kview]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.kview === 'path')));
    paintCanvas(el);
  });
  host.querySelector('[data-kbank]')?.addEventListener('click', () => goScreen('bank'));
}

function selectNode(el, id) {
  if (!state.graph.byId.has(id)) return;
  state.selectedId = id;
  if (state.view === 'tree') paintGraph(el);
  if (state.view === 'path') {
    state.targetId = id;
    paintPath(el, el.querySelector('[data-kstage]'));
  }
  paintOutline(el);
  paintDetail(el);
}

/* ---------------- 编辑：定义/公式、先修关系 ---------------- */

async function reloadGraph(el, keepId = '') {
  const g = await concept.graph();
  state.nodes = g.nodes;
  state.edges = g.edges;
  state.graph = buildGraph(g.nodes, g.edges);
  state.levels = levels(state.graph).levels;
  state.subCounts = subtreeCounts(state.graph, state.counts);
  if (keepId && state.graph.byId.has(keepId)) state.selectedId = keepId;
  if (!state.graph.byId.has(state.selectedId)) state.selectedId = state.nodes[0]?.id ?? '';
  paintAll(el);
}

function openNodeEditor(el, n) {
  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(640px,94vw);max-height:86vh;overflow:auto;padding:20px">
    <div class="row" style="margin-bottom:10px"><b>编辑「${esc(n.name)}」</b><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
    <label style="display:block;margin-bottom:10px">
      <div class="hint" style="margin-bottom:4px">一句话定义</div>
      <textarea data-note rows="3" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:9px;font:inherit;resize:vertical">${esc(n.note ?? '')}</textarea>
    </label>
    <label style="display:block;margin-bottom:12px">
      <div class="hint" style="margin-bottom:4px">核心公式 / 方法</div>
      <textarea data-formula rows="2" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:9px;font:inherit;resize:vertical">${esc(n.formula ?? '')}</textarea>
    </label>
    <div class="row"><button class="btn btn-primary" data-save>保存</button><span class="hint">只改这个点的说明，不动先修关系。</span></div>
  </div>`;
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('[data-close]').addEventListener('click', close);
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  mask.querySelector('[data-save]').addEventListener('click', async () => {
    try {
      await concept.updateNode(n.id, {
        note: mask.querySelector('[data-note]').value,
        formula: mask.querySelector('[data-formula]').value,
      });
      close();
      await reloadGraph(el, n.id);
      toast('已保存');
    } catch (err) { toastError(err, 6000); }
  });
}

function edgeOf(from, to) {
  return state.graph.edges.find((e) => e.from === from && e.to === to);
}

function edgeRows(list, dir, centerId) {
  return list.map((x) => {
    const edge = dir === 'pre' ? edgeOf(x.id, centerId) : edgeOf(centerId, x.id);
    return `<div class="row" style="gap:6px;padding:5px 0;border-bottom:1px solid var(--line-soft)">
      <span style="flex:1">${esc(x.name)}${edge?.type === 'related' ? ' <span class="badge">相关</span>' : ''}</span>
      ${edge ? `<button class="btn btn-xs danger" data-del-edge="${esc(edge.id)}">删</button>` : ''}
    </div>`;
  }).join('') || '<p class="hint" style="margin:0">暂无</p>';
}

function openEdgeEditor(el, n) {
  const pre = (state.graph.inn.get(n.id) ?? []).map((id) => state.graph.byId.get(id)).filter(Boolean);
  const next = nextAfter(state.graph, n.id).map((id) => state.graph.byId.get(id)).filter(Boolean);
  const related = state.graph.edges
    .filter((e) => e.type === 'related' && (e.from === n.id || e.to === n.id))
    .map((e) => ({ edge: e, other: state.graph.byId.get(e.from === n.id ? e.to : e.from) }))
    .filter((x) => x.other);
  const others = state.nodes.filter((x) => x.id !== n.id).sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
  const options = others.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}（${esc(x.module ?? '')}）</option>`).join('');
  const typeSel = (attr) => `<select ${attr} style="padding:5px 7px;border:1px solid var(--line);border-radius:7px;font:inherit;font-size:var(--f-xs);background:#fff">
    <option value="prereq">先修</option><option value="related">相关</option></select>`;

  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(760px,96vw);max-height:88vh;overflow:auto;padding:20px">
    <div class="row" style="margin-bottom:8px"><b>编辑先修关系：${esc(n.name)}</b><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
    <p class="hint" style="margin:0 0 10px">箭头方向：前置 → 这个点 → 后续。成环会被拒绝。</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
      <div><div class="krel-h">前置（${pre.length}）</div>${edgeRows(pre, 'pre', n.id)}</div>
      <div><div class="krel-h">后续（${next.length}）</div>${edgeRows(next, 'next', n.id)}</div>
    </div>
    ${related.length ? `<div style="margin-top:10px"><div class="krel-h">相关（${related.length}，可删）</div>
      ${related.map(({ edge, other }) => `<div class="row" style="gap:6px;padding:5px 0;border-bottom:1px solid var(--line-soft)">
        <span style="flex:1">${edge.from === n.id ? esc(n.name) + ' → ' + esc(other.name) : esc(other.name) + ' → ' + esc(n.name)} <span class="badge">相关</span></span>
        <button class="btn btn-xs danger" data-del-edge="${esc(edge.id)}">删</button>
      </div>`).join('')}
    </div>` : ''}
    <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line)">
      <div class="krel-h">给这个点加一个前置</div>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">
        <select data-add-pre style="flex:1;min-width:200px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:var(--f-sm);background:#fff">${options}</select>
        ${typeSel('data-pre-type')}
        <button class="btn" data-add-pre-btn>加前置</button>
      </div>
      <div class="krel-h">给这个点加一个后续</div>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <select data-add-next style="flex:1;min-width:200px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:var(--f-sm);background:#fff">${options}</select>
        ${typeSel('data-next-type')}
        <button class="btn" data-add-next-btn>加后续</button>
      </div>
    </div>
  </div>`;
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('[data-close]').addEventListener('click', close);
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });

  const run = async (fn) => {
    try { await fn(); close(); await reloadGraph(el, n.id); toast('关系已更新'); }
    catch (err) { toastError(err, 6000); }
  };
  mask.querySelectorAll('[data-del-edge]').forEach((b) => b.addEventListener('click', () => run(async () => {
    await concept.removeEdge(b.dataset.delEdge);
  })));
  mask.querySelector('[data-add-pre-btn]').addEventListener('click', () => run(async () => {
    await concept.addEdge({
      from: mask.querySelector('[data-add-pre]').value,
      to: n.id,
      type: mask.querySelector('[data-pre-type]').value,
    });
  }));
  mask.querySelector('[data-add-next-btn]').addEventListener('click', () => run(async () => {
    await concept.addEdge({
      from: n.id,
      to: mask.querySelector('[data-add-next]').value,
      type: mask.querySelector('[data-next-type]').value,
    });
  }));
}

/* ---------------- 导出图片 ---------------- */

async function exportGraphPng(el) {
  const svg = el.querySelector('[data-ksvg]');
  if (!svg) { toast('先切到知识树视图再导出'); return; }
  try {
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = '.ktitle{font:650 13px "Microsoft YaHei",system-ui,sans-serif}.kmeta{font:11px "Microsoft YaHei",system-ui,sans-serif}.kedge{fill:none;stroke:#c7cede;stroke-width:1.3}.kedge.related{stroke:#d0d5dd;stroke-dasharray:4 4}';
    clone.insertBefore(style, clone.firstChild);
    const W = Number(clone.getAttribute('width')) || 1000;
    const H = Number(clone.getAttribute('height')) || 700;
    const scale = Math.min(2, 4096 / W, 4096 / H);
    const xml = new window.XMLSerializer().serializeToString(clone);
    const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(W * scale));
    canvas.height = Math.max(1, Math.round(H * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) throw new Error('浏览器没能生成图片');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    download(bytes, '知识树.png', 'image/png');
    toast('已导出图片', 4000);
  } catch (err) {
    try {
      const svg = el.querySelector('[data-ksvg]');
      const xml = new window.XMLSerializer().serializeToString(svg);
      downloadText(xml, '知识树.svg');
      toast('PNG 导出失败，已改导 SVG', 5000);
    } catch (e2) { toastError(err, 6000); }
  }
}

/* ---------------- 题目弹层 ---------------- */

async function openQuestions(n) {
  const ids = new Set([n.id, ...descendants(state.graph, n.id)]);
  const { rows } = await bank.list({ conceptIds: [...ids], limit: 40 }).catch(() => ({ rows: [] }));
  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(820px,94vw);max-height:86vh;overflow:auto;padding:20px">
    <div class="row" style="margin-bottom:10px"><b>${esc(n.name)} · 题目</b><span class="badge">${rows.length}${rows.length >= 40 ? '+' : ''} 道</span><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
    ${rows.length ? `<table><thead><tr><th style="width:44px">#</th><th>题干</th><th style="width:70px">题型</th><th style="width:60px">难度</th></tr></thead><tbody>
      ${rows.map((q, i) => `<tr><td class="mono">${i + 1}</td><td>${renderMod.mathStr(q.stem).slice(0, 260)}</td><td>${esc(q.type ?? '')}</td><td>${esc(q.difficulty ?? '')}</td></tr>`).join('')}
    </tbody></table>` : `<p class="hint">这个知识点（含子孙）下还没有题。去题库导入或编辑题目时挂上它。</p>`}
    <div class="row" style="margin-top:12px"><button class="btn" data-bank>去题库</button></div>
  </div>`;
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('[data-close]').addEventListener('click', close);
  mask.querySelector('[data-bank]').addEventListener('click', () => { close(); goScreen('bank'); });
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
}
