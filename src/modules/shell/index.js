// 外壳 shell · 批 1
// 职责：大堂、走廊、指示牌。不碰数据、不判权限、不写业务规则。
// 布局能力：侧栏可收起 / 移动端抽屉 / 沉浸全屏 / 内容宽度自适应
// 合同：contracts/09-shell.md

import * as auth from '../auth/index.js';
import { BUILD } from '../../build-info.js';
import { IS_LITE, EDITION } from '../../edition.js';
import { TERM, MSG } from '../../ui/copy.js';
import { humanError } from '../../ui/errors.js';
import { CLOUD_AUTH_EXPIRED, CLOUD_AUTH_RESTORED } from '../cloud-client/events.js';
import { AUTH_SESSION_CHANGED } from '../auth/events.js';
import { pickLanding, pickPopstate, storePending, readPending, clearPending } from './landing.js';

const screens = new Map();
let rootEl = null;
let appEl = null;
let contentEl = null;
let current = null;
let currentRole = null;   // admin | teacher | student | null
/** 快速连点时，只有最后一次导航允许落地，防止两次异步渲染互相覆盖 */
let navSeq = 0;
/** 由 mount 注入：刷新右上角的"当前用户"（默认空操作） */
let refreshUserBar = async () => {};
let refreshQuick = async () => {};

export const id = 'shell';
export const label = '外壳';
export const batch = 1;

const PREF_KEY = 'tiku.ui.v1';

/** 界面偏好（本地保存；等 data 实现后迁到 settings.ui） */
const prefs = {
  rail: 'closed',     // closed = 图标窄栏（默认）；open = 展开
  railV2: true,
  autoSide: false,    // 自动隐藏到左边缘
  autoFocus: true,    // 校对/黑板自动专注
  width: 'comfort',   // comfort | wide
  immersive: false,
  projection: false,
  drawer: false,
};

function loadPrefs() {
  try {
    // 设备预览页用 iframe 打开：不改用户偏好，固定用紧凑栏演示。
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('preview') === '1') {
      prefs.rail = 'closed'; prefs.railV2 = true; prefs.autoSide = false; prefs.autoFocus = false;
      return;
    }
    const raw = localStorage.getItem(PREF_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      // 旧版本默认 open；没迁移过的用户切到新的紧凑栏默认值。
      if (!p.railV2) { p.rail = 'closed'; p.railV2 = true; }
      Object.assign(prefs, p);
    }
  } catch { /* 忽略：偏好丢了不影响用 */ }
}

function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({
      rail: prefs.rail, railV2: true, autoSide: prefs.autoSide, autoFocus: prefs.autoFocus,
      width: prefs.width, projection: prefs.projection,
    }));
  } catch { /* 隐私模式可能禁止写 */ }
}

function applyPrefs() {
  if (!appEl) return;
  appEl.dataset.rail = prefs.rail;
  appEl.dataset.autoSide = prefs.autoSide ? 'on' : 'off';
  appEl.dataset.width = prefs.width;
  appEl.dataset.immersive = prefs.immersive ? 'on' : 'off';
  appEl.dataset.drawer = prefs.drawer ? 'open' : 'closed';
  document.documentElement.setAttribute('data-projection', prefs.projection ? 'on' : 'off');
  document.documentElement.style.overflow = prefs.immersive ? 'hidden' : '';
  if (!prefs.immersive) appEl.dataset.edge = 'closed';
}

/** 全屏时左侧"感应区"是否展开菜单 */
function setEdge(open) {
  if (!appEl) return;
  appEl.dataset.edge = open ? 'open' : 'closed';
}

/**
 * 开发者模式：默认关。网址加 ?dev=1 打开（会记住），?dev=0 关掉。
 * 打开后才会在菜单里看到 boot / walkthrough / demo-bank 这些自测页。
 */
const DEV_KEY = 'tiku.dev';

/** 学生只该看到这几个页面（其余是老师/管理员的东西） */
// assignment 是老师布置的作业（学生做/交/看分数），学生必须能进；student 是自己选卷练。
export const STUDENT_SCREENS = new Set(['student-home', 'student-dashboard', 'student', 'assignment', 'drill', 'knowledge']);

/** 自动进专注模式的页面：校对、电子黑板 */
const FOCUS_SCREENS = new Set(['proof', 'board']);
let focusSuppressed = false;

/** 只有学生能看的页面（老师/管理员菜单里隐藏） */
const STUDENT_ONLY = new Set(['student-home', 'student-dashboard', 'student', 'drill']);

/** 这些页面收进「设置」单页，不再单独占侧栏 */
// 题库盘点已内嵌进设置页折叠区，不再单独占侧栏；保留屏幕注册，旧链接仍可达。
const SETTINGS_CHILD = new Set(['usage', 'backup', 'storage', 'trash', 'pwa', 'bank-inventory']);

