// AI 工作台 · 界面主控：一个输入框 + 十个明确动作 + 一个结果区
// 独立页与右下角悬浮助理共用这一份（悬浮面板直接 render screens/assistant.js）。
import * as studio from '../../modules/assistant/studio/index.js';
import { PANELS } from './studio-panels.js';
import { esc, download, downloadText } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { toast, goScreen } from '../../modules/shell/index.js';
import { createProgress } from '../../ui/progress.js';

// 已就地到「组卷页」的 4 项：助理里不再堆按钮诱导，去组卷页就地用。
// 注意：能力清单与面板实现都保留（不删功能），这里只是不在助理 chips 里显示。
const MOVED_TO_COMPOSE = new Set(['paper', 'swap', 'parallel', 'export']);
// 第 2 批再就地 3 项：讲评包→试卷讲评页、备课包→讲义页、材料变题→录题页。
// 同样只隐藏 chips + 引导跳转，底层十项能力与面板实现一个不删。
const MOVED_TO_FLOW = {
  review: { key: 'tiku.paper.pending', screen: 'paper', label: '试卷讲评页' },
  prep: { key: 'tiku.lecture.pending', screen: 'lecture', label: '讲义页' },
  material: { key: 'tiku.import.pending', screen: 'import', label: '录题页' },
};
const isMoved = (id) => MOVED_TO_COMPOSE.has(id) || Boolean(MOVED_TO_FLOW[id]);

/** 插到 AI 助理页最前面的工作台卡片 HTML（纯字符串，方便页面拼装）。 */
export function studioHtml() {
  const chips = [1, 2, 3].map((tier) => {
    const items = studio.CAPABILITIES.filter((x) => x.tier === tier && !isMoved(x.id));
    if (!items.length) return '';
    return `<div class="ai-studio-chiprow"><span class="ai-studio-tier">第${['一', '二', '三'][tier - 1]}梯队</span>` +
      items.map((x) => `<button class="btn btn-xs" data-chip="${esc(x.id)}" title="${esc(x.hint)}">${esc(x.label)}</button>`).join('') + `</div>`;
  }).filter(Boolean).join('');
  return `<div class="card ai-studio" data-studio>
    <details class="ai-more-tasks">
      <summary>更多备课任务 <span class="hint">错题作业 / 批改回流 / 助理记事儿 · 点开就用</span></summary>
      <p class="hint" style="margin:0 0 10px">
        题只从你自己的题库挑，AI 不替你写答案，新题一律进「待校对」。
        没连模型也能用（本地规则版），接了 AI 会更懂人话。
      </p>
      <div class="ai-studio-chips">${chips}</div>
      <p class="hint" style="margin:10px 0 0">
        讲评包 → <button type="button" class="btn btn-xs" data-go-paper>试卷讲评页</button>；
        备课教案 → <button type="button" class="btn btn-xs" data-go-lecture>讲义页</button>；
        材料变题 → <button type="button" class="btn btn-xs" data-go-import>录题页</button>。
        出卷 / 换一题 / 同款卷 / 导出已就地到组卷页；这些按钮也长在对应工作流里，就在手边用，不用再来这里。
      </p>
    </details>
    <div class="ai-studio-meta">
      <span data-studio-memory class="hint"></span>
      <button class="btn btn-xs" data-chip="memory">改一改</button>
      <span class="spacer"></span>
      <span data-studio-state class="hint"></span>
    </div>
    <div data-studio-progress></div>
    <div data-studio-result class="ai-studio-result"></div>
  </div>`;
}

/**
 * 绑定工作台。deps 由助理页传入，避免这里重复造一份会话/提示逻辑：
 * { showExplain, isQuestion, focusChat }
 * 单一输入框在对话卡里（[data-studio-input]），这里只认它、不另造一个。
 */
const INPUT_SEL = '[data-studio-input]';
const RUN_SEL = '[data-studio-run]';

