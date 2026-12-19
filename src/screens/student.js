// 学生端：选一张卷子 → 作答 → 自动判分 → 看结果
import { askPrompt } from '../ui/ask.js';
import { confirmAction } from '../ui/action.js';
import * as student from '../modules/student/index.js';
import * as compose from '../modules/compose/index.js';
import * as renderMod from '../modules/render/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';

export const meta = { id: 'student', title: '自己练', group: '作业与学情', badge: '自动判分' };


const state = {
  paperId: null,
  items: [],
  index: 0,
  answers: {},     // questionId -> answer
  result: null,
};

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = `
    <div class="row" style="margin-bottom:10px">
      <h1 class="h1" style="margin:0">自己练（选卷）</h1>
      <span class="badge" data-info></span>
      <span class="spacer"></span>
      <button class="btn" data-pick>换一张卷子</button>
      <button class="btn btn-primary" data-submit hidden>交卷</button>
    </div>
    <div class="card" data-main><p style="color:var(--ink-3);margin:0">点「换一张卷子」选一套题。</p></div>`;

  el.querySelector('[data-pick]').addEventListener('click', () => pick());
  el.querySelector('[data-submit]').addEventListener('click', () => submit());

  async function pick() {
    const papers = await compose.list();
    if (!papers.length) {
      el.querySelector('[data-main]').innerHTML = '<p style="color:var(--ink-3);margin:0">还没有卷子。让老师先组一张。</p>';
      return;
    }
    const list = papers.map((p, i) => `${i + 1}. ${p.title}（${(p.items ?? []).length} 题）`).join('\n');
    const num = Number(await askPrompt(`做哪一张？\n${list}`, '1')) - 1;
    if (!(num >= 0 && num < papers.length)) return;
    await open(papers[num].id);
  }

  async function open(paperId) {
    const d = await student.begin(paperId);
    state.paperId = paperId;
    state.attemptId = d.attemptId;
    state.items = d.items.map((x) => ({ question: x.question, score: x.score, material: x.material }));
    state.index = 0;
    state.answers = {};
    state.result = null;
    el.querySelector('[data-submit]').hidden = state.items.length === 0;
    paint();
  }

  function paint() {
    const main = el.querySelector('[data-main]');
    const item = state.items[state.index];
    if (!item) return;
    const q = item.question;
    const mine = state.answers[q.id] ?? '';
    const mineArr = Array.isArray(mine) ? mine : String(mine).split('');
    el.querySelector('[data-info]').textContent = `第 ${state.index + 1} / ${state.items.length} 题`;

    const inputHtml = q.type === 'choice'
      ? (q.options ?? []).map((o, i) => {
        const letter = String.fromCharCode(65 + i);
        return `<label style="display:block;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;cursor:pointer">
          <input type="radio" name="opt" value="${letter}" ${mine === letter ? 'checked' : ''}> ${renderMod.mathStr(o)}
        </label>`;
      }).join('')
      : q.type === 'multi'
        ? (q.options ?? []).map((o, i) => {
          const letter = String.fromCharCode(65 + i);
          return `<label style="display:block;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;cursor:pointer">
            <input type="checkbox" name="opt" value="${letter}" ${mineArr.includes(letter) ? 'checked' : ''}> ${renderMod.mathStr(o)}
          </label>`;
        }).join('')
        : q.type === 'judge'
          ? `<div class="row" style="gap:10px">
              <label><input type="radio" name="judge" value="对" ${mine === '对' ? 'checked' : ''}> 对</label>
              <label><input type="radio" name="judge" value="错" ${mine === '错' ? 'checked' : ''}> 错</label>
            </div>`
          : q.type === 'fill'
            ? `<input data-answer value="${esc(mine)}" placeholder="把答案写这里" style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit">`
            : `<textarea data-answer rows="5" placeholder="写出解答过程（这类题老师会人工判）" style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit">${esc(mine)}</textarea>`;

    main.innerHTML = `
      <div class="row" style="margin-bottom:8px">
        <span class="badge">第 ${state.index + 1} 题</span>
        <span class="badge">${item.score ?? 5} 分</span>
        ${state.answers[q.id] !== undefined ? '<span class="badge ok">已答</span>' : ''}
      </div>
      ${item.material?.body ? `<div style="padding:10px 12px;background:var(--line-soft);border-radius:10px;margin-bottom:10px">${renderMod.mathStr(item.material.body)}</div>` : ''}
      <div style="font-size:var(--f-md);line-height:2;margin-bottom:10px">${renderMod.mathStr(q.stem)}</div>
      ${(q.images ?? []).map((src) => `<img class="q-img" src="${esc(src)}" alt="题图" loading="lazy">`).join('')}
      <div data-inputs>${inputHtml}</div>
      <div class="row" style="margin-top:14px">
        <button class="btn" data-prev ${state.index === 0 ? 'disabled' : ''}>上一题</button>
        <button class="btn" data-next ${state.index >= state.items.length - 1 ? 'disabled' : ''}>下一题</button>
        <span class="spacer"></span>
        <span style="color:var(--ink-3);font-size:var(--f-xs)">已答 ${Object.keys(state.answers).length} / ${state.items.length}</span>
      </div>`;

    const collect = () => {
      if (q.type === 'choice') return main.querySelector('input[name="opt"]:checked')?.value ?? '';
      if (q.type === 'multi') return [...main.querySelectorAll('input[name="opt"]:checked')].map((x) => x.value);
      if (q.type === 'judge') return main.querySelector('input[name="judge"]:checked')?.value ?? '';
      return main.querySelector('[data-answer]')?.value ?? '';
    };
    const remember = () => { state.answers[q.id] = collect(); };
    main.querySelectorAll('[data-inputs] input, [data-inputs] textarea').forEach((x) => x.addEventListener('change', remember));
    main.querySelector('[data-inputs] textarea')?.addEventListener('input', remember);

    main.querySelector('[data-prev]').addEventListener('click', () => { remember(); state.index--; paint(); });
    main.querySelector('[data-next]').addEventListener('click', () => { remember(); state.index++; paint(); });
  }

  async function submit() {
    const unanswered = state.items.filter((i) => {
      const a = state.answers[i.question.id];
      return a === undefined || a === '' || (Array.isArray(a) && !a.length);
    }).length;
    if (unanswered && !(await confirmAction(`还有 ${unanswered} 题没做，现在交卷？`, { title: '交卷', okText: '现在交' }))) return;

    const attemptId = state.attemptId;
    for (const item of state.items) {
      await student.answer(attemptId, item, state.answers[item.question.id] ?? '');
    }
    const r = await student.finish(attemptId);
    state.result = r;
    showResult(r.attempt);
  }

  function showResult(attempt) {
    const main = el.querySelector('[data-main]');
    el.querySelector('[data-info]').textContent = '已交卷';
    el.querySelector('[data-submit]').hidden = true;
    const r = state.result;

    main.innerHTML = `
      <div style="text-align:center;padding:10px 0 16px">
        <div style="font-size:40px;font-weight:700">${r.gotScore} <span style="font-size:18px;color:var(--ink-3)">/ ${r.totalScore} 分</span></div>
        <div class="row" style="justify-content:center;gap:8px;margin-top:6px">
          <span class="badge ok">对 ${r.right}</span>
          <span class="badge bad">错 ${r.wrong}</span>
          ${r.manual ? `<span class="badge warn">待人工 ${r.manual}</span>` : ''}
        </div>
      </div>
      <table>
        <thead><tr><th style="width:40px">#</th><th>题目</th><th style="width:90px">你答</th><th style="width:90px">正确</th><th style="width:70px">得分</th></tr></thead>
        <tbody>
        ${(attempt.answers ?? []).map((a, i) => {
          const item = state.items[i];
          const mark = a.correct === true ? '<span class="badge ok">对</span>'
            : a.correct === false ? '<span class="badge bad">错</span>'
            : '<span class="badge warn">待判</span>';
          return `<tr>
            <td class="mono">${i + 1}</td>
            <td>${esc(String(item?.question?.stem ?? '').slice(0, 40))} ${mark}</td>
            <td class="mono">${esc(a.answer || '—')}</td>
            <td class="mono">${esc(a.expected || '—')}</td>
            <td>${a.score ?? 0}</td>
          </tr>`;
        }).join('')}
        </tbody>
      </table>
      <div class="row" style="margin-top:12px">
        <button class="btn" data-again>再做一次</button>
        <button class="btn" data-pick2>换一张卷子</button>
      </div>`;

    main.querySelector('[data-again]').addEventListener('click', () => open(state.paperId));
    main.querySelector('[data-pick2]').addEventListener('click', () => pick());
    toast(`交卷完成：${r.gotScore} 分`);
  }

  const papers = await compose.list().catch(() => []);
  if (papers.length) await open(papers[0].id);
}
