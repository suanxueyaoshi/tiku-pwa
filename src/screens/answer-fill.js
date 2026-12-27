// 补答案工作台：缺答案/缺解析队列，AI 候选（只入草稿不入题库），粘贴拆分，人工核实后保存并下一题
import * as bank from '../modules/bank/index.js';
import * as answerAi from '../modules/bank/answer-ai.js';
import { toastError, confirmAction } from '../ui/action.js';
import * as auth from '../modules/auth/index.js';
import * as renderMod from '../modules/render/index.js';
import { toast, toastAction, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { splitAnswerText } from '../modules/bank/answer-paste.js';
import { createProgress } from '../ui/progress.js';
import { subjectOptionsHtml, ALL_SUBJECTS, displaySubject } from '../modules/subject/index.js';
import { createQuestionEditor } from './bank/question-editor.js';
import { loadChapters } from './bank/chapter-wire.js';

export const meta = { id: 'answer-fill', title: '补答案', group: '备课', badge: '缺答案/缺解析' };

const state = {
  mode: 'all', subject: ALL_SUBJECTS, model: '', list: [], idx: 0, done: 0,
  candidate: null, generating: false,
};

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  el.innerHTML = `
    <div class="row" style="margin-bottom:10px">
      <h1 class="h1" style="margin:0">补答案</h1>
      <span class="badge" data-count></span>
      <span class="spacer"></span>
      <button class="btn" data-back>回题库</button>
    </div>
    <p class="lede">只列自己的题。可让 AI 先给候选（<b>不会自动入库</b>），你核实后点「确认入库」才写回题库；粘贴豆包结果也能自动拆成答案/解析。</p>
    <div class="row" style="gap:6px;margin-bottom:10px"><b>学科</b><select data-subject style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit">${subjectOptionsHtml(state.subject, { includeAll: true })}</select>
      <button class="btn btn-xs" data-mode="all">全部</button>
      <button class="btn btn-xs" data-mode="answer">只缺答案</button>
      <button class="btn btn-xs" data-mode="solution">只缺解析</button>
      <span class="spacer"></span>
      <span class="hint" data-progress></span>
    </div>
    <div class="card" data-main></div>
    <div data-editor hidden></div>`;
  const main = el.querySelector('[data-main]');
  // 复用题库/录题页同一个题目编辑器（右侧抽屉，不盖左侧导航）
  const editorHost = el.querySelector('[data-editor]');
  const editorState = { editing: null, chapters: [] };
  const editor = createQuestionEditor({
    host: editorHost,
    state: editorState,
    refresh: () => load(),
    onClose: () => { main.hidden = false; paint(); },
  });
  async function load() {
    state.list = await bank.answerQueue({ mode: state.mode, subject: state.subject });
    state.idx = Math.min(state.idx, Math.max(0, state.list.length - 1));
    state.candidate = null;
    paint();
  }
  function paint() {
    el.querySelector('[data-count]').textContent = `${state.list.length} 题待补`;
    el.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('btn-primary', b.dataset.mode === state.mode));
    el.querySelector('[data-progress]').textContent = state.list.length ? `第 ${state.idx + 1} / ${state.list.length} 题 · 本次已补 ${state.done}` : '';
    const q = state.list[state.idx];
    if (!q) { main.innerHTML = '<p class="hint" style="margin:0">队列空了 🎉</p>'; return; }
    const p = q.parts?.[0] ?? {};
    const c = state.candidate;
    const flagHtml = c ? '<span class="badge" style="background:#f3edff;color:#7c3aed">AI 候选 · 未入库</span>' : '';
    // 2026-11-18 布局：左栏题目在上、答案在下（按钮挪到答案区右上角），右栏实时预览。
    // 所有 data-* 钩子原样保留，下面的事件绑定一行没改。
    main.innerHTML = `<div style="display:grid;grid-template-columns:1.1fr .9fr;gap:14px" data-grid>
      <div>
        <div class="row" style="gap:6px;margin-bottom:6px">
          <span class="hint">${esc(q.type || '')} ${q.no ? '· 第 ' + esc(q.no) + ' 题' : ''}</span>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-edit-q title="题干、选项、题型写错了，点这里改题目">✎ 改题目</button>
          <button class="btn btn-xs danger" data-del-q title="这题不要了，删除后进回收站，可恢复">删除这道题</button>
        </div>
        <div style="font-size:var(--f-md);line-height:2">${renderMod.mathStr(q.stem ?? '')}</div>
        ${(q.options ?? []).length ? `<div style="margin-top:8px">${(q.options ?? []).map((o) => `<div>${renderMod.mathStr(o)}</div>`).join('')}</div>` : ''}
        <div class="row" style="gap:6px;margin-top:12px;flex-wrap:wrap">
          <button class="btn btn-xs" data-ai-gen>AI 生成候选</button>
          <select data-ai-model style="padding:5px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">${answerAi.candidateModelOptions(state.model)}</select>
          <span class="hint" data-ai-state>${c ? '候选已生成，待核实' : '尚未生成'}</span>
        </div>
        <div data-ai-progress></div>
        <div style="border-top:1px dashed var(--line);margin:14px 0 12px"></div>
        <div class="row" style="gap:6px;margin-bottom:6px;flex-wrap:wrap;align-items:center">
          <div class="hint">答案 <span data-ai-flag>${flagHtml}</span></div>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-paste>粘贴并拆分</button><button class="btn btn-xs" data-clear>清空</button><button class="btn btn-xs" data-skip>跳过</button><button class="btn btn-primary btn-xs" data-save-next>确认入库并下一题</button>
        </div>
        <label style="display:block;margin-bottom:8px"><input data-a value="${esc(c?.answer ?? p.answer ?? '')}" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid ${c ? '#c4b5fd' : 'var(--line)'};border-radius:10px;font:inherit"></label>
        <label style="display:block"><div class="hint">解析</div><textarea data-s rows="9" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid ${c ? '#c4b5fd' : 'var(--line)'};border-radius:10px;font:inherit;resize:vertical">${esc(c?.solution ?? p.solution ?? '')}</textarea></label>
      </div>
      <div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--surface)">
        <div class="hint">实时预览</div><div data-live style="font-size:var(--f-md);line-height:2;margin-top:4px"></div>
      </div>
    </div>`;
    const a = main.querySelector('[data-a]'); const sol = main.querySelector('[data-s]');
    const flag = main.querySelector('[data-ai-flag]');
    const aiState = main.querySelector('[data-ai-state]');
    function live() {
      main.querySelector('[data-live]').innerHTML = `${a.value.trim() ? `<div style="color:#067647"><b>答案：</b>${renderMod.mathStr(a.value)}</div>` : ''}${sol.value.trim() ? `<div style="margin-top:6px"><b>解析：</b>${renderMod.mathStr(sol.value)}</div>` : ''}`;
    }
    function clearCandidate() {
      state.candidate = null;
      flag.innerHTML = '';
      a.style.borderColor = 'var(--line)';
      sol.style.borderColor = 'var(--line)';
      aiState.textContent = '尚未生成';
    }
    a.addEventListener('input', live); sol.addEventListener('input', live); live();
    main.querySelector('[data-ai-model]').addEventListener('change', (e) => { state.model = e.target.value; });
    async function generate() {
      if (state.generating) return;
      state.generating = true;
      const btn = main.querySelector('[data-ai-gen]');
      btn.disabled = true; btn.textContent = '生成中…'; aiState.textContent = '模型正在作答…';
      const genP = createProgress(main.querySelector('[data-ai-progress]'));
      genP.busy('AI 正在作答…（首次约 10~30 秒）');
      try {
        const cand = await answerAi.generateCandidate(q, state.model, ({ attempt, max }) => {
          // 明确告诉老师：还是你选的那个模型在重试，没有偷偷换模型
          aiState.textContent = `第 ${attempt} 次没成功，正在用同一模型重试（${attempt + 1}/${max}）…`;
          btn.textContent = `重试中 ${attempt + 1}/${max}`;
        });
        state.candidate = cand;
        a.value = cand.answer; sol.value = cand.solution;
        a.style.borderColor = '#c4b5fd'; sol.style.borderColor = '#c4b5fd';
        flag.innerHTML = '<span class="badge" style="background:#f3edff;color:#7c3aed">AI 候选 · 未入库</span>';
        // 2026-11-18：AI 候选对照卡删掉，模型/置信度/重试/限流信息挪到这行状态提示，
        // 免得「所选模型被限流、实际换了模型」这种要紧话没人看见。
        const retryNote = cand.attempts > 1 ? ` · 已用同一模型自动重试 ${cand.attempts - 1} 次` : '';
        // 限流弹框：老师点了「同意切换」，如实说明换成谁了（不是静默降级）
        const switched = cand.switchedFrom && cand.switchedTo;
        const metaText = (switched
          ? `按你同意，已从限流模型切到 ${cand.model || '备用模型'} 作答`
          : cand.fallback
            ? `所选模型限流，实际 ${cand.model || '默认'} 作答`
            : `模型 ${cand.model || '默认'}`) + ` · 置信度 ${Math.round(cand.confidence * 100)}%${retryNote}`;
        aiState.textContent = metaText;
        genP.done('候选已生成，请核对');
        live();
        toast(switched ? '已按你同意切换模型作答，请核对' : cand.fallback ? '你选的模型被限流，已换模型作答，请核对' : '候选已填入，核对后点「确认入库」');
      } catch (e) {
        aiState.textContent = '生成失败，题目保持空白';
        genP.fail('生成失败，题目保持空白');
        toastError(e);
      } finally {
        state.generating = false;
        btn.disabled = false; btn.textContent = 'AI 生成候选';
      }
    }
    main.querySelector('[data-ai-gen]').addEventListener('click', generate);

    // 题目本身写错了：复用共用编辑器改题干/选项/题型/知识点，不必回题库找
    async function openEditor() {
      const p = q.parts?.[0] ?? {};
      editorState.editing = {
        id: q.id, subject: displaySubject(q.subject), type: q.type,
        stem: q.stem ?? '', answer: p.answer ?? '', score: p.score ?? 5,
        solution: p.solution ?? '', optionsText: (q.options ?? []).join('\n'),
        images: q.images ?? [], difficulty: q.difficulty ?? 'medium',
        grade: q.grade ?? '', source: q.source ?? '',
        year: q.year ?? '', examType: q.examType ?? '', region: q.region ?? '',
        conceptIds: q.conceptIds ?? [], chapterPath: q.chapterPath ?? '',
        tags: (q.tags ?? []).join(','), visibility: q.visibility ?? 'private',
      };
      if (!editorState.chapters.length) editorState.chapters = await loadChapters();
      if (state.candidate) toast('基于旧题干的 AI 候选已作废，请在编辑器里核对答案');
      state.candidate = null;
      main.hidden = true;
      editor.paint();
      editorHost.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    main.querySelector('[data-edit-q]').addEventListener('click', openEditor);

    // 2026-11-18：这题不要了就直接删。走题库同一条 bank.remove（进回收站，可恢复），
    // 删完从待补队列拿掉并跳下一题；给「撤销」按钮，别让手滑变成不可逆。
    main.querySelector('[data-del-q]').addEventListener('click', async () => {
      const ok = await confirmAction(
        '删除这道题？\n\n会移到回收站，可以恢复。删完自动跳到下一题。',
        { title: '删除题目', okText: '删除' },
      );
      if (!ok) return;
      try {
        const res = await bank.remove(q.id);
        state.candidate = null;
        state.list.splice(state.idx, 1);
        state.idx = Math.min(state.idx, Math.max(0, state.list.length - 1));
        paint();
        toastAction(
          res.references.length
            ? `已移到回收站（仍被 ${res.references.length} 处引用）`
            : '已移到回收站',
          [{
            label: '撤销',
            primary: true,
            onClick: async () => {
              try {
                const restored = await bank.restore(q.id);
                await load();
                toast(restored.indexPending ? '已恢复，但搜索索引暂未更新（已记为待补）' : '已恢复', restored.indexPending ? 6000 : 3000);
              } catch (err) { toastError(err); }
            },
          }],
        );
      } catch (err) { toastError(err); }
    });

    async function save(next) {
      try {
        const meta = state.candidate ? { model: state.candidate.model, confidence: state.candidate.confidence } : null;
        await bank.applyAnswer(q.id, {
          answer: a.value, solution: sol.value,
          source: meta ? 'ai-verified' : 'manual',
          aiMeta: meta,
        });
        state.done += 1;
        state.candidate = null;
        if (next) { state.list.splice(state.idx, 1); state.idx = Math.min(state.idx, Math.max(0, state.list.length - 1)); paint(); }
        else { toast('已保存'); paint(); }
      } catch (e) { toastError(e); }
    }
    main.querySelector('[data-save-next]').addEventListener('click', () => save(true));
    main.querySelector('[data-skip]').addEventListener('click', () => {
      state.candidate = null;
      state.idx = (state.idx + 1) % Math.max(1, state.list.length); paint();
    });
    main.querySelector('[data-clear]').addEventListener('click', () => {
      a.value = ''; sol.value = ''; clearCandidate(); live();
    });
    main.querySelector('[data-paste]').addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        const r = splitAnswerText(text);
        if (r.answer) a.value = r.answer;
        if (r.solution) sol.value = r.solution;
        clearCandidate();
        aiState.textContent = '已粘贴，请核对';
        live();
        toast('已拆分，请核对');
      } catch { toast('浏览器不允许读剪贴板，请手动粘贴到解析框', 5000); }
    });
    // 用 onkeydown 覆盖而不是 addEventListener，避免每翻一题重复绑定导致多次保存
    main.onkeydown = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(true); } };
  }
  el.querySelector('[data-back]').addEventListener('click', () => goScreen('bank'));
  // 只绑一次：以前放在 paint() 里，每翻一题就多绑一个监听器
  el.querySelector('[data-subject]')?.addEventListener('change', (e) => { state.subject = e.target.value; state.idx = 0; load(); });
  el.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { state.mode = b.dataset.mode; state.idx = 0; load(); }));
  await load();
}