export function bindStudio(host, deps = {}) {
  const root = host.querySelector('[data-studio]');
  if (!root || root.dataset.bound === '1') return null;
  root.dataset.bound = '1';

  const out = root.querySelector('[data-studio-result]');
  const input = host.querySelector(INPUT_SEL);
  const runBtn = host.querySelector(RUN_SEL);
  const stateEl = root.querySelector('[data-studio-state]');
  const memEl = root.querySelector('[data-studio-memory]');

  const state = {
    plan: null, aiNote: '', profile: studio.loadProfile(), context: {}, action: 'paper',
    options: null, paperId: '', seed: 1, lastGrading: null, lastResult: null,
    swapPaper: null, reviewPack: null, prepPack: null,
  };

  const ctx = {
    state, toast, goScreen, esc, humanError, download, downloadText,
    showExplain: (id) => deps.showExplain?.(id),
    render: (action) => render(action),
    setProfile: (patch, opts = {}) => {
      state.profile = opts.replace ? { ...patch } : studio.saveProfile(patch);
      refreshMemory();
      return state.profile;
    },
  };

  function refreshMemory() {
    if (memEl) memEl.textContent = studio.profileSummary(state.profile);
  }

  const progressEl = root.querySelector('[data-studio-progress]');
  const progress = progressEl ? createProgress(progressEl) : null;
  function setBusy(text) {
    const t = text || '';
    if (stateEl) stateEl.textContent = t;
    if (!progress) return;
    if (/失败|没成功|出错|错误/.test(t)) progress.fail(t);
    else if (/^就绪/.test(t)) progress.done(t);
    else if (t) progress.busy(t);
  }

  function render(action) {
    const panel = PANELS[action] ?? PANELS.paper;
    state.action = action;
    out.innerHTML = panel.html(ctx);
    panel.bind?.(out, ctx);
    root.querySelectorAll('[data-chip]').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.chip === action ? 'true' : 'false');
    });
  }

  // 结果区里动态生成的按钮统一走委托：切动作、跳页面
  out.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-chip]');
    if (chip) { render(chip.dataset.chip); return; }
    const act = e.target.closest('[data-act]');
    if (act) { render(act.dataset.act); return; }
    if (e.target.closest('[data-go-compose]')) { goScreen('compose'); return; }
    if (e.target.closest('[data-go-bank]')) { goScreen('bank'); return; }
    if (e.target.closest('[data-go-proof]')) { goScreen('proof'); return; }
  });

  root.querySelectorAll('[data-chip]').forEach((b) => b.addEventListener('click', () => render(b.dataset.chip)));
  root.querySelector('[data-go-paper]')?.addEventListener('click', () => goScreen('paper'));
  root.querySelector('[data-go-lecture]')?.addEventListener('click', () => goScreen('lecture'));
  root.querySelector('[data-go-import]')?.addEventListener('click', () => goScreen('import'));

  async function run() {
    const text = String(input?.value ?? '').trim();
    if (!text) { toast('先说一句想干什么，或点下面的动作'); input?.focus(); return; }
    // 问句优先：求教语气直接进对话主线，同一个输入框、不换个地方重输。
    if (deps.isQuestion?.(text)) {
      if (input) input.value = '';
      setBusy('这句更像提问，正在按对话回答…');
      deps.focusChat?.(text);
      return;
    }
    setBusy('正在理解这句话…');
    try {
      const r = await studio.route(text, {
        profile: state.profile, context: state.context,
        hasPlan: Boolean(state.plan), useAi: true,
      });
      // 已就地到组卷页的 4 项：在助理里说出卷/换题/导出，也统一引导到组卷页就地处理。
      if (MOVED_TO_COMPOSE.has(r.action)) {
        try { sessionStorage.setItem('tiku.compose.pending', text); } catch { /* 无痕模式忽略 */ }
        setBusy('这类任务已移到组卷页就地完成，正在带你过去…');
        if (input) input.value = '';
        goScreen('compose');
        return;
      }
      // 第 2 批：讲评包 / 备课教案 / 材料变题已就地到各自工作流，助理里说出也统一带过去。
      if (MOVED_TO_FLOW[r.action]) {
        const dest = MOVED_TO_FLOW[r.action];
        try { sessionStorage.setItem(dest.key, '1'); } catch { /* 无痕模式忽略 */ }
        setBusy(`这类任务已移到${dest.label}就地完成，正在带你过去…`);
        if (input) input.value = '';
        goScreen(dest.screen);
        return;
      }
      if (r.action === 'refine') {
        const x = studio.refine(text, state.plan);
        state.plan = x.plan;
        state.aiNote = x.changed.join('；');
        render('material');
        toast(x.changed.join('；'));
      } else if (r.action === 'chat') {
        setBusy('这句更像提问，正在按对话回答…');
        deps.focusChat?.(text);
      } else if (PANELS[r.action]) {
        render(r.action);
        setBusy(studio.capabilityOf(r.action)?.hint ?? '');
      } else {
        render('material');
      }
      if (input) input.value = '';
    } catch (e) {
      setBusy(humanError(e));
      toast(humanError(e));
    }
  }

  runBtn?.addEventListener('click', run);
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(); }
  });

  refreshMemory();
  render('material');
  setBusy('正在读题库与学情…');
  studio.loadContext().then((context) => {
    state.context = context;
    setBusy('就绪：题库 ' + (context.pool?.length ?? 0) + ' 题，知识点 ' + (context.concepts?.length ?? 0) + ' 个');
  }).catch(() => setBusy('题库读取失败，仍可用手动动作'));

  // 出卷/换题/同款卷/导出已就地到组卷页，题库不再往这里带原话；旧键读到这里也清掉，避免残留。
  try {
    if (sessionStorage.getItem('tiku.studio.pending')) sessionStorage.removeItem('tiku.studio.pending');
  } catch { /* 无痕模式忽略 */ }

  return ctx;
}
