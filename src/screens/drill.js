// 刷题：学生自己挑知识点 → 一次一题 → 立刻判对错 → 错题重练
import * as drill from '../modules/drill/index.js';
import { toastError } from '../ui/action.js';
import * as bank from '../modules/bank/index.js';
import * as concept from '../modules/concept/index.js';
import * as renderMod from '../modules/render/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { subjectOptionsHtml, ALL_SUBJECTS } from '../modules/subject/index.js';

export const meta = {
  id: 'drill',
  title: '刷题',
  group: '作业与学情',
  badge: '自己练',
  icon: '练',
};


const state = {
  setup: { conceptIds: [], difficulty: '', type: '', count: 10, mode: 'random', subject: ALL_SUBJECTS },
  session: null,     // { attemptId, questions, index }
  result: null,      // { correct, expected, answer, solution, reason }
  stat: { right: 0, wrong: 0 },
  shownAt: 0,        // 这题出现的时间，用来记「做了多久」
};

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  // 从知识地图点「去练这个知识点」带过来的范围
  try {
    const raw = localStorage.getItem('tiku.drill.preset');
    if (raw) {
      const p = JSON.parse(raw);
      if (Array.isArray(p?.conceptIds) && p.conceptIds.length) {
        state.setup.mode = 'concept';
        state.setup.conceptIds = [...new Set(p.conceptIds)];
      }
      localStorage.removeItem('tiku.drill.preset');
    }
  } catch { /* 坏数据不影响正常刷题 */ }

  el.innerHTML = `
    <div class="row" style="margin-bottom:10px">
      <h1 class="h1" style="margin:0">刷题</h1>
      <span class="badge" data-info>挑知识点，一次一题</span>
      <span class="spacer"></span>
      <button class="btn" data-restart hidden>重新选范围</button>
    </div>
    <div class="card" data-setup></div>
    <div data-run hidden></div>`;

  el.querySelector('[data-restart]').addEventListener('click', () => {
    state.session = null;
    state.result = null;
    el.querySelector('[data-run]').hidden = true;
    el.querySelector('[data-setup]').hidden = false;
    el.querySelector('[data-restart]').hidden = true;
    paintSetup();
  });

  await paintSetup();

  // 今日计划带过来的题：跳过选范围，直接从第一题开始
  try {
    const raw = localStorage.getItem('tiku.drill.session');
    if (raw) {
      const p = JSON.parse(raw);
      localStorage.removeItem('tiku.drill.session');
      if (Array.isArray(p?.questionIds) && p.questionIds.length) {
        const r = await drill.startByIds(p.questionIds, { title: p.title || '今日计划' });
        if (r.count) {
          state.session = { ...r, index: 0 };
          state.result = null;
          state.stat = { right: 0, wrong: 0 };
          el.querySelector('[data-setup]').hidden = true;
          el.querySelector('[data-run]').hidden = false;
          el.querySelector('[data-restart]').hidden = false;
          paintQuestion();
        } else {
          toast('计划里的题暂时找不到了，先自己挑范围练', 4000);
        }
      }
    }
  } catch { /* 坏数据就当没有 */ }

  /* ---------------- 选题范围 ---------------- */
  async function paintSetup() {
    const host = el.querySelector('[data-setup]');
    const concepts = await concept.list().catch(() => []);
    const q = state.setup;

    host.innerHTML = `
      <h2 style="margin:0 0 8px">选范围</h2>
      <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:10px">
        <label class="row" style="gap:6px;font-size:var(--f-sm)">
          <input type="radio" name="mode" value="random" ${q.mode === 'random' ? 'checked' : ''}> 随机刷
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm)">
          <input type="radio" name="mode" value="concept" ${q.mode === 'concept' ? 'checked' : ''}> 按知识点刷
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm)">
          <input type="radio" name="mode" value="wrong" ${q.mode === 'wrong' ? 'checked' : ''}> 错题重练
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm)">
          <input type="radio" name="mode" value="review" ${q.mode === 'review' ? 'checked' : ''}> 今日复习
        </label>
      </div>

      <div data-concept-box ${q.mode === 'concept' ? '' : 'hidden'} style="margin-bottom:10px">
        ${concepts.length ? `
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">选知识点（可多选，不选=全部）</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${concepts.map((c) => `<label class="badge" style="cursor:pointer;padding:6px 10px">
              <input type="checkbox" data-cid="${esc(c.id)}" ${q.conceptIds.includes(c.id) ? 'checked' : ''} style="margin-right:6px">${esc(c.name)}
            </label>`).join('')}
          </div>` : '<p style="color:var(--ink-3);font-size:var(--f-sm);margin:0">还没有知识点。可以先「随机刷」，或让老师先标知识点。</p>'}
      </div>

      <div class="row" style="gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <label class="row" style="gap:6px;font-size:var(--f-sm)">
          难度
          <select data-diff style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
            <option value="">不限</option>
            <option value="easy" ${q.difficulty === 'easy' ? 'selected' : ''}>易</option>
            <option value="medium" ${q.difficulty === 'medium' ? 'selected' : ''}>中</option>
            <option value="hard" ${q.difficulty === 'hard' ? 'selected' : ''}>难</option>
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm)">
          题型
          <select data-type style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
            <option value="">不限</option>
            <option value="choice" ${q.type === 'choice' ? 'selected' : ''}>单选</option>
            <option value="multi" ${q.type === 'multi' ? 'selected' : ''}>多选</option>
            <option value="fill" ${q.type === 'fill' ? 'selected' : ''}>填空</option>
            <option value="solve" ${q.type === 'solve' ? 'selected' : ''}>解答</option>
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm)">
          学科
          <select data-subject title="只抽这个学科的题" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">${subjectOptionsHtml(q.subject, { includeAll: true })}</select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm)">
          题数
          <input data-count type="number" min="1" max="50" value="${q.count}"
            style="width:70px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit">
        </label>
      </div>

      <div class="row" style="gap:8px">
        <button class="btn btn-primary" data-start>开始刷题</button>
        <button class="btn" data-pick-paper>直接做题（整卷）</button>
      </div>`;

    host.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => {
      q.mode = r.value;
      host.querySelector('[data-concept-box]').hidden = q.mode !== 'concept';
    }));
    host.querySelectorAll('[data-cid]').forEach((cb) => cb.addEventListener('change', () => {
      const id = cb.dataset.cid;
      q.conceptIds = cb.checked ? [...new Set([...q.conceptIds, id])] : q.conceptIds.filter((x) => x !== id);
    }));
    host.querySelector('[data-diff]').addEventListener('change', (e) => { q.difficulty = e.target.value; });
    host.querySelector('[data-type]').addEventListener('change', (e) => { q.type = e.target.value; });
    host.querySelector('[data-subject]')?.addEventListener('change', (e) => { q.subject = e.target.value; });
    host.querySelector('[data-count]').addEventListener('change', (e) => { q.count = Number(e.target.value) || 10; });
    host.querySelector('[data-pick-paper]').addEventListener('click', () => goScreen('student'));
    host.querySelector('[data-start]').addEventListener('click', startRun);
  }

  /* ---------------- 开一轮 ---------------- */
  async function startRun() {
    const btn = el.querySelector('[data-start]');
    btn.disabled = true;
    try {
      const q = state.setup;
      const r = await drill.start({
        mode: q.mode,
        conceptIds: q.mode === 'concept' ? q.conceptIds : [],
        difficulty: q.difficulty,
        type: q.type,
        count: q.count,
        subject: q.subject,
      });
      if (!r.count) {
        toast(q.mode === 'wrong' ? '还没有错题。先做几道再回来' : q.mode === 'review' ? '今天没有到期复习的题；明天再来' : '这个范围里没有题，换个条件试试', 4000);
        btn.disabled = false;
        return;
      }
      state.session = { ...r, index: 0 };
      state.result = null;
      state.stat = { right: 0, wrong: 0 };
      el.querySelector('[data-setup]').hidden = true;
      el.querySelector('[data-run]').hidden = false;
      el.querySelector('[data-restart]').hidden = false;
      paintQuestion();
    } catch (err) { toastError(err); }
    btn.disabled = false;
  }

  /* ---------------- 一题一屏 ---------------- */
  function paintQuestion() {
    const host = el.querySelector('[data-run]');
    const s = state.session;
    const q = s.questions[s.index];
    if (!q) { paintSummary(); return; }
    state.shownAt = Date.now();   // 计时从题目出现开始

    const total = s.questions.length;
    el.querySelector('[data-info]').textContent = `第 ${s.index + 1} / ${total} 题`;

    host.innerHTML = `
      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <span class="badge">第 ${s.index + 1} 题</span>
          <span class="badge">${q.type === 'choice' ? '单选' : q.type === 'multi' ? '多选' : q.type === 'fill' ? '填空' : q.type === 'solve' ? '解答' : esc(q.type ?? '')}</span>
          <span class="badge ${q.difficulty === 'easy' ? 'ok' : q.difficulty === 'hard' ? 'bad' : ''}">
            ${q.difficulty === 'easy' ? '易' : q.difficulty === 'hard' ? '难' : '中'}
          </span>
          <span class="spacer"></span>
          <span style="font-size:var(--f-sm);color:var(--ink-3)">✓ ${state.stat.right}　✗ ${state.stat.wrong}</span>
        </div>

        <div style="font-size:var(--f-md);line-height:2">${renderMod.mathStr(q.stem ?? '')}</div>
        ${(q.tables ?? []).map((tb) => renderMod.tableHtml(tb.rows, { spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows })).join('')}
        ${(q.images ?? []).map((src) => `<img class="q-img" src="${esc(src)}" alt="题图" loading="lazy">`).join('')}

        <div data-answer-area style="margin-top:12px">
          ${answerArea(q)}
        </div>

        <div data-feedback hidden style="margin-top:12px"></div>

        <div class="row" style="gap:8px;margin-top:14px">
          <button class="btn btn-primary" data-submit>提交</button>
          <button class="btn" data-skip>跳过</button>
          <span class="spacer"></span>
          <button class="btn" data-next hidden>下一题 →</button>
          <button class="btn" data-end hidden>看结果</button>
        </div>
      </div>`;

    bindAnswer(q);
    host.querySelector('[data-submit]').addEventListener('click', () => submit(q));
    host.querySelector('[data-skip]').addEventListener('click', () => { state.session.index++; state.result = null; paintQuestion(); });
    host.querySelector('[data-next]').addEventListener('click', () => { state.session.index++; state.result = null; paintQuestion(); });
    host.querySelector('[data-end]').addEventListener('click', () => paintSummary());
  }

  function answerArea(q) {
    if ((q.options ?? []).length) {
      const multi = q.type === 'multi';
      return `<div style="display:flex;flex-direction:column;gap:6px">
        ${(q.options ?? []).map((o, i) => {
          const L = String.fromCharCode(65 + i);
          const text = String(o).replace(/^\s*[A-D][．.、]\s*/, '');
          return `<label class="btn" style="text-align:left;padding:10px 12px;cursor:pointer">
            <input type="${multi ? 'checkbox' : 'radio'}" name="opt" value="${L}" style="margin-right:8px">${L}． ${renderMod.mathStr(text)}
          </label>`;
        }).join('')}
      </div>`;
    }
    return `<textarea data-text rows="3" placeholder="在这里作答（填空题写答案；解答题可简写）"
      style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical"></textarea>`;
  }

  function bindAnswer() { /* 选项用原生 input，不需要额外绑定 */ }

  function readAnswer() {
    const host = el.querySelector('[data-run]');
    const picked = [...host.querySelectorAll('input[name="opt"]:checked')].map((x) => x.value);
    if (picked.length) return picked.join('');
    const ta = host.querySelector('[data-text]');
    return ta ? ta.value : '';
  }

  /* ---------------- 判分与反馈 ---------------- */
  const CONF_LABEL = { sure: '会', unsure: '不确定', guess: '猜' };
  const CAUSE_LABEL = { concept: '概念', calc: '计算', read: '审题', method: '思路', time: '时间' };

  /** 可选信号：不点也能下一题；点了才记，用来判断「是不会、是慢、还是粗心」 */
  function signalHtml(r) {
    return `<div data-signals style="margin-top:10px;display:flex;flex-direction:column;gap:8px">
      <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
        <span style="font-size:var(--f-xs);color:var(--ink-3)">当时你觉得</span>
        ${Object.entries(CONF_LABEL).map(([k, v]) => `<button class="btn btn-xs" data-conf="${k}">${v}</button>`).join('')}
      </div>
      ${r.correct === false ? `<div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
        <span style="font-size:var(--f-xs);color:var(--ink-3)">错在哪</span>
        ${Object.entries(CAUSE_LABEL).map(([k, v]) => `<button class="btn btn-xs" data-cause="${k}">${v}</button>`).join('')}
      </div>` : ''}
      <div class="hint" style="font-size:var(--f-xs)">可不点；只记在你自己名下，用来安排后面的练习。</div>
    </div>`;
  }

  function bindSignals(fb, q) {
    fb.querySelectorAll('[data-conf], [data-cause]').forEach((b) => b.addEventListener('click', async () => {
      const conf = b.dataset.conf;
      const patch = conf ? { confidence: conf } : { errorCause: b.dataset.cause };
      const group = conf ? '[data-conf]' : '[data-cause]';
      fb.querySelectorAll(group).forEach((x) => x.classList.toggle('btn-primary', x === b));
      try { await drill.tag(state.session.attemptId, q.id, patch); }
      catch { b.classList.remove('btn-primary'); }
    }));
  }

  async function submit(q) {
    const value = readAnswer();
    if (!String(value).trim()) { toast('先作答再提交'); return; }
    const btn = el.querySelector('[data-submit]');
    btn.disabled = true;
    try {
      const durationMs = state.shownAt ? Math.max(0, Date.now() - state.shownAt) : undefined;
      const r = await drill.answer(state.session.attemptId, q.id, value, 5, { durationMs });
      state.result = r;
      if (r.correct === true) state.stat.right++;
      else if (r.correct === false) state.stat.wrong++;

      const fb = el.querySelector('[data-feedback]');
      fb.hidden = false;
      const tone = r.correct === true ? '#067647' : r.correct === false ? '#b42318' : '#9a3412';
      const bg = r.correct === true ? '#ecfdf3' : r.correct === false ? '#fef3f2' : '#fff7ed';
      fb.innerHTML = `
        <div style="padding:12px 14px;border-radius:10px;background:${bg};color:${tone}">
          <div style="font-weight:700;margin-bottom:6px">
            ${r.correct === true ? '✓ 答对了' : r.correct === false ? '✗ 答错了' : '这道题需要老师判'}
          </div>
          ${r.correct === false ? `<div>正确答案：<b>${renderMod.mathStr(r.answer || r.expected || '（无）')}</b></div>` : ''}
          ${r.solution ? `<div style="margin-top:8px;color:var(--ink-2)"><b>解析：</b>${renderMod.mathStr(r.solution)}</div>` : ''}
        </div>
        ${signalHtml(r)}`;

      // 作答信号：可选、不打断；点了才记，用来判断「是不会、是慢、还是粗心」
      bindSignals(fb, q);

      // 作答区冻结，按钮换掉
      el.querySelectorAll('[data-answer-area] input, [data-answer-area] textarea').forEach((x) => { x.disabled = true; });
      btn.hidden = true;
      el.querySelector('[data-skip]').hidden = true;
      const last = state.session.index >= state.session.questions.length - 1;
      el.querySelector(last ? '[data-end]' : '[data-next]').hidden = false;
    } catch (err) { toastError(err); }
    btn.disabled = false;
  }

  /* ---------------- 一轮结束 ---------------- */
  async function paintSummary() {
    const host = el.querySelector('[data-run]');
    const s = state.session;
    let stat = { right: state.stat.right, wrong: state.stat.wrong, answered: s.index + 1 };
    try { const p = await drill.progress(s.attemptId); stat = { ...p, answered: p.answered }; } catch { /* 用本地计数 */ }
    try { await drill.finish(s.attemptId); } catch { /* 交卷失败不挡结果 */ }

    const total = s.questions.length;
    const rate = stat.answered ? Math.round((stat.right / Math.max(1, stat.right + stat.wrong)) * 100) : 0;
    el.querySelector('[data-info]').textContent = `这一轮：${total} 题`;

    host.innerHTML = `
      <div class="card">
        <h2 style="margin:0 0 10px">这一轮结束了</h2>
        <div class="row" style="gap:12px;flex-wrap:wrap;margin-bottom:14px">
          <span class="badge ok">答对 ${stat.right}</span>
          <span class="badge ${stat.wrong ? 'bad' : ''}">答错 ${stat.wrong}</span>
          ${stat.manual ? `<span class="badge warn">待判 ${stat.manual}</span>` : ''}
          <span class="badge">正确率 ${rate}%</span>
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <button class="btn btn-primary" data-again>再刷一轮</button>
          <button class="btn" data-only-wrong ${stat.wrong ? '' : 'disabled'}>只练错题</button>
          <button class="btn" data-back>回到选范围</button>
        </div>
      </div>`;

    host.querySelector('[data-again]').addEventListener('click', async () => {
      el.querySelector('[data-restart]').click();
      await startRun();
    });
    host.querySelector('[data-only-wrong]').addEventListener('click', async () => {
      state.setup.mode = 'wrong';
      el.querySelector('[data-restart]').click();
      await paintSetup();
      state.setup.mode = 'wrong';
      const r = el.querySelector('input[name="mode"][value="wrong"]');
      if (r) r.checked = true;
      await startRun();
    });
    host.querySelector('[data-back]').addEventListener('click', () => el.querySelector('[data-restart]').click());
  }
}