/**
 * 菜单分组：meta 里的 group 保留给旧测试/文档，实际显示用这张表。
 * 第一步只改导航，不改页面功能。
 */
const NAV_GROUP = {
  workbench: '工作', import: '工作', proof: '工作', acceptance: '工作', bank: '工作', compose: '工作',
  'bank-inventory': '工作', knowledge: '工作',
  paper: '上课', board: '上课', lecture: '上课', textbook: '上课',
  classes: '班级', assignment: '班级', analytics: '班级',
  'student-home': '学习', 'student-dashboard': '学习', student: '学习', drill: '学习',
  settings: '系统', cloud: '设置', usage: '设置', backup: '设置', storage: '设置',
  trash: '设置', pwa: '设置',
  boot: '开发', walkthrough: '开发',
  'demo-bank': '开发',
};

/** 分组顺序按老师的真实工作流，不按技术模块 */
const GROUP_ORDER = ['工作', '上课', '班级', '学习', '系统', '开发', '其他'];
/** 紧凑栏图标：符号 + 右侧全名，第一眼一眼认；不拿文字当图标。 */
const NAV_ICON = {
  workbench: '⌂', import: '＋', proof: '✓', acceptance: '⇥', bank: '▤', compose: '▦',
  board: '▣', lecture: '≡', textbook: '▢', classes: '◇', assignment: '✎',
  analytics: '▥', settings: '⚙', usage: '¥', backup: '⇩', storage: '▤',
  trash: '♻', pwa: '⊞', knowledge: '◈', paper: '▧',
};
/** 同组内按工作流排序；不在表里的排最后 */
const NAV_ORDER = ['workbench', 'import', 'proof', 'acceptance', 'bank', 'compose', 'paper', 'board', 'lecture', 'textbook', 'classes', 'assignment', 'analytics', 'settings'];

/**
 * 某个屏幕在菜单里要不要显示（纯函数，方便测试）
 * @param {object} meta 屏幕 meta
 * @param {boolean} dev 开发者模式
 * @param {string} role admin | teacher | student | null（未登录）
 * @param {string} edition cloud | lite（单机版裁掉云端屏幕；显式传参便于纯函数测试）
 */
export function navVisible(meta, dev = false, role = null, edition = EDITION) {
  if (!meta) return false;
  if (meta.devOnly && !dev) return false;
  if (edition === 'lite' && meta.id === 'login') return false;

  if (role === 'student') return STUDENT_SCREENS.has(meta.id);

  if (role === 'teacher' || role === 'admin') {
    if (meta.id === 'login') return false;
    if (STUDENT_ONLY.has(meta.id)) return false;
    if (SETTINGS_CHILD.has(meta.id)) return false;
    return true;
  }

  // 未登录：只留登录
  return meta.id === 'login';
}

export function devMode() {
  try {
    const q = new URLSearchParams(location.search);
    if (q.has('dev')) {
      const on = q.get('dev') !== '0';
      localStorage.setItem(DEV_KEY, on ? '1' : '0');
      return on;
    }
    return localStorage.getItem(DEV_KEY) === '1';
  } catch { return false; }
}

/** 注册一个屏幕。screen: { id, title, group, icon?, badge?, render(el, ctx) } */
export function registerScreen(screen) {
  screens.set(screen.id, screen);
}

/**
 * 切屏。写 URL hash，支持刷新保持、浏览器后退与深链。
 * 权限以 auth.session() 为准：改地址栏不能越过角色边界。
 */
export async function goScreen(screenId, ctx = {}, opts = {}) {
  const screen = screens.get(screenId);
  if (!screen) {
    toast(`没有这个屏幕：${screenId}`);
    return;
  }

  let session = null;
  try { session = await auth.session(); } catch { session = null; }
  const role = session?.role ?? null;
  if (!role && screenId !== 'login') {
    // 未登录被挡回登录页时记住原目标，登录成功后回跳（深链不白点）
    storePending(screenId);
    return goScreen('login', {}, { fromHistory: true });
  }
  if (role === 'student' && !STUDENT_SCREENS.has(screenId)) return goScreen('student-home', {}, { fromHistory: true });
  if (role && role !== 'student' && STUDENT_ONLY.has(screenId)) return goScreen('bank', {}, { fromHistory: true });

  const token = ++navSeq;
  const changed = current !== screenId;
  current = screenId;
  if (changed) focusSuppressed = false;
  applyFocus(Boolean(prefs.autoFocus && !focusSuppressed && FOCUS_SCREENS.has(screenId)));
  closeAutoSideSoon();
  if (!opts.fromHistory && typeof history !== 'undefined' && typeof location !== 'undefined') {
    try {
      if (location.hash.slice(1) !== screenId) history.pushState({ screen: screenId, ctx }, '', '#' + screenId);
    } catch { /* 嵌入环境可能禁用 pushState，不影响使用 */ }
  }
  paintQuickActive();
  contentEl.innerHTML = '';
  paintNav();
  setEdge(false);
  // 手机：选完自动收起抽屉
  if (typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches) {
    prefs.drawer = false;
    applyPrefs();
  }
  await screen.render(contentEl, ctx);
  if (token !== navSeq) return;   // 快速连点时，已被更新的导航覆盖
  document.title = `${screen.title} · ${TERM.product}`;
  await refreshUserBar();
  await refreshQuick();
}

