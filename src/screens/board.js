// 电子黑板：无限画布，写字/高亮/橡皮，可缩放平移，能导出 SVG
import { askPrompt } from '../ui/ask.js';
import { confirmAction, toastError } from '../ui/action.js';
import * as board from '../modules/board/index.js';
import * as notes from '../modules/board/notes.js';
import { questionCardHtml } from '../modules/board/lecture.js';
import * as paper from '../modules/paper/index.js';
import * as data from '../modules/data/index.js';
import * as renderMod from '../modules/render/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { createBoardSwitcher } from './board/switcher.js';
import { createBackground } from './board/background.js';
import { createLecture } from './board/lecture-panel.js';
import { LECTURE_MODE_CSS } from './board/lecture-mode.css.js';
import * as zoomit from '../modules/board/zoomit.js';
import { rasterizeQuestionCard } from '../modules/board/card-raster.js';

export const meta = { id: 'board', title: '电子黑板', group: '上课', badge: '能写字' };

const state = {
  boardId: null,
  boardTitle: '',
  strokes: [],
  view: { x: 0, y: 0, scale: 1 },
  tool: 'pen',
  color: board.COLORS[0],
  width: 3,
  drawing: null,
  erasing: false,
  dirty: false,
  saveTimer: null,
  bg: null,          // { dataUrl, width, height, name }
  bgImage: null,     // 已加载的 Image
  bgHtml: null,      // 网页内容底图（题目/试卷）
  history: [],   // 撤销栈：{type:'bg'}
  redo: [],      // 重做栈（只重做笔画）
  viewTimer: null,
  context: null,
  lecture: null,
  showAns: false,
  showSol: false,
  lectureMode: false,   // 讲课模式：收起工具栏、放大题号、底部悬浮条
  laserOn: false,       // 激光笔：跟着光标走，不落笔迹
  zoomBefore: null,     // 局部放大前的视口，点第二次还原
  lastPointer: null,    // 放大锚点：跟着鼠标那一点放大
};

