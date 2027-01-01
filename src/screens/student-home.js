// 学生端：进班后看到自己的班；作业/练习从这一页进入。
import * as auth from '../modules/auth/index.js';
import * as klass from '../modules/class/index.js';
import * as studyPlan from '../modules/study-plan/index.js';
import { goScreen, toast } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { MSG, TERM } from '../ui/copy.js';

export const meta = { id: 'student-home', title: '我的学习', group: '开始' };

export async function render(el) {
  const s = await auth.session();
  if (!s || s.role !== 'student') { await goScreen('login'); return; }

  let klassInfo = null;
  try {
    const list = await klass.list().catch(() => []);
    klassInfo = list.find((c) => (c.members ?? []).some((m) => m.studentId === s.user.id)) ?? null;
  } catch { klassInfo = null; }

  el.innerHTML = `
    <h1 class="h1">你好，${esc(s.user.name)}</h1>
    <p class="lede">从这里开始：做老师布置的作业，或者自己练。</p>

    <div data-plan></div>

    <div class="card">
      <h2>现在可以做什么</h2>
      <div class="row" style="gap:10px;flex-wrap:wrap">
        <button class="btn btn-primary" data-go="assignment" style="padding:12px 20px;font-size:var(--f-md)">做作业</button>
        <button class="btn" data-go="student" style="padding:12px 20px;font-size:var(--f-md)">自己练（选卷）</button>
        <button class="btn" data-go="drill" style="padding:12px 20px;font-size:var(--f-md)">刷题（单题）</button>
        <button class="btn" data-go="student-dashboard" style="padding:12px 20px;font-size:var(--f-md)">我的学情（给家长看）</button>
      </div>
      <p class="hint" style="margin:10px 0 0">
        「做作业」是老师布置给你的；「自己练」和「刷题」是自己找题练，答完立刻知道对错。
      </p>
    </div>

    <div class="card">
      <h2>知识地图</h2>
      <p style="color:var(--ink-2);margin:0 0 10px">看知识点之间的先后关系、我哪里薄弱、下一步该补什么。</p>
      <button class="btn btn-primary" data-go="knowledge" style="padding:12px 20px;font-size:var(--f-md)">打开知识地图</button>
    </div>

    <div class="card">
      <h2>我在的班级</h2>
      ${klassInfo ? `
        <div style="font-size:var(--f-xl);font-weight:700;letter-spacing:-.3px;margin:2px 0 8px">${esc(klassInfo.name)}</div>
        <div class="row" style="gap:8px">
          ${klassInfo.grade ? `<span class="badge">${esc(klassInfo.grade)}</span>` : ''}
          <span class="badge">${(klassInfo.members ?? []).length} 人</span>
          <span class="badge ok"><span class="dot ok"></span>我在名单里</span>
        </div>
        <p style="color:var(--ink-3);font-size:var(--f-xs);margin:12px 0 0">
          你的作答会记在「${esc(klassInfo.name)}」下面；换班后历史记录仍留在老班。
        </p>
      ` : `
        <p style="color:var(--bad);margin:0 0 8px">${MSG.notInClass}</p>
        <div class="row" style="gap:8px;margin-top:8px">
          <button class="btn btn-xs" data-copy-diagnose>复制诊断信息（给老师排查用）</button>
          <span data-diagnose-msg class="hint"></span>
        </div>
        <details style="margin-top:8px">
          <summary style="font-size:var(--f-xs);color:var(--ink-3);cursor:pointer">查看技术信息</summary>
          <pre style="font-size:var(--f-xs);white-space:pre-wrap">学生 id：${esc(s.user.id)}
会话里的班：${esc((s.user.classIds ?? []).join(',') || '无')}</pre>
        </details>
      `}
    </div>

  `;
  el.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => goScreen(b.dataset.go)));

  /* ---------------- 今天练什么（规则版今日计划） ---------------- */
  async function paintPlan() {
    const host = el.querySelector('[data-plan]');
    if (!host) return;
    let plan = null;
    try { plan = await studyPlan.planForStudent(); } catch { plan = null; }
    if (!plan?.ok) return;

    const items = plan.items ?? [];
    const studyIds = [...new Set(
      items.filter((x) => x.kind !== 'assignment').flatMap((x) => x.questionIds ?? []),
    )].slice(0, 50);
    const hasAssignment = items.some((x) => x.kind === 'assignment');

    host.innerHTML = `
      <div class="card" style="border-left:4px solid var(--blue, #4338ca)">
        <div class="row" style="justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">
          <h2 style="margin:0">今天练什么</h2>
          <span class="badge">约 ${plan.totalMinutes} 分钟</span>
        </div>
        ${items.length ? `
          <div style="display:flex;flex-direction:column;gap:10px;margin:12px 0">
            ${items.map((x) => `
              <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;padding:10px 12px;background:var(--line-soft,#f8f8f6);border-radius:10px">
                <div style="min-width:0">
                  <div style="font-weight:700">${esc(x.title)}</div>
                  <div class="hint" style="margin-top:2px">${esc(x.reason)}</div>
                </div>
                <div class="hint" style="white-space:nowrap">${x.minutes} 分钟</div>
              </div>`).join('')}
          </div>
        ` : `<p class="lede" style="margin:12px 0">${esc(plan.hint || '今天没有排好的任务。')}</p>`}
        <div class="row" style="gap:8px;flex-wrap:wrap">
          ${studyIds.length ? `<button class="btn btn-primary" data-plan-start style="padding:10px 18px">开始今天的练习（${studyIds.length} 题）</button>` : ''}
          ${hasAssignment ? `<button class="btn" data-go="assignment" style="padding:10px 18px">去做作业</button>` : ''}
          ${items.length ? '' : `<button class="btn" data-go="drill" style="padding:10px 18px">随机练 10 题</button>`}
        </div>
        <p class="hint" style="margin:10px 0 0">${esc(plan.hint || '')} 计划会随你做题自动调整。</p>
      </div>`;

    host.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => goScreen(b.dataset.go)));
    host.querySelector('[data-plan-start]')?.addEventListener('click', () => {
      try {
        localStorage.setItem('tiku.drill.session', JSON.stringify({ questionIds: studyIds, title: '今日计划' }));
      } catch { /* 存不下就直接去刷题页 */ }
      goScreen('drill');
    });
  }

  await paintPlan();

  el.querySelector('[data-copy-diagnose]')?.addEventListener('click', async () => {
    const text = `学生 id：${s.user.id}\n会话里的班：${(s.user.classIds ?? []).join(',') || '无'}`;
    try {
      await navigator.clipboard.writeText(text);
      toast('诊断信息已复制，可以发给老师');
    } catch {
      el.querySelector('[data-diagnose-msg]').textContent = `复制失败，请把这段发给老师：${text}`;
    }
  });
}