/** 浏览器后退 / 前进：从历史里恢复页面；空 hash 时界面也要跟着回落 */
export function startHistory() {
  if (typeof window === 'undefined') return;
  window.addEventListener('popstate', async (e) => {
    const hash = typeof location !== 'undefined' ? location.hash.slice(1) : '';
    const s = await auth.session().catch(() => null);
    const role = s?.role ?? currentRole ?? null;
    const id = pickPopstate({ stateScreen: e.state?.screen || '', hash, role });
    if (!hash) {
      // 地址栏已经没有 hash 了，补一条等价记录，避免界面与地址栏长期不一致
      try { history.replaceState({ screen: id }, '', '#' + id); } catch { /* 嵌入环境可能禁用 */ }
    }
    goScreen(id, e.state?.ctx ?? {}, { fromHistory: true });
  });
}

/** 启动落地页：URL hash 优先，其次登录前记住的深链，最后按角色 */
export async function initialScreen() {
  const hash = typeof location !== 'undefined' ? location.hash.slice(1) : '';
  const s = await auth.session().catch(() => null);
  const fallback = !s ? 'login' : s.role === 'student' ? 'student-home' : 'workbench';
  const r = pickLanding({ session: s, hash, pending: readPending(), screenIds: [...screens.keys()] });
  if (r.remember) storePending(r.remember);
  if (r.consumePending) clearPending();
  if (s?.role === 'student' && !STUDENT_SCREENS.has(r.screen)) return fallback;
  return r.screen || fallback;
}

/** 登录成功后：优先回到登录前想去的页面，否则按角色落默认页 */
export async function goAfterLogin() {
  const s = await auth.session().catch(() => null);
  const r = pickLanding({ session: s, hash: '', pending: readPending(), screenIds: [...screens.keys()] });
  if (r.consumePending) clearPending();
  if (s?.role === 'student' && !STUDENT_SCREENS.has(r.screen)) {
    return goScreen('student-home');
  }
  return goScreen(r.screen || (!s ? 'login' : s.role === 'student' ? 'student-home' : 'workbench'));
}

/**
 * 顶部提示条。**只在必要时用**：
 *   ① 出错/失败  ② 有代价或结果不直观的动作（导入、扣点、AI 调用）  ③ 东西"消失"了要解释（进回收站）
 * 不要用于：切换开关、保存成功、页面已经明显变化的情况——那属于噪音。
 * 同一句话 1.5 秒内只弹一次；最多同时 3 条。
 */
export function toast(message, ms = 2600) {
  // 兜底汉化：调用方常把 err.message 直接塞进来，这里再拦一道，英文技术报错不露给老师。
  message = humanError(message);
  let wrap = document.querySelector('.toast-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'toast-wrap';
    document.body.appendChild(wrap);
  }
  const now = Date.now();
  if (wrap.dataset.last === message && now - Number(wrap.dataset.lastAt || 0) < 1500) return;
  wrap.dataset.last = message;
  wrap.dataset.lastAt = String(now);

  while (wrap.children.length >= 3) wrap.firstElementChild.remove();

  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = message;
  wrap.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

/**
 * 带按钮的提示：用来做"撤销"这类操作。
 * @param {string} message
 * @param {Array<{label:string, onClick:()=>void, primary?:boolean}>} actions
 * @param {number} ms
 */
export function toastAction(message, actions = [], ms = 6000) {
  let wrap = document.querySelector('.toast-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'toast-wrap';
    document.body.appendChild(wrap);
  }
  const t = document.createElement('div');
  t.className = 'toast';
  const text = document.createElement('span');
  text.textContent = message;
  t.appendChild(text);

  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'btn btn-xs' + (a.primary ? ' btn-primary' : '');
    b.style.marginLeft = '8px';
    b.textContent = a.label;
    b.addEventListener('click', () => { t.remove(); a.onClick?.(); });
    t.appendChild(b);
  }

  wrap.appendChild(t);
  const timer = setTimeout(() => t.remove(), ms);
  t.addEventListener('click', (e) => { if (e.target === t) { clearTimeout(timer); t.remove(); } });
  return t;
}

/** 切换侧栏（open/closed）。手机上则是开合抽屉。 */
export function toggleRail() {
  const mobile = window.matchMedia('(max-width: 900px)').matches;
  if (mobile) {
    prefs.drawer = !prefs.drawer;
    applyPrefs();
    return;
  }
  if (prefs.autoSide) {
    appEl?.querySelector('.side')?.classList.toggle('auto-open');
    return;
  }
  prefs.rail = prefs.rail === 'open' ? 'closed' : 'open';
  savePrefs();
  applyPrefs();
}

