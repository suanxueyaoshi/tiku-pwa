// 学情看板：作答记录 → 老师看得懂的表
import * as analytics from '../modules/analytics/index.js';
import * as auth from '../modules/auth/index.js';
import { goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';

export const meta = { id: 'analytics', title: '班级学情', group: '作业与学情', badge: '看数据' };


export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = `
    <h1 class="h1">班级学情</h1>
    <p class="lede">数据来自「学生做题」的作答记录。没有记录时这里是空的 —— 先让学生做一套。</p>
    <div data-body><span class="badge">读取中…</span></div>`;

  const r = await analytics.report().catch(() => null);
  const body = el.querySelector('[data-body]');
  if (!r) { body.innerHTML = '<p style="color:var(--bad)">读数据失败</p>'; return; }

  const o = r.overview;
  if (!o.attempts) {
    body.innerHTML = `<div class="card"><p style="color:var(--ink-3);margin:0">还没有任何作答记录。</p></div>`;
    return;
  }

  const maxDaily = Math.max(1, ...r.daily.map((d) => d.count));

  body.innerHTML = `
    <div class="card">
      <div class="row" style="gap:24px;flex-wrap:wrap">
        <div><div class="stat"><b>${o.attempts}</b><span>次作答</span></div></div>
        <div><div class="stat"><b>${o.students}</b><span>名学生</span></div></div>
        <div><div class="stat"><b>${o.avgScore}</b><span>平均分</span></div></div>
        <div><div class="stat"><b>${o.avgRate}%</b><span>平均得分率</span></div></div>
        <div><div class="stat"><b>${o.right}</b><span>答对</span></div></div>
        <div><div class="stat"><b>${o.wrong}</b><span>答错</span></div></div>
        <div><div class="stat"><b>${o.manual}</b><span>待人工判</span></div></div>
      </div>
    </div>

    <div class="card">
      <h2>最近 ${r.daily.length} 天</h2>
      <div class="row" style="align-items:flex-end;gap:6px;height:120px;margin-top:8px">
        ${r.daily.map((d) => `<div title="${d.date}：${d.count} 次" style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%">
          <div style="background:var(--brand);border-radius:4px 4px 0 0;height:${Math.round((d.count / maxDaily) * 100)}%;min-height:2px"></div>
        </div>`).join('')}
      </div>
      <div style="color:var(--ink-3);font-size:var(--f-xs);margin-top:6px">${r.daily[0].date} → ${r.daily[r.daily.length - 1].date}</div>
    </div>

    <div class="card">
      <h2>最弱的知识点</h2>
      ${(r.weakestConcepts ?? []).length ? `<table>
        <thead><tr><th>知识点</th><th style="width:80px">答对率</th><th style="width:90px">答/对/错</th><th style="width:80px">待判</th></tr></thead>
        <tbody>${r.weakestConcepts.map((c) => `<tr>
          <td>${esc(c.name)}</td>
          <td><b style="color:${c.rightRate < 50 ? 'var(--bad)' : 'inherit'}">${c.rightRate}%</b></td>
          <td>${c.answered} / ${c.right} / ${c.wrong}</td>
          <td>${c.manual}</td>
        </tr>`).join('')}</tbody>
      </table>` : '<p style="color:var(--ink-3);margin:0">还没有按知识点统计（题目要先挂知识点）。</p>'}
    </div>

    <div class="card">
      <h2>最难的题（答对率最低）</h2>
      ${r.hardest.length ? `<table>
        <thead><tr><th>题目</th><th style="width:80px">答对率</th><th style="width:90px">答/对/错</th><th style="width:80px">待判</th></tr></thead>
        <tbody>${r.hardest.map((q) => `<tr>
          <td>${esc(String(q.stem).slice(0, 50))}</td>
          <td><b style="color:${q.rightRate < 50 ? 'var(--bad)' : 'inherit'}">${q.rightRate}%</b></td>
          <td>${q.answered} / ${q.right} / ${q.wrong}</td>
          <td>${q.manual}</td>
        </tr>`).join('')}</tbody>
      </table>` : '<p style="color:var(--ink-3);margin:0">还不够数据。</p>'}
    </div>

    <div class="card">
      <h2>按学生</h2>
      <table>
        <thead><tr><th>学生</th><th style="width:90px">作答次数</th><th style="width:90px">平均分</th><th style="width:90px">得分率</th><th style="width:80px">错题</th><th style="width:90px">待人工</th></tr></thead>
        <tbody>${r.students.map((s2) => `<tr>
          <td>${esc(s2.name)}</td>
          <td>${s2.attempts}</td>
          <td>${s2.avgScore}</td>
          <td>${s2.rate}%</td>
          <td${s2.wrong ? ' style="color:var(--bad)"' : ''}>${s2.wrong}</td>
          <td>${s2.manual}</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>

    <div class="card">
      <h2>全部题目</h2>
      <table>
        <thead><tr><th>题目</th><th style="width:80px">答对率</th><th style="width:80px">作答</th><th style="width:60px">对</th><th style="width:60px">错</th></tr></thead>
        <tbody>${r.questions.slice(0, 30).map((q) => `<tr>
          <td>${esc(String(q.stem).slice(0, 46))}</td>
          <td>${q.rightRate}%</td>
          <td>${q.answered}</td>
          <td>${q.right}</td>
          <td>${q.wrong}</td>
        </tr>`).join('')}</tbody>
      </table>
      ${r.questions.length > 30 ? `<p style="color:var(--ink-3);font-size:var(--f-xs);margin:6px 0 0">只显示前 30 题（共 ${r.questions.length} 题）</p>` : ''}
    </div>`;
}