let boardUiAbort = null;
export async function render(el, { boardId: initialBoardId } = {}) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  boardUiAbort?.abort();
  boardUiAbort = new AbortController();
  const uiSignal = boardUiAbort.signal;

  el.innerHTML = `
    <style data-lecture-mode-style>${LECTURE_MODE_CSS}</style>
    <div class="row board-head-row" style="margin-bottom:10px">
      <h1 class="h1" style="margin:0">电子黑板</h1>
      <span class="badge" data-board-name>黑板</span>
      <span class="badge" data-info>准备中</span>
      <span class="spacer"></span>
      <button class="btn" data-new>新开一块</button>
      <button class="btn" data-rename title="改当前黑板的名字">重命名</button>
      <button class="btn" data-switch title="找回之前那块黑板">切换黑板</button>
      <button class="btn" data-svg>导出图片</button>
      <button class="btn" data-lecture-mode title="投出去给学生看：收起工具栏、放大题号、底部一排顺手按钮">讲课模式</button>
      <button class="btn" data-full>全屏</button>
    </div>

    <div class="card" style="padding:0;overflow:hidden">
      <div class="row board-tools-row" style="padding:8px 10px;border-bottom:1px solid var(--line);gap:6px;flex-wrap:wrap">
        <button class="btn" data-tool="pen" style="padding:4px 10px">✏️ 笔</button>
        <button class="btn" data-tool="highlighter" style="padding:4px 10px">🖍 高亮</button>
        <button class="btn" data-tool="eraser" style="padding:4px 10px">🧽 橡皮</button>
        <button class="btn" data-tool="hand" title="抓手：拖动画布（也可以按住空格拖 / 触屏双指拖）" style="padding:4px 10px">🖐 抓手</button>
        <span style="width:1px;height:22px;background:var(--line)"></span>
        ${board.COLORS.map((c, i) => `<button class="btn" data-color="${c}" title="颜色 ${i + 1}"
           style="padding:2px 8px;border-color:${c};background:${c};width:26px;height:26px"></button>`).join('')}
        <span style="width:1px;height:22px;background:var(--line)"></span>
        <input type="range" min="1" max="20" value="3" data-brush-width style="width:110px">
        <span class="spacer"></span>
        <input type="file" accept="image/*" data-bgfile hidden>
        <button class="btn" data-addbg>加底图</button>
        <button class="btn" data-rmbg hidden>移除底图</button>
        <button class="btn" data-fit title="把所有笔迹 + 底图一次框进屏幕（丢哪儿了也能找回来）">全览</button>
        <button class="btn" data-zoom-out title="缩小">−</button>
        <span class="badge" data-zoom title="点一下回到 100%" style="cursor:pointer">100%</span>
        <button class="btn" data-zoom-in title="放大">+</button>
        <span style="width:1px;height:22px;background:var(--line)"></span>
        <button class="btn" data-undo>撤销</button>
        <button class="btn" data-redo title="重做（Ctrl+Shift+Z / Ctrl+Y）">重做</button>
        <button class="btn" data-clear>清空</button>
        <span style="width:1px;height:22px;background:var(--line)"></span>
        <button class="btn" data-zoom-toggle title="局部放大 2 倍（Ctrl+1）：以鼠标所在点为中心，再点一次还原">🔍 放大</button>
        <button class="btn" data-laser title="激光笔（Ctrl+2）：红点跟着光标走，不留下笔迹">🔴 激光笔</button>
        <button class="btn" data-capture title="把 Word / PDF / 网页窗口抓一帧铺到黑板（Ctrl+3）">📷 截屏到黑板</button>
      </div>
      <div data-lecture hidden></div>
      <div style="position:relative;background:#fff">
        <div data-bglayer style="position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;opacity:.95"></div>
        <canvas data-canvas data-tool="pen" style="position:relative;display:block;width:100%;height:calc(100vh - 240px);min-height:420px;touch-action:none;background:transparent"></canvas>
        <div data-laser-dot class="laser-dot" hidden></div>
      </div>
      <div data-lecture-panel class="board-lecture-panel" hidden></div>
    </div>

    <div data-lecture-fab class="lecture-fab" hidden>
      <span class="fab-no" data-fab-no>讲题</span>
      <button data-fab-prev title="上一题（←）">←</button>
      <button data-fab-next title="下一题（→）">→</button>
      <button data-fab-ans title="显示/隐藏答案（A）">答案</button>
      <button data-fab-sol title="显示/隐藏解析（S）">解析</button>
      <span class="sep"></span>
      <button data-fab-pen title="笔（1）">✎ 笔</button>
      <button data-fab-high title="荧光笔（2）">▨ 高亮</button>
      <button data-fab-erase title="橡皮（3）">◧ 橡皮</button>
      <button data-fab-laser title="激光笔（L）">🔴 激光</button>
      <button data-fab-zoom title="局部放大（Z）">🔍 放大</button>
      <button data-fab-undo title="撤销（Ctrl+Z）">↶ 撤销</button>
      <button data-fab-recall title="调出这道题以前写过的板书">📜 旧板书</button>
      <button data-fab-clearink title="只擦笔迹，题目留着">🧹 清笔迹</button>
      <span class="sep"></span>
      <button data-fab-full title="全屏（F）">⛶ 全屏</button>
      <button data-fab-exit class="exit" title="退出讲课模式（Esc）">退出讲课</button>
    </div>
    <p style="color:var(--ink-3);font-size:var(--f-xs);margin:8px 0 0">
      画布是无限大的：🖐 抓手拖、按住空格拖、触屏双指拖，都能挪到纸外面继续写；双指捏合或滚轮缩放（10%~800%）；方向键平移，Shift+方向键挪一大步。<b>找不到笔迹了就点「全览」</b>，它会把你写过的所有东西一起框回屏幕；点百分比回到 100%。笔迹自动保存，并按「哪张卷的哪道题」分别留档：换题不丢，下次讲这题还能调出来。
      <b>讲课模式</b>会把工具栏收起、题号放大，底部留一排按钮（← → 切题、A/S 答案与解析、F 全屏、Esc 退出）。
      <b>ZoomIt 式工具</b>：Ctrl+1 以鼠标为中心放大 2 倍（再按还原）、Ctrl+2 激光笔（红点跟着光标，不留笔迹）、Ctrl+3 把 Word/PDF/网页窗口抓一帧铺到黑板上圈画。抓屏只在本机做，不上传；受保护的窗口可能抓成黑帧，遇到就改按 Ctrl+V 贴截图。
    </p>`;

  const canvas = el.querySelector('[data-canvas]');
  const ctx = canvas.getContext('2d');
  const fab = el.querySelector('[data-lecture-fab]');
  const laserDot = el.querySelector('[data-laser-dot]');

  /* ---------- 尺寸 ---------- */
  const fit = () => {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  };
  window.addEventListener('resize', fit, { signal: uiSignal });

  /* ---------- 绘制 ---------- */
  function redraw() {
    const rect = canvas.getBoundingClientRect();
    ctx.save();
    if (state.bgHtml) {
      ctx.clearRect(0, 0, rect.width, rect.height);
    } else {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, rect.width, rect.height);
    }
    ctx.translate(state.view.x, state.view.y);
    ctx.scale(state.view.scale, state.view.scale);

    // 网格（让人有"无限画布"的感觉）
    const step = 40;
    const w = rect.width / state.view.scale;
    const skipGrid = Boolean(state.bgHtml);
    const h = rect.height / state.view.scale;
    const x0 = -state.view.x / state.view.scale;
    const y0 = -state.view.y / state.view.scale;
    ctx.strokeStyle = '#f1f3f5';
    ctx.lineWidth = 1 / state.view.scale;
    for (let x = Math.floor(x0 / step) * step; !skipGrid && x < x0 + w; x += step) {
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y0 + h); ctx.stroke();
    }
    for (let y = Math.floor(y0 / step) * step; !skipGrid && y < y0 + h; y += step) {
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + w, y); ctx.stroke();
    }

    if (state.bgImage && state.bgImage.complete && state.bg?.width) {
      ctx.drawImage(state.bgImage, 0, 0, state.bg.width, state.bg.height);
    }

    for (const s of state.strokes) drawStroke(s);
    if (state.drawing) drawStroke(state.drawing);
    ctx.restore();
    drawBgLayer();
  }

  function drawBgLayer() {
    const layer = el.querySelector('[data-bglayer]');
    if (!layer) return;
    // 备份恢复、旧版同步可能把未清洗的 HTML 直接写入 board 记录。
    // 每次真正插入页面前重新经过白名单清洗，不能只信任 setBackgroundHtml 写入入口。
    const safeBgHtml = state.bgHtml?.html ? board.normalizeBackgroundHtml(state.bgHtml) : null;
    if (!safeBgHtml) {
      layer.innerHTML = ''; layer.style.width = '0'; layer.dataset.mounted = '';
      return;
    }
    if (layer.dataset.mounted !== '1') {
      layer.innerHTML = `<div style="width:${safeBgHtml.width}px;height:${safeBgHtml.height}px;background:#fff;box-sizing:border-box;padding:32px">${safeBgHtml.html}</div>`;
      layer.dataset.mounted = '1';
    }
    layer.style.transform = `translate(${state.view.x}px, ${state.view.y}px) scale(${state.view.scale})`;
  }
  function drawStroke(s) {
    const pts = s.points ?? [];
    if (!pts.length) return;
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.tool === 'highlighter' ? Math.max(8, s.width * 3) : s.width;
    ctx.globalAlpha = s.tool === 'highlighter' ? 0.35 : 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (pts.length < 3) {
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    } else {
      // 中点二次曲线：参考 Excalidraw 的 freehand，笔画更顺、不抖。
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i += 1) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
    }
    if (pts.length === 1) ctx.lineTo(pts[0].x + 0.01, pts[0].y);
    ctx.stroke();
    ctx.restore();
  }

  /** 橡皮：删掉经过这个点的笔迹（半径按屏幕 20px 折算） */
  function eraseAtPoint(p) {
    const before = state.strokes.length;
    state.strokes = state.strokes.filter((s) => !board.hitStroke(s, p, 20 / state.view.scale));
    if (state.strokes.length !== before) updateInfo();
  }
  /* ---------- 保存（防抖 + 按题归档） ---------- */
  /** 笔迹同时写两处：当前黑板（现场）+ 按题归档（下次讲还能调出来）。 */
  async function persistStrokes() {
    if (!state.boardId) return;
    await board.replaceStrokes(state.boardId, state.strokes).catch(() => {});
    if (state.context?.questionId) {
      await notes.saveNote({ ...state.context, strokes: state.strokes }).catch(() => {});
    }
    updateInfo();
  }

  /** 立刻落盘：换题、切黑板、离开页面前都要调用，别让 600ms 防抖把板书丢了。 */
  async function flushSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    if (!state.dirty || !state.boardId) return;
    state.dirty = false;
    await persistStrokes();
  }

  function scheduleSave() {
    state.dirty = true;
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(async () => {
      if (!state.boardId || !state.dirty) return;
      state.dirty = false;
      await persistStrokes();
    }, 600);
  }

  const updateInfo = () => {
    el.querySelector('[data-info]').textContent =
      `${state.strokes.length} 笔${state.context?.questionId ? ' · 板书已按题保存' : ''}`;
    el.querySelector('[data-zoom]').textContent = `${Math.round(state.view.scale * 100)}%`;
    syncFab();
  };

  /* ---------- 指针事件：笔 / 抓手 / 双指 ---------- */
  const ptOf = (e) => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  let panning = null;               // 单指/抓手拖动：{ start, view }
  let pinch = null;                 // 双指：{ dist, center, view }
  const pointers = new Map();       // pointerId -> 屏幕坐标

  const scheduleViewSave = () => {
    clearTimeout(state.viewTimer);
    state.viewTimer = setTimeout(() => { board.setView(state.boardId, state.view).catch(() => {}); }, 500);
  };

  const twoFinger = () => {
    const [a, b] = [...pointers.values()];
    return {
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  };

  /** 以 pt（屏幕坐标）为中心缩放；不传 pt 就用画布中心 */
  function zoomAt(factor, pt = null) {
    const rect = canvas.getBoundingClientRect();
    const center = pt ?? { x: rect.width / 2, y: rect.height / 2 };
    const before = board.toCanvas(center, state.view);
    const next = board.clampScale(state.view.scale * factor);
    if (next === state.view.scale) return;   // 已经到头了，别白刷一遍
    state.view.scale = next;
    // 缩放锚定在光标那一点：手指/鼠标底下的内容不会跑
    state.view.x = center.x - before.x * next;
    state.view.y = center.y - before.y * next;
    redraw();
    updateInfo();
    scheduleViewSave();
  }

  /* ---------- 讲课模式 + ZoomIt 式工具 ----------
   * 浏览器做不到"在任意软件上全局画"，所以 ZoomIt 在本 PWA 里转成三步：
   * 抓窗口 → 铺成底图 → 在黑板上圈画（局部放大 / 激光笔 / 快捷键）。
   */
  function syncFab() {
    if (!fab) return;
    const l = state.lecture;
    const no = fab.querySelector('[data-fab-no]');
    if (no) no.textContent = l?.items?.length
      ? `第 ${l.index + 1}/${l.items.length} 题`
      : (l?.q?.no ? `第 ${l.q.no} 题` : '板书');
    const mark = (sel, on) => fab.querySelector(sel)?.classList.toggle('on', Boolean(on));
    mark('[data-fab-laser]', state.laserOn);
    mark('[data-fab-zoom]', Boolean(state.zoomBefore));
  }

  function setLectureMode(on) {
    state.lectureMode = Boolean(on);
    el.dataset.lectureMode = state.lectureMode ? 'on' : '';
    if (fab) fab.hidden = !state.lectureMode;
    const btn = el.querySelector('[data-lecture-mode]');
    if (btn) btn.textContent = state.lectureMode ? '退出讲课' : '讲课模式';
    if (!state.lectureMode) setLaser(false);
    syncFab();
    redraw();
    toast(state.lectureMode ? '讲课模式：底部一排按钮，按 F 全屏、Esc 退出' : '已退出讲课模式');
  }

  function setLaser(on) {
    state.laserOn = Boolean(on);
    canvas.dataset.laser = state.laserOn ? 'on' : '';
    if (laserDot) laserDot.hidden = !state.laserOn;
    el.querySelector('[data-laser]')?.classList.toggle('on', state.laserOn);
    syncFab();
  }

  /** 以鼠标所在点为中心放大 2 倍，再点一次还原；ZoomIt 的 Ctrl+1 就是干这个。 */
  function toggleZoom() {
    if (state.zoomBefore) {
      state.view = { ...state.zoomBefore };
      state.zoomBefore = null;
      toast('已回到原来的比例');
    } else {
      const cur = state.view.scale;
      const next = zoomit.zoomTarget(cur);
      if (next === cur) { toast('已经放到最大了'); return; }
      state.zoomBefore = { ...state.view };
      zoomAt(next / cur, state.lastPointer);
      toast('局部放大 2 倍：再点一次还原');
    }
    redraw();
    updateInfo();
    syncFab();
    scheduleViewSave();
  }

  /** 把用户选中的窗口/屏幕抓一帧，铺到黑板当底图（本机完成，不上传）。 */
  async function captureScreen() {
    const btn = el.querySelector('[data-capture]');
    const old = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = '选窗口…'; }
    try {
      const frame = await zoomit.grabScreenFrame();
      if (!frame) return;
      await useBackground(frame);
      toast('窗口已铺到黑板，可以直接圈画');
    } catch (err) {
      const msg = String(err?.message || err);
      toast(err?.code === 'E_NO_CAPTURE' || /取消|denied|NotAllowed/i.test(msg)
        ? '已取消抓屏；也可以在别处截图后按 Ctrl+V 贴进来'
        : `抓屏失败：${msg.slice(0, 50)}`, 4200);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old; }
    }
  }

  /** 悬浮条复用讲题条上已有的按钮，逻辑只有一份，不会出现两个按钮行为不一致。 */
  function barClick(sel, fallback) {
    const target = el.querySelector(sel);
    if (target && !target.disabled) { target.click(); return; }
    // 切题按钮：从题库点「讲」进来只带一道题，没有题目清单可切。
    // 这时别说「先进入讲题」——人明明已经在讲题里，要说清真正原因，不然越点越懵。
    if (/\[data-(prev|next)\]/.test(sel)) {
      const total = state.lecture?.items?.length ?? 0;
      toast(total > 1
        ? '已经到第一题/最后一题了'
        : '这次只送来一道题；从「试卷讲评」点讲，才有上一题/下一题');
      return;
    }
    if (fallback) toast(fallback);
  }

  const setGrabbing = (on) => { canvas.dataset.grabbing = on ? '1' : ''; };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const screenPt = ptOf(e);
    state.lastPointer = screenPt;
    pointers.set(e.pointerId, screenPt);

    // 第二根手指落下 = 想缩放/平移，把刚画出来的那一点丢掉，别留个墨点
    if (pointers.size === 2) {
      if (state.drawing) { state.drawing = null; redraw(); }
      state.erasing = false;
      panning = null;
      const t = twoFinger();
      pinch = { dist: t.dist, center: t.center, view: { ...state.view } };
      return;
    }
    if (pointers.size > 2) return;

    if (state.tool === 'hand' || e.button === 1 || e.shiftKey || el.spaceDown) {
      panning = { start: screenPt, view: { ...state.view } };
      setGrabbing(true);
      return;
    }
    const p = board.toCanvas(screenPt, state.view);

    if (state.tool === 'eraser') {
      state.erasing = true;
      eraseAtPoint(p);
      redraw();
      scheduleSave();
      return;
    }

    state.drawing = { tool: state.tool, color: state.color, width: state.width, points: [p] };
    redraw();
  });

  canvas.addEventListener('pointermove', (e) => {
    const screenPt = ptOf(e);
    state.lastPointer = screenPt;
    if (state.laserOn && laserDot) {
      laserDot.hidden = false;
      laserDot.style.left = `${screenPt.x}px`;
      laserDot.style.top = `${screenPt.y}px`;
    }
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, screenPt);

    // 双指：一边平移一边缩放（平板上讲课最常用）
    if (pinch && pointers.size >= 2) {
      const t = twoFinger();
      const scale = board.clampScale(pinch.view.scale * (t.dist / pinch.dist));
      const anchor = board.toCanvas(pinch.center, pinch.view);
      state.view.scale = scale;
      state.view.x = t.center.x - anchor.x * scale;
      state.view.y = t.center.y - anchor.y * scale;
      redraw();
      updateInfo();
      return;
    }

    if (panning) {
      state.view.x = panning.view.x + (screenPt.x - panning.start.x);
      state.view.y = panning.view.y + (screenPt.y - panning.start.y);
      redraw();
      return;
    }
    if (state.erasing) {
      eraseAtPoint(board.toCanvas(screenPt, state.view));
      redraw();
      scheduleSave();
      return;
    }
    if (!state.drawing) return;
    state.drawing.points.push(board.toCanvas(screenPt, state.view));
    redraw();
  });

  const finish = async (e) => {
    if (e?.pointerId != null) pointers.delete(e.pointerId);
    setGrabbing(false);

    if (pinch) {
      if (pointers.size < 2) {
        pinch = null;
        await board.setView(state.boardId, state.view).catch(() => {});
      }
      return;
    }
    if (state.erasing) {
      state.erasing = false;
      return;
    }
    if (panning) {
      panning = null;
      await board.setView(state.boardId, state.view).catch(() => {});
      return;
    }
    if (!state.drawing) return;
    const s = board.normalizeStroke(state.drawing);
    state.drawing = null;
    if (s.points.length) {
      state.strokes.push(s);
      scheduleSave();
    }
    redraw();
    updateInfo();
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('pointerleave', () => { if (laserDot) laserDot.hidden = true; });

  canvas.addEventListener('wheel', (e) => {
    if (!e.deltaY) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, { x: e.clientX - rect.left, y: e.clientY - rect.top });
  }, { passive: false });

  /* ---------- 键盘 ---------- */
  const inField = (t) => {
    const tag = (t?.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || t?.isContentEditable;
  };
  const onKey = async (e) => {
    if (inField(e.target)) return;
    const k = e.key.toLowerCase();
    // ZoomIt 式快捷键：Ctrl+1 局部放大 / Ctrl+2 激光笔 / Ctrl+3 抓窗口
    if ((e.ctrlKey || e.metaKey) && /^[123]$/.test(e.key)) {
      e.preventDefault();
      if (e.key === '1') toggleZoom();
      else if (e.key === '2') setLaser(!state.laserOn);
      else captureScreen();
      return;
    }
    if (e.code === 'Space') {
      el.spaceDown = true;
      e.preventDefault();      // 不然空格会把页面往下滚
      return;
    }
    // 讲课模式：左右切题、A/S 答案解析、L/Z 激光/放大、F 全屏、Esc 退出
    if (state.lectureMode && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        barClick(e.key === 'ArrowLeft' ? '[data-lecture] [data-prev]' : '[data-lecture] [data-next]',
          '先从上黑板进入讲题，才能切上一题/下一题');
        return;
      }
      if (k === 'a' || k === 's') {
        e.preventDefault();
        barClick(`[data-lecture] [data-${k === 'a' ? 'ans' : 'sol'}]`);
        return;
      }
      if (k === 'l') { e.preventDefault(); setLaser(!state.laserOn); return; }
      if (k === 'z') { e.preventDefault(); toggleZoom(); return; }
      if (k === 'f') { e.preventDefault(); el.querySelector('[data-full]')?.click(); return; }
      if (e.key === 'Escape') { e.preventDefault(); setLectureMode(false); return; }
    }
    // 方向键平移画布：无限画布上「看另一边」最省事的办法
    if (e.key.startsWith('Arrow')) {
      const step = e.shiftKey ? 260 : 90;
      const dx = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0;
      const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
      if (!dx && !dy) return;
      e.preventDefault();
      state.view.x += dx;
      state.view.y += dy;
      redraw();
      scheduleViewSave();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redoLast(); else undoLast();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redoLast();
    } else if (/^[1-4]$/.test(e.key)) {
      const tools = ['pen', 'highlighter', 'eraser', 'hand'];
      el.querySelector(`[data-tool="${tools[Number(e.key) - 1]}"]`)?.click();
    }
  };
  const onKeyUp = (e) => { if (e.code === 'Space') el.spaceDown = false; };
  window.addEventListener('keydown', onKey, { signal: uiSignal });
  window.addEventListener('keyup', onKeyUp, { signal: uiSignal });

  /* ---------- 工具栏 ---------- */
  el.querySelectorAll('button[data-tool]').forEach((b) => b.addEventListener('click', () => {
    state.tool = b.dataset.tool;
    // 光标形状跟着工具走（笔 / 高亮笔 / 橡皮 / 抓手），样式在 app.css 里
    canvas.dataset.tool = state.tool;
    el.querySelectorAll('button[data-tool]').forEach((x) => x.style.background = '');
    b.style.background = 'var(--brand-soft)';
  }));
  el.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => {
    state.color = b.dataset.color;
    state.tool = state.tool === 'eraser' ? 'pen' : state.tool;
    canvas.dataset.tool = state.tool;   // 从橡皮切回笔，光标也要跟着回来
  }));
  el.querySelector('[data-brush-width]').addEventListener('input', (e) => { state.width = Number(e.target.value); });
  /**
   * 撤销：按"做了什么"倒着撤。
   * 以前只 pop 笔迹，所以"粘贴一张图"之后按撤销毫无反应（老师报的 bug）。
   */
  async function undoLast() {
    // 先撤笔画；没有笔画再撤底图。撤销的笔画进重做栈。
    if (state.strokes.length) {
      const s = state.strokes.pop();
      state.redo.push(s);
      redraw();
      scheduleSave();
      updateInfo();
      return;
    }
    const last = state.history.pop();
    if (!last) { toast('没有可撤销的了'); return; }

    if (!last) { toast('没有可撤销的了'); return; }

    if (last.type === 'bg') {
      // 退回到上一张底图（可能是"没有底图"）
      state.bgImage = last.prevImage ?? null;
      state.bgHtml = last.prevHtml ?? null;
      if (state.bgImage) await loadBgImage(state.bgImage);
      else renderBgHtml();
      el.querySelector('[data-rmbg]').hidden = !state.bgImage;
      await board.setBackground(state.boardId, state.bgImage).catch(() => {});
      if (!state.bgImage && !state.bgHtml) await board.clearBackground?.(state.boardId).catch(() => {});
      await board.setBackgroundHtml(state.boardId, state.bgHtml).catch(() => {});
      toast('已撤销上一次换图');
    } else {
      state.strokes.pop();
      redraw();
    }
    scheduleSave();
    updateInfo();
  
  }
  async function redoLast() {
    const s = state.redo.pop();
    if (!s) { toast('没有可重做的了'); return; }
    state.strokes.push(s);
    redraw();
    scheduleSave();
    updateInfo();
  }
  el.querySelector('[data-undo]').addEventListener('click', undoLast);
  el.querySelector('[data-redo]').addEventListener('click', redoLast);
  el.querySelector('[data-clear]').addEventListener('click', async () => {
    if (!(await confirmAction('清空整块黑板？', { title: '清空黑板', okText: '清空' }))) return;
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    state.dirty = false;
    state.strokes = [];
    redraw();
    await board.clear(state.boardId);
    // 这题的归档也一起清掉，免得下次讲又冒出来
    if (state.context?.questionId) await notes.clearNote(state.context).catch(() => {});
    updateInfo();
  });
  function updateBoardName() {
    const n = el.querySelector('[data-board-name]');
    if (n) n.textContent = state.boardTitle || '黑板';
  }

  const openBoardSwitcher = createBoardSwitcher({ state, flushSave });

  el.querySelector('[data-switch]')?.addEventListener('click', openBoardSwitcher);

  el.querySelector('[data-rename]')?.addEventListener('click', async () => {
    const cur = await board.get(state.boardId).catch(() => null);
    const name = await askPrompt('给这块黑板起个名字：', cur?.title || '黑板');
    if (name == null) return;
    try {
      const r = await board.rename(state.boardId, name);
      state.boardTitle = r.title;
      updateBoardName();
      toast('已重命名');
    } catch (err) { toastError(err, 5000); }
  });

  el.querySelector('[data-new]').addEventListener('click', async () => {
    await flushSave();
    const title = `黑板 ${new Date().toLocaleString('zh-CN')}`;
    const { id } = await board.create({ title });
    state.boardId = id;
    state.boardTitle = title;
    state.strokes = [];
    state.view = { x: 0, y: 0, scale: 1 };
    state.bgHtml = null;
    state.bg = null;
    state.bgImage = null;
    state.context = null;
    state.lecture = null;
    state.history = [];
    el.querySelector('[data-rmbg]').hidden = true;
    el.querySelector('[data-lecture]').hidden = true;
    const panel = el.querySelector('[data-lecture-panel]');
    if (panel) { panel.hidden = true; panel.innerHTML = ''; }
    updateBoardName();
    renderBgHtml();
    redraw();
    updateInfo();
    toast('新黑板开好了');
  });
  el.querySelector('[data-svg]').addEventListener('click', async () => {
    // 降级路径：题目还是 DOM 底图时，导出前现栅格化一次，别把题目丢在画布外。
    let bg = state.bg;
    if (!bg && state.bgHtml?.html) {
      bg = await rasterizeQuestionCard(state.bgHtml.html, {
        width: state.bgHtml.width, height: state.bgHtml.height, name: state.bgHtml.name,
      });
    }
    const svg = board.toSvg(state.strokes, {
      width: bg?.width || 1600, height: bg?.height || 900, bgImage: bg,
      bgHtml: bg ? null : state.bgHtml,
    });
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `黑板-${Date.now()}.svg`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  });
  el.querySelector('[data-full]').addEventListener('click', async () => {
    const shell = await import('../modules/shell/index.js');
    if (shell.toggleFullscreen) shell.toggleFullscreen(true);
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
  });

  /* ---------- 讲课模式 / ZoomIt 式工具按钮 ---------- */
  el.querySelector('[data-lecture-mode]')?.addEventListener('click', () => setLectureMode(!state.lectureMode));
  el.querySelector('[data-zoom-toggle]')?.addEventListener('click', toggleZoom);
  el.querySelector('[data-laser]')?.addEventListener('click', () => setLaser(!state.laserOn));
  el.querySelector('[data-capture]')?.addEventListener('click', captureScreen);
  fab?.querySelector('[data-fab-prev]')?.addEventListener('click', () => barClick('[data-lecture] [data-prev]', '先从上黑板进入讲题，才能切上一题/下一题'));
  fab?.querySelector('[data-fab-next]')?.addEventListener('click', () => barClick('[data-lecture] [data-next]', '先从上黑板进入讲题，才能切上一题/下一题'));
  fab?.querySelector('[data-fab-ans]')?.addEventListener('click', () => barClick('[data-lecture] [data-ans]', '先从上黑板进入讲题'));
  fab?.querySelector('[data-fab-sol]')?.addEventListener('click', () => barClick('[data-lecture] [data-sol]', '先从上黑板进入讲题'));
  for (const [sel, tool] of [['[data-fab-pen]', 'pen'], ['[data-fab-high]', 'highlighter'], ['[data-fab-erase]', 'eraser']]) {
    fab?.querySelector(sel)?.addEventListener('click', () => el.querySelector(`button[data-tool="${tool}"]`)?.click());
  }
  fab?.querySelector('[data-fab-laser]')?.addEventListener('click', () => setLaser(!state.laserOn));
  fab?.querySelector('[data-fab-zoom]')?.addEventListener('click', toggleZoom);
  fab?.querySelector('[data-fab-undo]')?.addEventListener('click', () => el.querySelector('[data-undo]')?.click());
  fab?.querySelector('[data-fab-recall]')?.addEventListener('click', () => barClick('[data-lecture] [data-recall]', '先从上黑板进入讲题'));
  fab?.querySelector('[data-fab-clearink]')?.addEventListener('click', () => barClick('[data-lecture] [data-clear-ink]', '先从上黑板进入讲题'));
  fab?.querySelector('[data-fab-full]')?.addEventListener('click', () => el.querySelector('[data-full]')?.click());
  fab?.querySelector('[data-fab-exit]')?.addEventListener('click', () => setLectureMode(false));

  /* ---------- 底图 ---------- */
  const { renderBgHtml, loadBgImage, readImageFile, useBackground, fitAll } = createBackground({ state, el, canvas, redraw, updateInfo });

  el.querySelector('[data-addbg]').addEventListener('click', () => el.querySelector('[data-bgfile]').click());
  el.querySelector('[data-bgfile]').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try { await useBackground(await readImageFile(file)); }
    catch (err) { toastError(err); }
    e.target.value = '';
  });
  el.querySelector('[data-rmbg]').addEventListener('click', async () => {
    if (!(await confirmAction('移除底图？（笔迹不会删）', { title: '移除底图', okText: '移除' }))) return;
    await board.clearBackground(state.boardId);
    await board.clearBackgroundHtml(state.boardId).catch(() => {});
    state.bg = null; state.bgImage = null; state.bgHtml = null;
    el.querySelector('[data-rmbg]').hidden = true;
    redraw();
  });
  el.querySelector('[data-fit]').addEventListener('click', () => { fitAll(); });
  el.querySelector('[data-zoom]')?.addEventListener('click', () => {
    // 点百分比 = 回到 100%（以画布中心为锚，别把内容甩走）
    if (state.view.scale !== 1) zoomAt(1 / state.view.scale);
  });
  el.querySelector('[data-zoom-in]')?.addEventListener('click', () => zoomAt(1.2));
  el.querySelector('[data-zoom-out]')?.addEventListener('click', () => zoomAt(1 / 1.2));

  // Ctrl+V 直接贴截图当底图（老师最常用的动作）
  const onPaste = async (e) => {
    const item = [...(e.clipboardData?.items ?? [])].find((x) => x.type.startsWith('image/'));
    if (!item) return;
    e.preventDefault();
    const file = item.getAsFile();
    if (!file) return;
    try { await useBackground(await readImageFile(file)); }
    catch (err) { toastError(err); }
  };
  window.addEventListener('paste', onPaste, { signal: uiSignal });
  /* ---------- 讲题条 / 答案面板 ---------- */
  const { initLecture } = createLecture({ state, el, redraw, updateInfo, flushSave, renderBgHtml, loadBgImage });

  /* ---------- 初始化：接着上次那块黑板（或指定 boardId） ---------- */
  // 上次 render 的防抖定时器不能留着，否则会写到新打开的黑板上
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  state.dirty = false;
  const boards = await board.list().catch(() => []);
  const wanted = initialBoardId || boards[0]?.id || '';
  const b = wanted ? await board.get(wanted).catch(() => null) : null;
  state.bgHtml = null;
  state.bg = null;
  state.bgImage = null;
  state.context = null;
  state.lecture = null;
  state.history = [];
  state.showAns = false;
  state.showSol = false;
  state.lectureMode = false;
  state.laserOn = false;
  state.zoomBefore = null;
  state.lastPointer = null;
  el.dataset.lectureMode = '';
  if (fab) fab.hidden = true;
  if (laserDot) laserDot.hidden = true;
  canvas.dataset.laser = '';
  const modeBtn = el.querySelector('[data-lecture-mode]');
  if (modeBtn) modeBtn.textContent = '讲课模式';
  el.querySelector('[data-rmbg]').hidden = true;
  if (b) {
    state.boardId = b.id;
    state.boardTitle = b.title ?? '黑板';
    state.strokes = b.strokes ?? [];
    state.view = b.view ?? { x: 0, y: 0, scale: 1 };
    if (b.backgroundHtml?.html) {
      state.bgHtml = b.backgroundHtml;
    }
    state.context = b.context ?? null;
    if (b.background?.dataUrl) {
      loadBgImage(b.background);
      el.querySelector('[data-rmbg]').hidden = false;
    }
  } else {
    const { id } = await board.create({ title: '我的黑板' });
    state.boardId = id;
    state.boardTitle = '我的黑板';
  }

  fit();
  updateInfo();
  updateBoardName();
  if (state.context) await initLecture();
  el.querySelector('button[data-tool="pen"]').style.background = 'var(--brand-soft)';

  window.addEventListener('hashchange', () => {
    boardUiAbort?.abort();
    // 离开黑板页前尽力把没落盘的笔迹刷下去（换题、切黑板时已各自 await 过）
    flushSave();
    window.removeEventListener('resize', fit);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('paste', onPaste);
  });
}