/**
 * 全屏：只留内容区。
 * 进入：点顶栏 ⛶（同时尽力请求浏览器原生全屏，失败就算了）
 * 退出：Esc / 右上角按钮 / 浏览器退出原生全屏
 * 全屏时把鼠标移到最左侧，菜单会滑出来。
 */
export function toggleImmersive(force) {
  const next = typeof force === 'boolean' ? force : !prefs.immersive;
  prefs.immersive = next;
  applyPrefs();

  if (next) {
    setEdge(false);
    // 原生全屏只是锦上添花：投影时少一条浏览器地址栏
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    setEdge(false);
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }
}

/** 内容宽度：舒适 / 全宽 */
export function toggleWidth() {
  prefs.width = prefs.width === 'comfort' ? 'wide' : 'comfort';
  savePrefs();
  applyPrefs();
}

/** 投影模式：字号放大一档 */
export function toggleProjection() {
  prefs.projection = !prefs.projection;
  savePrefs();
  applyPrefs();
}

function applyFocus(on) {
  if (!appEl) return;
  appEl.dataset.focus = on ? 'on' : 'off';
}

function closeAutoSideSoon() {
  appEl?.querySelector('.side')?.classList.remove('auto-open');
}

/** 设置页读取：侧栏自动隐藏 / 专注模式 */
export function sidebarPrefs() {
  return { autoSide: prefs.autoSide, autoFocus: prefs.autoFocus, rail: prefs.rail };
}

/** 设置页：自动隐藏侧栏（桌面端鼠标靠左弹出） */
export function setAutoSide(on) {
  prefs.autoSide = Boolean(on);
  savePrefs();
  applyPrefs();
  if (!prefs.autoSide) closeAutoSideSoon();
}

/** 设置页：校对/黑板自动进专注模式 */
export function setAutoFocus(on) {
  prefs.autoFocus = Boolean(on);
  savePrefs();
  applyFocus(prefs.autoFocus && FOCUS_SCREENS.has(current));
}

// 录题 / 待校对已回到侧栏；多设备同步、试卷分享等仍从设置页进入
const HIDDEN_NAV = new Set(['sync', 'share', 'answer-fill', 'assistant', 'bank-inventory', 'knowledge', 'cloud', 'storage', 'trash', 'pwa', 'paper-archive', 'real-lab']);

