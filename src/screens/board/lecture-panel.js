// 电子黑板：讲题条 / 答案面板（从 board.js 拆出）
import * as board from '../../modules/board/index.js';
import * as notes from '../../modules/board/notes.js';
import * as paper from '../../modules/paper/index.js';
import * as data from '../../modules/data/index.js';
import * as renderMod from '../../modules/render/index.js';
import { questionCardHtml } from '../../modules/board/lecture.js';
import { rasterizeQuestionCard } from '../../modules/board/card-raster.js';
import { toast, goScreen } from '../../modules/shell/index.js';
import { esc } from '../../ui/util.js';

/** 工厂：注入状态、DOM 与重绘/落盘/底图回写函数，返回讲题条相关函数集合（函数体从 board.js 原样搬来）。 */
export function createLecture({ state, el, redraw, updateInfo, flushSave, renderBgHtml, loadBgImage }) {
  function lecturePanel() {
    return el.querySelector('[data-lecture-panel]');
  }

  function paintLecturePanel() {
    const panel = lecturePanel();
    const l = state.lecture;
    if (!panel || !l) return;
    if (!state.showAns && !state.showSol) { panel.hidden = true; panel.innerHTML = ''; return; }
    const ans = l.q?.parts?.[0]?.answer ?? '';
    const sol = l.q?.parts?.[0]?.solution ?? '';
    panel.hidden = false;
    panel.innerHTML = `<div class="row" style="margin-bottom:6px"><h3>${esc(l.q?.name ?? state.context?.title ?? '讲题')}</h3><span class="spacer"></span><button class="btn btn-xs" data-pclose>收起</button></div>
      ${state.showAns ? `<div class="ans"><b>答案：</b>${ans ? renderMod.mathStr(ans) : '<span class="hint">这道题还没有答案</span>'}</div>` : ''}
      ${state.showSol ? `<div class="sol"><b>解析：</b>${sol ? renderMod.mathStr(sol) : '<span class="hint">这道题还没有解析</span>'}</div>` : ''}`;
    panel.querySelector('[data-pclose]')?.addEventListener('click', () => {
      state.showAns = false; state.showSol = false;
      paintLecturePanel();
      paintLectureBar();
    });
  }

  function paintLectureBar() {
    const bar = el.querySelector('[data-lecture]');
    const l = state.lecture;
    if (!bar || !l) return;
    bar.hidden = false;
    const total = l.items?.length ?? 0;
    bar.innerHTML = `<b>讲题</b>
      <span>${esc(l.ctx.title || (l.q?.no ? `第 ${l.q.no} 题` : '题目'))}${total ? `（${l.index + 1}/${total}）` : ''}</span>
      <span class="spacer"></span>
      ${total > 1 ? `<button class="btn btn-xs" data-prev ${l.index <= 0 ? 'disabled' : ''}>上一题</button>
        <button class="btn btn-xs" data-next ${l.index >= total - 1 ? 'disabled' : ''}>下一题</button>` : ''}
      <button class="btn btn-xs" data-ans>${state.showAns ? '隐藏答案' : '显示答案'}</button>
      <button class="btn btn-xs" data-sol>${state.showSol ? '隐藏解析' : '显示解析'}</button>
      <button class="btn btn-xs" data-recall title="这题以前写过的板书，点一下才铺回来（默认干净）">调出旧板书</button>
      <button class="btn btn-xs" data-clear-ink title="只擦掉笔迹，题目留着">只清笔迹</button>
      <button class="btn btn-xs" data-back>${l.ctx.source === 'paper' ? '回讲评' : '回题库'}</button>`;
    bar.querySelector('[data-ans]')?.addEventListener('click', () => {
      state.showAns = !state.showAns; paintLectureBar(); paintLecturePanel();
    });
    bar.querySelector('[data-sol]')?.addEventListener('click', () => {
      state.showSol = !state.showSol; paintLectureBar(); paintLecturePanel();
    });
    bar.querySelector('[data-recall]')?.addEventListener('click', recallNote);
    bar.querySelector('[data-clear-ink]')?.addEventListener('click', clearInkOnly);
    bar.querySelector('[data-back]')?.addEventListener('click', async () => {
      await flushSave();
      if (l.ctx.source === 'paper' && l.ctx.paperId) {
        await goScreen('paper', { paperId: l.ctx.paperId, index: l.index });
      } else {
        await goScreen('bank');
      }
    });
    bar.querySelector('[data-prev]')?.addEventListener('click', () => gotoLecture(l.index - 1));
    bar.querySelector('[data-next]')?.addEventListener('click', () => gotoLecture(l.index + 1));
  }

  async function gotoLecture(index) {
    const l = state.lecture;
    if (!l?.items?.length) return;
    const i = Math.max(0, Math.min(l.items.length - 1, Number(index) || 0));
    const item = l.items[i];
    const q = item?.question;
    if (!q) { toast('这一题读不到'); return; }

    // 先把当前这题的板书落盘（防抖可能还没触发），再换题。
    // 顺序很重要：flushSave 用的是旧 state.context。
    await flushSave();

    const material = item?.material ?? null;
    const card = questionCardHtml(q, { material });
    const nextCtx = { ...l.ctx, index: i, questionId: q.id, title: `第 ${i + 1} 题` };
    state.lecture = { ...l, ctx: nextCtx, index: i, q, material };
    state.context = nextCtx;
    state.bg = null;
    state.bgImage = null;
    state.bgHtml = null;
    // A：题目转图片底图；失败自动降级回 DOM 底图（见 applyQuestionCard）。
    await applyQuestionCard(card, `第 ${i + 1} 题`);
    // B：新题默认干净——不再自动把归档笔迹铺回来。
    state.strokes = [];
    state.view = { x: 24, y: 24, scale: 1 };
    await board.replaceStrokes(state.boardId, []).catch(() => {});
    await board.setView(state.boardId, state.view).catch(() => {});
    await board.setContext(state.boardId, state.context).catch(() => {});
    redraw();
    updateInfo();
    state.showAns = false;
    state.showSol = false;
    paintLecturePanel();
    paintLectureBar();
  }

  /** 把题目卡铺成底图：优先栅格化成图片（同画布、导出带题），失败退回 DOM 层。 */
  async function applyQuestionCard(card, name) {
    const raster = await rasterizeQuestionCard(card, { width: 1100, height: 1400, name });
    if (raster) {
      state.bg = raster;
      state.bgHtml = null;
      await board.setBackground(state.boardId, raster).catch(() => {});
      await board.clearBackgroundHtml(state.boardId).catch(() => {});
      if (loadBgImage) loadBgImage(raster);
      renderBgHtml();
      el.querySelector('[data-rmbg]') && (el.querySelector('[data-rmbg]').hidden = false);
    } else {
      state.bg = null;
      state.bgImage = null;
      state.bgHtml = { html: card, width: 1100, height: 1400, name };
      await board.setBackgroundHtml(state.boardId, state.bgHtml).catch(() => {});
      renderBgHtml();
    }
  }

  /** 老师主动点「调出旧板书」：才去归档里读这题以前的笔迹铺回来。 */
  async function recallNote() {
    const ctx = state.context;
    if (!ctx?.questionId) { toast('先从上黑板进入讲题'); return; }
    const saved = await notes.loadNote(ctx).catch(() => []);
    if (!saved.length) { toast('这道题还没有存过板书'); return; }
    state.strokes = saved;
    await board.replaceStrokes(state.boardId, saved).catch(() => {});
    redraw();
    updateInfo();
    toast(`已调出这题的板书（${saved.length} 笔）`);
  }

  /** 只清笔迹、题目留着：不碰底图，也不删归档（归档要靠「清空整块黑板」才删）。 */
  async function clearInkOnly() {
    if (!state.strokes.length) { toast('现在没有笔迹'); return; }
    state.strokes = [];
    await board.clear(state.boardId).catch(() => {});
    redraw();
    updateInfo();
    toast('笔迹已清，题目还在；旧板书仍可用「调出旧板书」找回');
  }

  async function initLecture() {
    const ctx = state.context;
    if (!ctx?.questionId) return;
    let q = null;
    let material = null;
    let items = null;
    let index = 0;
    if (ctx.source === 'paper' && ctx.paperId) {
      const d = await paper.open(ctx.paperId).catch(() => null);
      if (d?.items?.length) {
        items = d.items;
        index = Math.max(0, Math.min(items.length - 1, Number(ctx.index) || 0));
        q = items[index]?.question ?? null;
        material = items[index]?.material ?? null;
      }
    }
    if (!q) q = await data.get('question', ctx.questionId).catch(() => null);
    if (!q) { el.querySelector('[data-lecture]').hidden = true; return; }
    if (q.materialId && !material) material = await data.get('material', q.materialId).catch(() => null);
    state.lecture = { ctx, q, material, items, index };

    // 默认干净：重开黑板不再自动把归档笔迹铺回来（要老师点「调出旧板书」）。
    // 老数据兼容：归档为空但黑板现场有笔迹，顺手迁进归档，别让它丢。
    const restored = await notes.loadNote(ctx).catch(() => []);
    if (!restored.length && (state.strokes ?? []).length) {
      await notes.saveNote({ ...ctx, strokes: state.strokes }).catch(() => {});
    }

    state.showAns = false;
    state.showSol = false;
    paintLectureBar();
  }

  return { lecturePanel, paintLecturePanel, paintLectureBar, gotoLecture, initLecture };
}
