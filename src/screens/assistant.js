// AI 助理：一条对话主线 + 一个输入框 + 任务入口。
// 改版要点（对应交互优化方案）：全程只在一处输入；回答里的 [题N] 在气泡内就地展开；
// 会话按用户存本地，切屏/关页重开接着聊；右下悬浮窗只装这条对话主线。
// 十项备课能力仍是同一套 studio 实现，只是从平铺卡片收进「更多备课任务」。
import * as assistant from '../modules/assistant/index.js';
import { stemPreview } from '../modules/assistant/subject-groups.js';
import * as sessionsStore from '../modules/assistant/sessions.js';
import { isQuestion } from '../modules/assistant/question-route.js';
export { isQuestion } from '../modules/assistant/question-route.js';
import * as chat from '../modules/assistant/chat.js';
import * as search from '../modules/search/index.js';
import * as data from '../modules/data/index.js';
import * as renderMod from '../modules/render/index.js';
import * as auth from '../modules/auth/index.js';
import { goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { pageHeader } from '../ui/kit.js';
import { studioHtml, bindStudio } from './assistant/studio.js';
import { sessionModelOptions, modelById } from '../modules/ai/catalog.js';
import { createProgress } from '../ui/progress.js';

export const meta = { id: 'assistant', title: 'AI 助理', group: '备课', badge: '工作台' };

const QUICK = [
  { q: '讲讲这道题的思路', label: '讲这道题' },
  { q: '找几道同考点的题', label: '找同考点题' },
  { q: '出一道同类变式', label: '出一道变式' },
  { q: '分析最近 30 天错因', label: '分析班级错因' },
];

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  const userId = String(s.user?.id || s.session?.user?.id || 'local-teacher');

  el.innerHTML = pageHeader({
    title: 'AI 助理',
    lede: '有问题就在这里问：回答会先翻你的题库、出处点开就地看原题。出卷/换题/导出在「组卷」页、讲评包在「试卷讲评」页、备课教案在「讲义」页、材料变题在「录题」页——那些按钮已长在各页手边。聊过的会话自动留住。',
  }) + `
    <div class="ai-workspace" data-workspace>
      <aside class="ai-sessions" data-sessions-pane>
        <button type="button" class="btn btn-primary ai-new" data-new-session>＋ 新会话</button>
        <div class="ai-sessions-label">最近会话</div>
        <div class="ai-sessions-list" data-sessions-list></div>
      </aside>
      <div class="ai-main">
        <div class="card ai-chat-card" data-chat-card>
          <div class="ai-chat-head">
            <b data-session-title>新会话</b>
            <span class="badge">本地题库可用</span>
            <span class="spacer"></span>
            <button type="button" class="btn btn-xs" data-new-session>＋ 新会话</button>
            <button type="button" class="btn btn-xs" data-insight>分析最近 30 天</button>
          </div>
          <pre data-insight-out class="ai-insight-out" hidden></pre>
          <div class="ai-thread" data-chat-log></div>
          <div class="ai-composer">
            <div class="ai-quick" data-quick>${QUICK.map((x) => `<button type="button" data-q="${esc(x.q)}">${esc(x.label)}</button>`).join('')}</div>
            <div class="ai-inputbar">
              <input data-studio-input placeholder="问一个备课问题…（出卷请到组卷页）" autocomplete="off">
              <button type="button" class="btn btn-primary" data-studio-run>发送</button>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
              <span class="hint">本次模型</span>
              <select data-chat-model-pick style="font:inherit;font-size:12.5px;padding:3px 6px;border:1px solid var(--line);border-radius:8px;background:#fff">${sessionModelOptions('')}</select>
              <span class="hint">只影响这个会话，不改设置页；被限流会如实报错，不会偷偷换模型</span>
            </div>
            <p class="hint" data-chat-state><span class="kbd">Enter</span> 发送 · <span class="kbd">Shift+Enter</span> 换行 · 回答里的 [题N] 点开就地看原题</p>
          </div>
        </div>
        ${studioHtml()}
      </div>
    </div>`;

  /* ---------- 会话（按用户隔离，关页重开还在） ---------- */
  let sessions = sessionsStore.load(userId);
  if (!sessions.length) sessions = [sessionsStore.create(userId)];
  let currentId = sessions[0].id;
  const current = () => sessions.find((x) => x.id === currentId) ?? sessions[0];

  const workspace = el.querySelector('[data-workspace]');
  const listEl = el.querySelector('[data-sessions-list]');
  const titleEl = el.querySelector('[data-session-title]');
  const chatLog = el.querySelector('[data-chat-log]');
  const stateEl = el.querySelector('[data-chat-state]');
  const insightOut = el.querySelector('[data-insight-out]');
  const modelPick = el.querySelector('[data-chat-model-pick]');
  // 「本次模型」按会话记：只影响这一条对话线，不改设置页全局/用途配置。
  const sessionModels = new Map();

  function renderSessions() {
    listEl.innerHTML = sessions.map((x) => `<button type="button" class="ai-sess${x.id === currentId ? ' on' : ''}" data-sess="${esc(x.id)}" title="${esc(x.title)}">
      <span class="ai-sess-title">${esc(x.title)}</span><small>${x.messages.length} 条消息</small>
    </button>`).join('');
    titleEl.textContent = current().title;
    if (modelPick) modelPick.value = sessionModels.get(currentId) || '';
  }

  // 会话级选模：只改这一条对话线；空 = 跟设置页（用途/全局）。被限流由服务端如实报错。
  modelPick?.addEventListener('change', () => {
    const v = modelPick.value;
    if (v) sessionModels.set(currentId, v); else sessionModels.delete(currentId);
    const m = modelById(v);
    stateEl.textContent = v
      ? `这个会话改用 ${m ? m.label : v} 作答（只影响本会话，不改设置页）`
      : '这个会话跟设置页的模型配置走（助理对话用途 / 全局默认）。';
  });

  function newSession() {
    const made = sessionsStore.create(userId);
    sessions = sessionsStore.load(userId);
    currentId = made.id;
    renderSessions(); renderThread();
    el.querySelector('[data-studio-input]')?.focus();
  }

  workspace.addEventListener('click', (e) => {
    if (e.target.closest('[data-new-session]')) { newSession(); return; }
    const pick = e.target.closest('[data-sess]');
    if (pick) {
      currentId = pick.dataset.sess;
      renderSessions(); renderThread();
      el.querySelector('[data-studio-input]')?.focus();
    }
  });

  el.querySelector('[data-quick]').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-q]');
    if (!b) return;
    const input = el.querySelector('[data-studio-input]');
    if (input) { input.value = b.dataset.q; input.focus(); }
    stateEl.innerHTML = '已把任务填进输入框，点发送即可 · 回答里的 [题N] 点开就地看原题';
  });

  /* ---------- 对话气泡（有身份、出处就地展开） ---------- */
  function addBubble(role, html, { scroll = true } = {}) {
    const box = document.createElement('div');
    box.className = `ai-msg ${role === 'user' ? 'me' : 'ai'}`;
    box.innerHTML = `<div class="ai-av">${role === 'user' ? '我' : '✦'}</div>`
      + `<div class="ai-bubble"><div class="ai-who">${role === 'user' ? '你' : 'AI 助理'}</div><div class="ai-text"></div></div>`;
    box.querySelector('.ai-text').innerHTML = html;
    chatLog.appendChild(box);
    if (scroll) chatLog.scrollTop = chatLog.scrollHeight;
    return box;
  }

  function citeChips(refs) {
    if (!Array.isArray(refs) || !refs.length) return '';
    const chips = refs.map((r) => {
      const p = stemPreview(String(r.stem || ''));
      return `<button type="button" class="ai-cite" data-cite="${esc(r.id)}" data-n="${Number(r.n) || 1}" title="点开就地看原题">题${Number(r.n) || 1} · ${esc(p.text)}${p.more ? '…' : ''}</button>`;
    }).join('');
    return `<div class="ai-cites">${chips}</div>`;
  }

  /** 点出处：在气泡内展开题目卡（复用 explain 数据），不跳到页底、不滚走。 */
  function bindCites(scope) {
    scope.querySelectorAll('[data-cite]').forEach((b) => {
      if (b.dataset.bound === '1') return;
      b.dataset.bound = '1';
      b.addEventListener('click', async () => {
        const holder = b.closest('.ai-cites') || b.parentElement;
        const old = holder.querySelector('[data-inline-q]');
        if (old && old.dataset.for === b.dataset.cite) { old.remove(); return; }
        old?.remove();
        const card = document.createElement('div');
        card.className = 'ai-inline-q';
        card.dataset.inlineQ = b.dataset.cite;
        card.dataset.for = b.dataset.cite;
        card.innerHTML = '<div class="hint">正在展开原题…</div>';
        holder.appendChild(card);
        try {
          const x = await assistant.explain(b.dataset.cite);
          card.innerHTML = `<div class="ai-inline-q-head">题${esc(b.dataset.n)} · 题库原题<button type="button" class="ai-inline-x" aria-label="收起">×</button></div>
            <div class="ai-qstem">${renderMod.mathStr(x.stem)}</div>
            ${x.options?.length ? `<div class="ai-qopts">${x.options.map((o) => `<div>${renderMod.mathStr(o)}</div>`).join('')}</div>` : ''}
            <div class="ai-qans">答案：${renderMod.mathStr(x.answer || '（未填）')}</div>
            ${x.solution ? `<div class="ai-qsol">解析：${renderMod.mathStr(x.solution)}</div>` : ''}
            ${x.concepts?.length ? `<div class="ai-qknow">知识点：${x.concepts.map(esc).join('、')}</div>` : ''}`;
          card.querySelector('.ai-inline-x')?.addEventListener('click', () => card.remove());
        } catch (e) {
          card.innerHTML = `<div class="hint">原题展开失败：${esc(humanError(e))}</div>`;
        }
      });
    });
  }

  function renderThread() {
    chatLog.innerHTML = '';
    const sess = current();
    if (!sess.messages.length) {
      chatLog.innerHTML = '<div class="ai-empty">想问什么就问，回答会标出题库出处，点一下就地看原题。<br>出卷 / 换题 / 导出 → 组卷页；讲评包 → 试卷讲评页；备课教案 → 讲义页；材料变题 → 录题页。这些能力已就地到各自工作流。</div>';
      return;
    }
    for (const m of sess.messages) {
      let html;
      if (m.role === 'user') html = esc(m.text);
      else {
        html = `<div>${renderMod.mathStr(m.text)}</div>${citeChips(m.refs)}`
          + (m.demo ? `<div class="hint" style="margin-top:6px">${m.error ? `AI 这一步没成功（${esc(m.error)}），先给你本地演示回答` : '本地演示回答（没连 AI）'}</div>` : '')
          + (m.model && !m.demo ? `<div class="hint" style="margin-top:4px">模型：${esc(m.model)}</div>` : '');
      }
      const box = addBubble(m.role, html, { scroll: false });
      bindCites(box);
    }
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  /** 对话主线：从同一个输入框接过来的一句话，全程只在这里产出回答。 */
  async function askAssistant(query) {
    const q = String(query ?? '').trim();
    if (!q || stateEl.dataset.busy === '1') return;
    stateEl.dataset.busy = '1';
    stateEl.textContent = '正在你题库里找相关题…';
    const sess = current();
    const atId = currentId;
    const hist = sessionsStore.historyOf(sess.messages);
    sessions = sessionsStore.append(userId, sess.id, { role: 'user', text: q });
    if (atId === currentId) addBubble('user', esc(q));
    const wait = atId === currentId
      ? addBubble('assistant', '<span class="hint">正在生成回答…</span>')
      : null;
    if (wait) createProgress(wait.querySelector('.ai-text')).busy('正在理解你的问题、翻题库…');

    try {
      // 先用倒排召回顾问题号，再按题号取这一小批题目全文（不再读全库）
      const ids = await search.candidateIds({ keyword: q, limit: 200 }).catch(() => null);
      const rows = ids === null
        ? (await data.list('question', { limit: 3000 })).rows
        : await data.getMany('question', ids);
      const refs = chat.retrieveQuestions(rows, q, { limit: chat.DEFAULT_REFS });
      stateEl.textContent = refs.length
        ? `从你题库里找到 ${refs.length} 道相关题，正在生成回答…`
        : '题库里没找到相关题，助理会明说这一点。';
      const r = await chat.getChatReply({
        query: q, refs, history: hist, modelId: sessionModels.get(atId) || '',
      });
      const cited = chat.citationsOf(r.text, refs);
      const shown = cited.length ? cited : refs;
      if (wait) {
        wait.querySelector('.ai-text').innerHTML = `<div>${renderMod.mathStr(r.text)}</div>${citeChips(shown)}`
          + (r.demo ? `<div class="hint" style="margin-top:6px">${r.error ? `AI 这一步没成功（${esc(r.error)}），先给你本地演示回答` : '本地演示回答（没连 AI）'}</div>` : '')
          + (r.model && !r.demo ? `<div class="hint" style="margin-top:4px">模型：${esc(r.model)}</div>` : '');
        bindCites(wait);
      }
      sessions = sessionsStore.append(userId, sess.id, {
        role: 'assistant', text: r.text, refs: shown, model: r.model, demo: r.demo, error: r.error,
      });
      stateEl.textContent = cited.length
        ? `本回答引用了你题库的 ${cited.length} 道题（点出处就地看原题）。数值答案以题库为准，未录入的按「待人工核对」处理。`
        : '数值答案以题库为准，未录入的按「待人工核对」处理。';
      renderSessions();
    } catch (e) {
      const msg = humanError(e);
      if (wait) wait.querySelector('.ai-text').innerHTML = `<span style="color:#b42318">这一步没成功：${esc(msg)}</span>`;
      sessions = sessionsStore.append(userId, sess.id, { role: 'assistant', text: `这一步没成功：${msg}` });
      stateEl.textContent = '可以再问一次；反复失败请检查「配置 AI」里的接入状态。';
      renderSessions();
    } finally {
      delete stateEl.dataset.busy;
    }
  }

  /* ---------- 班级诊断：结果作为一条助理消息进对话，不再单独平铺一张卡 ---------- */
  el.querySelector('[data-insight]').addEventListener('click', async () => {
    insightOut.hidden = false;
    insightOut.textContent = '分析中…';
    try {
      const r = await assistant.classInsight();
      insightOut.hidden = true;
      const sess = current();
      sessions = sessionsStore.append(userId, sess.id, { role: 'assistant', text: r.text });
      renderThread(); renderSessions();
    } catch (e) {
      insightOut.textContent = humanError(e);
    }
  });

  /* ---------- 备课任务：十项能力仍是同一套 studio，收进「更多」；单一输入框由它统一绑定 ---------- */
  bindStudio(el, {
    showExplain: (id) => {
      // 工作台里点题目：在对话区就地展开一张题卡，不跳页。
      const sess = current();
      sessions = sessionsStore.append(userId, sess.id, { role: 'assistant', text: '你要看的是这道题：', refs: [{ n: 1, id, stem: '' }] });
      renderThread(); renderSessions();
      chatLog.scrollTop = chatLog.scrollHeight;
      const cites = chatLog.querySelectorAll('[data-cite]');
      cites[cites.length - 1]?.click(); // 工作台点题 → 对话区直接展开，不用再点一次
      chatLog.scrollTop = chatLog.scrollHeight;
    },
    isQuestion,
    // 问句直接进对话主线；无参数时（旧调用方）只做聚焦。
    focusChat: (text) => {
      if (text) { askAssistant(text); return; }
      const input = el.querySelector('[data-studio-input]');
      input?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      input?.focus?.();
    },
  });

  renderSessions();
  renderThread();
}