function paintQuickActive() {
  const map = { 'quick-import': 'import', 'quick-proof': 'proof', 'quick-compose': 'compose', 'quick-board': 'board' };
  for (const [btnId, screenId] of Object.entries(map)) {
    const b = rootEl?.querySelector?.('[data-btn="' + btnId + '"]');
    if (!b) continue;
    const on = current === screenId;
    b.classList.remove('active');
    b.classList.toggle('btn-primary', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

function paintNav() {
  const navHost = document.querySelector('[data-nav]');
  if (!navHost) return;
  navHost.innerHTML = '';
  const groups = new Map();
  const dev = devMode();
  for (const s of screens.values()) {
    if (!navVisible(s, dev, currentRole)) continue;
    if (HIDDEN_NAV.has(s.id) && currentRole !== 'student') continue;   // 低频入口收进设置/页面内；学生端保留知识等入口
    const g = NAV_GROUP[s.id] ?? s.group ?? '其他';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(s);
  }
  const ordered = [...groups.entries()].sort((a, b) => {
    const ia = GROUP_ORDER.indexOf(a[0]);
    const ib = GROUP_ORDER.indexOf(b[0]);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  for (const [group, list] of ordered) {
    const g = document.createElement('div');
    g.className = 'nav-group';
    g.textContent = group;
    navHost.appendChild(g);
    list.sort((a, b) => {
      const ia = NAV_ORDER.indexOf(a.id); const ib = NAV_ORDER.indexOf(b.id);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    for (const s of list) {
      const a = document.createElement('a');
      a.className = 'nav';
      a.href = '#';
      a.dataset.screen = s.id;

      const labelText = currentRole === 'student' && s.studentTitle ? s.studentTitle : s.title;
      const ico = document.createElement('span');
      ico.className = 'nav-ico';
      ico.textContent = s.icon ?? NAV_ICON[s.id] ?? labelText.slice(0, 1);

      const label = document.createElement('span');
      label.className = 'nav-label';
      label.textContent = labelText;

      a.append(ico, label);

      // 侧栏只留导航文字；待办数量在顶栏和页面内显示，避免每个入口都挂小字。

      // 收起时的悬浮提示
      const tip = document.createElement('span');
      tip.className = 'nav-tip';
      tip.textContent = labelText;
      a.appendChild(tip);

      if (s.id === current) a.setAttribute('aria-current', 'page');
      a.addEventListener('click', (e) => {
        e.preventDefault();
        goScreen(s.id);
      });
      navHost.appendChild(a);
    }
  }
}

/** 挂载外壳 */
export async function mount(el) {
  rootEl = el;
  loadPrefs();

  rootEl.innerHTML = `
    <div class="app" data-rail="open" data-width="comfort" data-immersive="off" data-drawer="closed">
      <div class="brandbar">
        <div class="brand-mark">提</div>
        <div style="min-width:0">
          <div class="brand-name">${TERM.product}</div>
          <div class="brand-sub">${TERM.productSub}</div>
        </div>
      </div>

      <div class="topbar">
        <div class="row" style="gap:8px">
          <button class="btn btn-icon burger" data-btn="burger" title="菜单">☰</button>
          <span class="badge desktop-only" data-conn title="题库存在本机，断网也能录题">本机可用</span>
          <span class="badge desktop-only" data-build title="构建版本">v${BUILD.id}</span>
        </div>
        <div class="row" style="gap:8px">
          <button class="btn desktop-only" data-btn="quick-import" title="录题">＋ ${TERM.record}</button>
          <button class="btn desktop-only" data-btn="quick-proof" title="待校对">${TERM.pendingProof} <span class="quick-count" data-quick-count>0</span></button>
          <span class="qcart-slot desktop-only" data-qcart-slot></span>
          <button class="btn" data-btn="user" data-user-name aria-haspopup="menu" aria-expanded="false">未登录</button>
          <details class="top-more">
            <summary class="btn btn-icon" title="更多" aria-label="更多">⋯</summary>
            <div class="top-more-menu">
              <button class="btn btn-xs" data-btn="rail">收起/展开侧栏</button>
              <button class="btn btn-xs" data-btn="width">内容宽度：舒适/全宽</button>
              <button class="btn btn-xs" data-btn="proj">投影模式（放大字号）</button>
              <button class="btn btn-xs" data-btn="immersive">全屏（Esc 退出）</button>
            </div>
          </details>
        </div>
      </div>

      <aside class="side"><nav data-nav></nav></aside>
      <div class="scrim" data-btn="scrim"></div>
      <main class="content"><div class="content-inner" data-content></div></main>
      <nav class="mobile-quick" data-mobile-quick></nav>
      <div class="side-edge" data-side-edge title="鼠标移到这里打开侧栏"></div>
    </div>
    <div class="edge-zone" data-edge-zone title="鼠标移到这里打开菜单"></div>
    <button class="focus-exit" data-focus-exit>显示菜单</button>
    <button class="immersive-exit" data-btn="exit">退出全屏（Esc）</button>`;

  appEl = rootEl.querySelector('.app');
  contentEl = rootEl.querySelector('[data-content]');

  // 自动隐藏侧栏：鼠标靠左边缘滑出，移开 500ms 收回；专注模式只用「显示菜单」退出。
  const autoSideEl = rootEl.querySelector('.side');
  const sideEdge = rootEl.querySelector('[data-side-edge]');
  let sideHideTimer = null;
  const openAutoSide = () => {
    if (!prefs.autoSide) return;
    clearTimeout(sideHideTimer);
    autoSideEl?.classList.add('auto-open');
  };
  const hideAutoSide = () => {
    if (!prefs.autoSide) return;
    clearTimeout(sideHideTimer);
    sideHideTimer = setTimeout(() => autoSideEl?.classList.remove('auto-open'), 500);
  };
  sideEdge?.addEventListener('mouseenter', openAutoSide);
  autoSideEl?.addEventListener('mouseenter', () => clearTimeout(sideHideTimer));
  autoSideEl?.addEventListener('mouseleave', hideAutoSide);
  rootEl.querySelector('[data-focus-exit]')?.addEventListener('click', () => {
    focusSuppressed = true;
    applyFocus(false);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && appEl.dataset.focus === 'on') {
      focusSuppressed = true;
      applyFocus(false);
    }
  });

  rootEl.querySelectorAll('.top-more-menu .btn').forEach((b) => b.addEventListener('click', () => {
    rootEl.querySelector('.top-more')?.removeAttribute('open');
  }));

  // 普通按钮：点过之后保持实心蓝，同一组里点另一个才切换
  rootEl.addEventListener('click', (e) => {
    const b = e.target.closest('.btn');
    if (!b || !rootEl.contains(b)) return;
    if (String(b.dataset.btn || '').startsWith('quick-')) return;
    const group = b.parentElement;
    if (group) group.querySelectorAll(':scope > .btn.active').forEach((x) => { if (x !== b) x.classList.remove('active'); });
    b.classList.add('active');
  });

  // 所有按钮统一用事件委托：只有带 data-btn 的元素才响应。
  // 绝不能对 [data-rail] 这类“状态属性”去 querySelector —— 容器自己就带这个属性，
  // 会把点击绑到整页上（曾经因此出现“点空白就进全屏”）。
  /** 右上角账号菜单：个人信息 / 切换账号 / 退出（不再跳回登录表单） */
  async function showUserMenu(anchor) {
    const old = document.querySelector('[data-user-menu]');
    if (old) { old.remove(); anchor?.setAttribute('aria-expanded', 'false'); return; }
    const menu = document.createElement('div');
    menu.setAttribute('data-user-menu', '1');
    menu.setAttribute('role', 'menu');
    menu.style.cssText = 'position:fixed;right:14px;top:54px;z-index:60;background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(16,24,40,.14);padding:6px;min-width:168px;display:grid;gap:2px';
    // 用当前会话判身份，不依赖闭包里的 currentRole（切身份后可能还没重绘）
    const liveRole = (await auth.session())?.role ?? null;
    const items = IS_LITE
      ? [
          // 单机版没有账号：老师态去登录页切学生，学生态一键回本机老师。静默切换，不弹 toast。
          ['个人信息', () => goScreen('settings')],
          liveRole === 'student'
            ? ['切回本机老师', async () => { auth.exitLocalStudent(); await goScreen('bank'); }]
            : ['切到学生', async () => { await auth.logout(); await goScreen('login'); }],
        ]
      : [
          ['个人信息', () => goScreen('settings')],
          ['切换账号', async () => { await auth.logout(); await goScreen('login'); }],
          ['退出登录', async () => { await auth.logout(); await goScreen('login'); toast('已退出登录'); }],
        ];
    for (const [label, fn] of items) {
      const b = document.createElement('button');
      b.className = 'btn btn-xs';
      b.style.cssText = 'justify-content:flex-start;width:100%';
      b.textContent = label;
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', () => { menu.remove(); anchor?.setAttribute('aria-expanded', 'false'); fn(); });
      menu.appendChild(b);
    }
    document.body.appendChild(menu);
    anchor?.setAttribute('aria-expanded', 'true');
    const close = (ev) => {
      if (menu.contains(ev.target) || anchor?.contains(ev.target)) return;
      menu.remove();
      anchor?.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', close);
    };
    setTimeout(() => document.addEventListener('click', close), 0);
  }

  const ACTIONS = {
    burger: toggleRail,
    rail: toggleRail,
    width: toggleWidth,
    proj: toggleProjection,
    immersive: () => toggleImmersive(),
    exit: () => toggleImmersive(false),
    scrim: () => { prefs.drawer = false; closeAutoSideSoon(); applyPrefs(); },
    'quick-import': () => goScreen('import'),
    'quick-proof': () => goScreen('proof'),
    'quick-compose': () => goScreen('compose'),
    'quick-board': () => goScreen('board'),
    login: () => goScreen('login'),
    logout: async () => {
      await auth.logout();
      await goScreen('login');
      toast('已退出登录');
    },
    user: () => showUserMenu(rootEl.querySelector('[data-user-name]')),
  };

  rootEl.addEventListener('click', (e) => {
    const mb = e.target.closest('[data-mobile]');
    if (mb) {
      e.preventDefault();
      if (mb.dataset.mobile === '__more__') toggleRail();   // 小屏兜底：打开完整侧栏
      else goScreen(mb.dataset.mobile);
      return;
    }
    const btn = e.target.closest('[data-btn]');
    if (!btn || !rootEl.contains(btn)) return;
    const fn = ACTIONS[btn.dataset.btn];
    if (!fn) return;
    e.preventDefault();
    fn();
  });

  /** 顶栏右上角：显示当前是谁；已登录时可一键退出 */
  const refreshUserBarLocal = async () => {
    const btn = rootEl.querySelector('[data-user-name]');
    if (!btn) return;
    let s = null;
    try { s = await auth.session(); } catch { s = null; }
    if (s) {
      if (currentRole !== s.role) { currentRole = s.role; paintNav(); }
      btn.textContent = s.user.name;
      btn.dataset.btn = 'user';
      btn.title = `已登录：${s.user.name}（点这里管理账号）`;
    } else {
      if (currentRole !== null) { currentRole = null; paintNav(); }
      btn.textContent = '未登录';
      btn.dataset.btn = 'user';
      btn.title = '点这里登录';
    }
  };
  refreshUserBar = refreshUserBarLocal;
  await refreshUserBarLocal();

  /** 顶部快捷：老师/管理员才显示；待校对数字实时更新 */
  const refreshQuickLocal = async () => {
    // 顶栏只留一个主行动 + 一个待办计数；组卷/上课交给侧栏
    const names = ['quick-import', 'quick-proof'];
    let s = null;
    try { s = await auth.session(); } catch { s = null; }
    const show = Boolean(s && s.role !== 'student');
    for (const n of names) {
      const b = rootEl.querySelector(`[data-btn="${n}"]`);
      if (b) b.hidden = !show;
    }
    // 选题篮入口紧跟「待校对」：同样只对老师/管理员显示。
    // 小屏下顶栏插槽被 .desktop-only 收起，题库页里的「查看选题篮」按钮仍可打开同一份面板。
    const slot = rootEl.querySelector('[data-qcart-slot]');
    if (slot) slot.hidden = !show;

    const mq = rootEl.querySelector('[data-mobile-quick]');
    if (mq) {
      if (!s) mq.innerHTML = '';
      else if (s.role === 'student') {
        mq.innerHTML = [
          ['student-home', '学习'], ['student-dashboard', '学情'], ['assignment', '作业'], ['drill', '刷题'], ['knowledge', '知识'],
        ].map(([id, label]) => `<button data-mobile="${id}" ${current === id ? 'aria-current="page"' : ''}>${label}</button>`).join('');
      } else {
        // 手机端 5 栏：工作台 / 题库 / 录题 / 组卷 / 更多；拍照录题在录题页第一屏。
        mq.innerHTML = [
          ['workbench', '工作台'], ['bank', '题库'], ['import', TERM.record], ['compose', '组卷'], ['__more__', '更多'],
        ].map(([id, label]) => `<button data-mobile="${id}" ${current === id ? 'aria-current="page"' : ''}>${label}</button>`).join('');
      }
    }

    const count = rootEl.querySelector('[data-quick-count]');
    if (!count) return;
    if (!show) { count.hidden = true; return; }
    // 待校对数量常显：0 也显示，别让老师猜是「没加载出来」还是「没有待办」。
    try {
      const proof = await import('../proof/index.js');
      const st = await proof.stats();
      const n = Number(st.pending ?? 0);
      count.textContent = String(n);
      count.hidden = false;
      const btn = rootEl.querySelector('[data-btn="quick-proof"]');
      if (btn) btn.title = `待校对 ${n} 题`;
    } catch {
      count.textContent = '—';
      count.hidden = false;
    }
  };
  refreshQuick = refreshQuickLocal;
  await refreshQuickLocal();

  // 全屏时：鼠标移到最左侧 → 菜单滑出；移开 → 收回
  const edgeZone = rootEl.querySelector('[data-edge-zone]');
  const sideEl = rootEl.querySelector('.side');
  edgeZone.addEventListener('mouseenter', () => setEdge(true));
  edgeZone.addEventListener('click', () => setEdge(true));   // 触屏没有 hover，点一下也能开
  edgeZone.addEventListener('mouseleave', () => {
    setTimeout(() => { if (!sideEl.matches(':hover')) setEdge(false); }, 260);
  });
  sideEl.addEventListener('mouseleave', () => setEdge(false));

  // 浏览器原生全屏被 Esc / 系统退出时，同步状态
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && prefs.immersive) {
      prefs.immersive = false;
      applyPrefs();
      setEdge(false);
    }
  });

  // Ctrl+K 命令面板：搜页面名直达，比继续往侧栏加条目更划算
  function openPalette() {
    document.querySelector('[data-palette]')?.remove();
    const back = document.createElement('div');
    back.setAttribute('data-palette', '1');
    back.style.cssText = 'position:fixed;inset:0;background:rgba(16,24,40,.35);z-index:9995;display:flex;align-items:flex-start;justify-content:center;padding-top:12vh';
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:12px;padding:14px;width:min(520px,92vw);box-shadow:0 16px 40px rgba(0,0,0,.2)';
    box.innerHTML = `<input data-palette-input placeholder="搜页面，例如「录题」「待校对」" style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:9px;font:inherit">
      <div data-palette-list style="margin-top:10px;max-height:50vh;overflow:auto;display:grid;gap:2px"></div>
      <p class="hint" style="margin:8px 0 0">↑↓ 选择 · Enter 打开 · Esc 关闭</p>`;
    back.appendChild(box);
    const items = [...screens.values()]
      .filter((s) => navVisible(s, devMode(), currentRole) && s.id !== 'login')
      .map((s) => ({ id: s.id, title: s.title }));
    const input = box.querySelector('[data-palette-input]');
    const list = box.querySelector('[data-palette-list]');
    let active = 0;
    let found = [];
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
    const paint = () => {
      const q = String(input.value || '').trim().toLowerCase();
      found = items.filter((x) => !q || x.title.toLowerCase().includes(q) || x.id.includes(q));
      active = Math.min(active, Math.max(0, found.length - 1));
      list.innerHTML = found.length
        ? found.map((x, i) => `<button class="btn btn-xs" data-id="${x.id}" style="justify-content:flex-start;width:100%;${i === active ? 'background:var(--brand-soft)' : ''}">${x.title}</button>`).join('')
        : '<p class="hint">没找到这个页面</p>';
      list.querySelectorAll('[data-id]').forEach((b) => b.addEventListener('click', () => { close(); goScreen(b.dataset.id); }));
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, found.length - 1); paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); paint(); }
      else if (e.key === 'Enter') { e.preventDefault(); const t = found[active]; if (t) { close(); goScreen(t.id); } }
    };
    input.addEventListener('input', () => { active = 0; paint(); });
    paint();
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
    document.body.appendChild(back);
    input.focus();
  }

  // 快捷键：Esc 退出全屏 / 关抽屉；Ctrl+B 收起侧栏；Ctrl+K 找页面
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (prefs.drawer) { prefs.drawer = false; applyPrefs(); return; }
      if (prefs.immersive) toggleImmersive(false);
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleRail();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openPalette();
    }
  });

  /* 连接状态：本机可用 / 已同步 / 同步离线 / 需要重新登录。
     探活必须打需要鉴权的 /api/me：/health 免鉴权，token 过期仍返回 200，
     会画出「已同步」的假象。401 由 cloud-client 集中清凭据并广播。 */
  const conn = rootEl.querySelector('[data-conn]');
  const paintConn = (text, tone, title) => {
    if (!conn) return;
    conn.textContent = text;
    conn.className = 'badge' + (tone ? ' ' + tone : '');
    conn.title = title || '';
  };
  let lastProbe = 0;
  let reloginToastAt = 0;
  const probeSync = async (force = false) => {
    if (!conn) return;
    if (!navigator.onLine) { paintConn(MSG.offlineLocal, '', '断网也能录题，联网后自动补传'); return; }
    let mod = null;
    let cfg = {};
    try {
      mod = await import('../cloud-client/index.js');
      cfg = mod.state?.() || {};
    } catch { paintConn(MSG.offlineLocal, '', ''); return; }
    if (cfg.authExpired) { paintConn(MSG.relogin, 'warn', MSG.reloginHint); return; }
    if (!cfg.token) { paintConn(MSG.offlineLocal, '', '题库存在本机，断网也能录题；连接云端后会显示同步状态'); return; }
    if (!force && Date.now() - lastProbe < 60 * 1000) return;
    lastProbe = Date.now();
    try {
      await mod.raw('/api/me', { timeout: 3000 });
      paintConn(MSG.synced, 'ok', '云端已连接，改动会自动同步');
    } catch (e) {
      if (e?.status === 401) paintConn(MSG.relogin, 'warn', MSG.reloginHint);
      else paintConn(MSG.syncOffline, 'warn', MSG.syncOfflineHint);
    }
  };
  probeSync(true);
  window.addEventListener('online', () => probeSync(true));
  window.addEventListener('offline', () => probeSync(true));
  window.addEventListener('focus', () => probeSync());
  setInterval(() => probeSync(), 5 * 60 * 1000);
  window.addEventListener(CLOUD_AUTH_EXPIRED, () => {
    paintConn(MSG.relogin, 'warn', MSG.reloginHint);
    if (Date.now() - reloginToastAt < 5000) return;   // 并发 401 只提醒一次
    reloginToastAt = Date.now();
    toastAction(MSG.reloginToast, [{ label: MSG.reloginAction, primary: true, onClick: () => goScreen('cloud') }], 10000);
  });
  window.addEventListener(CLOUD_AUTH_RESTORED, () => probeSync(true));
  // 另一标签页登录/退出/切换账号后，立即刷新当前标签页的身份和页面数据。
  // goScreen 会重新读取共享会话；不允许旧角色页面继续展示之前缓存的内容。
  window.addEventListener(AUTH_SESSION_CHANGED, async () => {
    try {
      const session = await auth.session();
      if (!session) return goScreen('login', {}, { fromHistory: true });
      const target = current && current !== 'login'
        ? current
        : (session.role === 'student' ? 'student-home' : 'workbench');
      await goScreen(target, {}, { fromHistory: true });
    } catch {
      await goScreen('login', {}, { fromHistory: true });
    }
  });

  startHistory();

  // 第一次用图标栏的人容易懵：只提示一次，给「展开」按钮，不反复打扰。
  try {
    if (!localStorage.getItem('tiku.ui.railHint.v1')
      && window.matchMedia('(min-width: 901px)').matches
      && !prefs.autoSide) {
      setTimeout(() => {
        if (current === 'login' || !appEl?.isConnected) return;
        localStorage.setItem('tiku.ui.railHint.v1', '1');
        toastAction('侧栏已收成紧凑栏：图标和名称都在；点 ☰ 展开全宽，设置 → 界面可改成自动隐藏。', [
          { label: '展开全宽', primary: true, onClick: () => { prefs.rail = 'open'; savePrefs(); applyPrefs(); } },
          { label: '知道了' },
        ], 12000);
      }, 900);
    }
  } catch { /* 隐私模式不影响使用 */ }
  applyPrefs();
}

export function describe() {
  return { id, label, batch, implemented: true };
}
