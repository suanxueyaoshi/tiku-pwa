// 作业：老师布置 → 学生做 → 老师看谁交了、多少分
import { askPrompt, askText } from '../ui/ask.js';
import { confirmAction, toastError } from '../ui/action.js';
import * as assignment from '../modules/assignment/index.js';
import * as compose from '../modules/compose/index.js';
import * as klass from '../modules/class/index.js';
import * as renderMod from '../modules/render/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import * as assignmentSync from '../modules/assignment-sync/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';

export const meta = { id: 'assignment', title: '作业', group: '作业与学情', badge: '布置/交/看' };


const state = {
  role: null,
  current: null,      // 正在做的作业
  attemptId: null,
  answers: {},
  items: [],
  index: 0,
};

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  state.role = s.role;

  el.innerHTML = `
    <div class="row" style="margin-bottom:10px">
      <h1 class="h1" style="margin:0">作业</h1>
      <span class="badge" data-info></span>
      <span class="spacer"></span>
      <button class="btn btn-primary" data-new hidden>布置作业</button>
      <button class="btn" data-back hidden>返回列表</button>
    </div>
    <div class="card" data-main><span class="badge">读取中…</span></div>`;

  const main = el.querySelector('[data-main]');
  el.querySelector('[data-new]').addEventListener('click', () => createAssignment());
  el.querySelector('[data-back]').addEventListener('click', () => paintList());

  /* ---------------- 老师 ---------------- */

  async function createAssignment() {
    const papers = await compose.list();
    if (!papers.length) { toast('先组一张卷子'); return; }
    const list = papers.map((p, i) => `${i + 1}. ${p.title}（${(p.items ?? []).length} 题）`).join('\n');
    const pick = Number(await askPrompt(`用哪张卷子？\n${list}`, '1')) - 1;
    if (!(pick >= 0 && pick < papers.length)) return;

    const classes = await klass.list().catch(() => []);
    const clsText = classes.map((c, i) => `${i + 1}. ${c.name}（${(c.members ?? []).length} 人）`).join('\n');
    const picked = classes.length
      ? await askPrompt(`布置给哪个班？（留空=全校可见）\n${clsText}`, '1')
      : '';
    const classIds = [];
    if (picked) {
      for (const part of String(picked).split(/[,，\s]+/)) {
        const i = Number(part) - 1;
        if (classes[i]) classIds.push(classes[i].id);
      }
    }

    const title = await askPrompt('作业标题', papers[pick].title ?? '作业');
    if (title === null) return;

    // 截止时间和留言都是选填；留空就是不限时/没有留言。
    // 日期用原生 datetime-local，老师点选就行，不用手打格式。
    const dueText = await askText({
      title: '截止时间（可不填）',
      hint: '留空就是不限时。填了学生作业列表会显示截止日期。',
      type: 'datetime-local',
      okText: '下一步',
    });
    if (dueText === null) return;
    const dueAt = dueText ? Date.parse(dueText) : null;
    if (dueText && !Number.isFinite(dueAt)) { toast('截止时间看不懂，换个日期试试'); return; }

    const note = await askPrompt('给学生的留言（可不填）\n例如：明天上课讲，错题先自己改一遍', '');
    if (note === null) return;

    const r = await assignment.create({ title, paperId: papers[pick].id, classIds, dueAt, note });
    toast(`已布置：${r.questionCount} 道题`);
    // 布置上云：学生在别的设备打开作业页能拉到
    assignmentSync.push().catch(() => {});
    await paintList();
  }

  async function paintList() {
    el.querySelector('[data-back]').hidden = true;
    el.querySelector('[data-new]').hidden = state.role === 'student';

    if (state.role === 'student') {
      const list = await assignment.listForStudent();
      el.querySelector('[data-info]').textContent = `${list.length} 份待做`;
      main.innerHTML = list.length ? list.map((a) => `
        <div class="row" style="padding:10px 0;border-bottom:1px solid var(--line-soft)">
          <div style="flex:1">
            <b>${esc(a.title)}</b>
            <div style="color:var(--ink-3);font-size:var(--f-xs)">${a.questionCount} 道题${a.dueAt ? ` · 截止 ${new Date(a.dueAt).toLocaleString('zh-CN')}` : ''}</div>
            ${a.note ? `<div style="color:var(--ink-2);font-size:var(--f-sm);margin-top:4px">${esc(a.note)}</div>` : ''}
          </div>
          <button class="btn btn-primary" data-do="${esc(a.id)}">开始做</button>
        </div>`).join('') : '<p style="color:var(--ink-3);margin:0">还没有布置给你的作业。</p>';
      main.querySelectorAll('[data-do]').forEach((b) => b.addEventListener('click', () => startDoing(b.dataset.do)));
      return;
    }

    const list = await assignment.listForTeacher();
    el.querySelector('[data-info]').textContent = `${list.length} 份作业`;
    main.innerHTML = list.length ? `
      <table>
        <thead><tr><th>作业</th><th style="width:70px">题数</th><th style="width:90px">状态</th><th style="width:170px">布置时间</th><th style="width:150px">操作</th></tr></thead>
        <tbody>${list.map((a) => `<tr>
          <td><b>${esc(a.title)}</b>
            ${a.note ? `<div style="color:var(--ink-3);font-size:var(--f-xs)">${esc(a.note)}</div>` : ''}
            ${a.dueAt ? `<div style="color:var(--ink-3);font-size:var(--f-xs)">截止 ${new Date(a.dueAt).toLocaleString('zh-CN')}</div>` : ''}
          </td>
          <td>${a.questionCount}</td>
          <td>${a.closed ? '<span class="badge">已收</span>' : '<span class="badge ok">进行中</span>'}</td>
          <td>${new Date(a.createdAt).toLocaleString('zh-CN')}</td>
          <td class="row" style="gap:6px">
            <button class="btn" data-view="${esc(a.id)}">看上交情况</button>
            ${a.closed ? '' : `<button class="btn" data-close="${esc(a.id)}">收作业</button>`}
          </td>
        </tr>`).join('')}</tbody>
      </table>` : '<p style="color:var(--ink-3);margin:0">还没布置过作业。点右上「布置作业」。</p>';

    main.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => viewSubmissions(b.dataset.view)));
    main.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmAction('收了之后学生就不能再交了。确定？', { title: '收取作业', okText: '收取' }))) return;
      await assignment.close(b.dataset.close);
      toast('已收作业');
      await paintList();
    }));
  }

  async function viewSubmissions(aid) {
    const a = await assignment.get(aid);
    const subs = await assignment.submissions(aid);
    const st = await assignment.stats(aid);
    el.querySelector('[data-back]').hidden = false;
    el.querySelector('[data-new]').hidden = true;
    el.querySelector('[data-info]').textContent = a.title;

    main.innerHTML = `
      <div class="row" style="margin-bottom:10px;gap:20px;flex-wrap:wrap">
        <div class="stat"><b>${st.expected}</b><span>应交</span></div>
        <div class="stat"><b>${st.submitted}</b><span>已交</span></div>
        <div class="stat"><b>${st.missing}</b><span>未交</span></div>
        <div class="stat"><b>${st.avgScore}</b><span>平均分</span></div>
        <div class="stat"><b>${st.avgRate}%</b><span>平均得分率</span></div>
      </div>
      ${subs.length ? `<table>
        <thead><tr><th>学生</th><th style="width:90px">得分</th><th style="width:90px">满分</th><th style="width:90px">得分率</th><th style="width:170px">交卷时间</th></tr></thead>
        <tbody>${subs.map((x) => `<tr>
          <td>${esc(x.studentName)}</td>
          <td><b>${x.score}</b></td>
          <td>${x.total}</td>
          <td>${x.total ? Math.round((x.score / x.total) * 100) : 0}%</td>
          <td>${new Date(x.submittedAt).toLocaleString('zh-CN')}</td>
        </tr>`).join('')}</tbody>
      </table>` : '<p style="color:var(--ink-3);margin:0">还没有人交。</p>'}`;
  }

  /* ---------------- 学生做题 ---------------- */

  async function startDoing(aid) {
    try {
      const d = await assignment.beginForStudent(aid);
      state.current = aid;
      state.attemptId = d.attemptId;
      state.items = d.items;
      state.answers = {};
      state.index = 0;
      el.querySelector('[data-back]').hidden = false;
      el.querySelector('[data-new]').hidden = true;
      paintQuestion();
    } catch (err) { toastError(err); }
  }

  function paintQuestion() {
    const item = state.items[state.index];
    if (!item) return;
    const mine = state.answers[state.index] ?? '';
    const mineArr = Array.isArray(mine) ? mine : String(mine).split('');
    el.querySelector('[data-info]').textContent = `${state.index + 1} / ${state.items.length}`;

    const inputHtml = item.type === 'choice'
      ? item.options.map((o, i) => {
        const L = String.fromCharCode(65 + i);
        return `<label style="display:block;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;cursor:pointer">
          <input type="radio" name="opt" value="${L}" ${mine === L ? 'checked' : ''}> ${renderMod.mathStr(o)}</label>`;
      }).join('')
      : item.type === 'multi'
        ? item.options.map((o, i) => {
          const L = String.fromCharCode(65 + i);
          return `<label style="display:block;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;cursor:pointer">
            <input type="checkbox" name="opt" value="${L}" ${mineArr.includes(L) ? 'checked' : ''}> ${renderMod.mathStr(o)}</label>`;
        }).join('')
        : item.type === 'judge'
          ? `<div class="row" style="gap:10px">
              <label><input type="radio" name="judge" value="对" ${mine === '对' ? 'checked' : ''}> 对</label>
              <label><input type="radio" name="judge" value="错" ${mine === '错' ? 'checked' : ''}> 错</label></div>`
          : item.type === 'fill'
            ? `<input data-answer value="${esc(mine)}" placeholder="把答案写这里" style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit">`
            : `<textarea data-answer rows="5" placeholder="写出过程（老师会人工判）" style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit">${esc(mine)}</textarea>`;

    main.innerHTML = `
      <div class="row" style="margin-bottom:8px">
        <span class="badge">第 ${state.index + 1} 题</span><span class="badge">${item.score} 分</span>
      </div>
      <div style="font-size:var(--f-md);line-height:2;margin-bottom:10px">${renderMod.mathStr(item.stem)}</div>
      ${item.images.map((src) => `<img class="q-img" src="${esc(src)}" alt="题图" loading="lazy">`).join('')}
      <div data-inputs>${inputHtml}</div>
      <div class="row" style="margin-top:14px">
        <button class="btn" data-prev ${state.index === 0 ? 'disabled' : ''}>上一题</button>
        <button class="btn" data-next ${state.index >= state.items.length - 1 ? 'disabled' : ''}>下一题</button>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-submit>交作业</button>
      </div>`;

    const collect = () => {
      if (item.type === 'choice') return main.querySelector('input[name="opt"]:checked')?.value ?? '';
      if (item.type === 'multi') return [...main.querySelectorAll('input[name="opt"]:checked')].map((x) => x.value);
      if (item.type === 'judge') return main.querySelector('input[name="judge"]:checked')?.value ?? '';
      return main.querySelector('[data-answer]')?.value ?? '';
    };
    const remember = () => { state.answers[state.index] = collect(); };
    main.querySelectorAll('[data-inputs] input, [data-inputs] textarea').forEach((x) => x.addEventListener('change', remember));
    main.querySelector('[data-inputs] textarea')?.addEventListener('input', remember);

    main.querySelector('[data-prev]').addEventListener('click', () => { remember(); state.index--; paintQuestion(); });
    main.querySelector('[data-next]').addEventListener('click', () => { remember(); state.index++; paintQuestion(); });
    main.querySelector('[data-submit]').addEventListener('click', async () => {
      remember();
      const missing = state.items.filter((_, i) => {
        const a = state.answers[i];
        return a === undefined || a === '' || (Array.isArray(a) && !a.length);
      }).length;
      if (missing && !(await confirmAction(`还有 ${missing} 题没做，现在交？`, { title: '提交作业', okText: '现在交' }))) return;
      try {
        for (let i = 0; i < state.items.length; i++) {
          await assignment.answerForStudent(state.current, state.attemptId, i, state.answers[i] ?? '');
        }
        const r = await assignment.submitForStudent(state.current, state.attemptId);
        main.innerHTML = `
          <div style="text-align:center;padding:16px 0">
            <div style="font-size:40px;font-weight:700">${r.gotScore} <span style="font-size:18px;color:var(--ink-3)">/ ${r.totalScore} 分</span></div>
            <div class="row" style="justify-content:center;gap:8px;margin-top:8px">
              <span class="badge ok">对 ${r.right}</span>
              <span class="badge bad">错 ${r.wrong}</span>
              ${r.manual ? `<span class="badge warn">待老师判 ${r.manual}</span>` : ''}
            </div>
            <button class="btn" style="margin-top:14px" data-back2>返回作业列表</button>
          </div>`;
        main.querySelector('[data-back2]').addEventListener('click', () => paintList());
        toast('交上了');
        // 登录后静默推一次：老师换设备也能拉到这份成绩
        assignmentSync.push().catch(() => {});
      } catch (err) { toastError(err); }
    });
  }

  // 打开作业页先静默拉一次云端（换设备交作业的前提）；失败不打断界面。
  await assignmentSync.pull();
  await paintList();
}
