// 学生端 · 学情看板：给家长看最近学习情况，不是排名。
import * as auth from '../modules/auth/index.js';
import * as data from '../modules/data/index.js';
import * as concept from '../modules/concept/index.js';
import * as analytics from '../modules/analytics/index.js';
import { buildGraph } from '../modules/concept/graph.js';
import { masteryFromAttempts, masteryPct, masteryColor, masteryRate } from '../modules/concept/mastery.js';
import { goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';

export const meta = { id: 'student-dashboard', title: '我的学情', group: '作业与学情' };

const fmtDate = (t) => {
  if (!t) return '';
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export async function render(el) {
  const s = await auth.session();
  if (!s || s.role !== 'student') { await goScreen('login'); return; }

  let attempts = [];
  try {
    const { rows } = await data.list('attempt', { limit: 500 });
    attempts = rows.filter((a) => a.ownerId === s.user.id || a.studentId === s.user.id || a.studentName === s.user.name);
  } catch { attempts = []; }

  const sum = analytics.summarize(attempts);
  const days = analytics.daily(attempts, 14);
  let mastery = new Map();
  let graph = { byId: new Map() };
  try {
    const g = await concept.graph();
    graph = buildGraph(g.nodes, g.edges);
    mastery = masteryFromAttempts(attempts, graph);
  } catch { mastery = new Map(); }

  const weak = [...mastery.entries()]
    .filter(([, r]) => r.answered > 0 && masteryRate(r) != null)
    .sort((a, b) => masteryRate(a[1]) - masteryRate(b[1]))
    .slice(0, 6);
  const recent = [...attempts].sort((a, b) => (b.finishedAt ?? b.createdAt ?? 0) - (a.finishedAt ?? a.createdAt ?? 0)).slice(0, 6);
  const maxDay = Math.max(1, ...days.map((d) => d.count));

  el.innerHTML = `
    <div class="dashboard-head">
      <div>
        <h1 class="h1" style="margin-bottom:2px">我的学情</h1>
        <p class="lede" style="margin:0">${esc(s.user.name)} · 最近学习记录 · 给家长看</p>
      </div>
      <div class="row" style="gap:8px">
        <button class="btn" data-go="student-home">返回学习</button>
        <button class="btn btn-primary" data-print>打印给家长</button>
      </div>
    </div>

    <div class="dash-grid">
      <div class="card dash-stat"><div class="dash-num">${sum.attempts}</div><div class="dash-label">练习次数</div></div>
      <div class="card dash-stat"><div class="dash-num">${sum.answers}</div><div class="dash-label">已答题数</div></div>
      <div class="card dash-stat"><div class="dash-num" style="color:${sum.avgRate >= 80 ? 'var(--ok)' : sum.avgRate >= 50 ? 'var(--warn)' : 'var(--bad)'}">${sum.avgRate}%</div><div class="dash-label">总正确率</div></div>
      <div class="card dash-stat"><div class="dash-num">${sum.wrong}</div><div class="dash-label">错题</div></div>
      <div class="card dash-stat"><div class="dash-num">${sum.manual}</div><div class="dash-label">待老师判</div></div>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:baseline">
        <h2 style="margin:0">最近 14 天</h2>
        <span class="hint">每天做了几次</span>
      </div>
      <div class="dash-days">
        ${days.map((d) => `<div class="dash-day" title="${d.date}：${d.count} 次">
          <div class="dash-bar" style="height:${Math.max(3, Math.round((d.count / maxDay) * 60))}px"></div>
          <div class="dash-day-label">${d.date.slice(5)}</div>
        </div>`).join('')}
      </div>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:baseline">
        <h2 style="margin:0">薄弱知识点</h2>
        <span class="hint">按答对率从低到高</span>
      </div>
      ${weak.length ? `<div class="dash-weak">
        ${weak.map(([id, r]) => {
          const name = graph.byId.get(id)?.name || id;
          const rate = masteryRate(r);
          const pct = masteryPct(rate);
          const low = r.lowSample === true;
          return `<div class="dash-weak-row">
            <div class="dash-weak-name">${esc(name)}${low ? ' <span class="hint">（样本不足）</span>' : ''}</div>
            <div class="dash-weak-bar"><i style="width:${pct}%;background:${low ? '#98a2b3' : masteryColor(rate)}"></i></div>
            <div class="dash-weak-pct" style="color:${low ? '#98a2b3' : masteryColor(rate)}">${pct}%</div>
          </div>`;
        }).join('')}
      </div>
      ${weak.some(([, r]) => r.lowSample) ? `<p class="hint" style="margin:8px 0 0">标「样本不足」的知识点只做了几道题，先参考，别急着下结论。</p>` : ''}` : `<p class="hint" style="margin:8px 0 0">还没有带知识点的作答记录。做完老师布置的作业后，这里会自动出现。</p>`}
    </div>

    <div class="card">
      <h2 style="margin-top:0">最近练习</h2>
      ${recent.length ? `<div class="dash-list">
        ${recent.map((a) => `<div class="dash-item">
          <div><b>${esc(a.title || '练习')}</b><div class="hint">${fmtDate(a.finishedAt ?? a.createdAt)}</div></div>
          <div style="text-align:right">
            <div>${a.gotScore ?? 0} / ${a.totalScore ?? 0} 分</div>
            <div class="hint">${a.finishedAt ? '已交' : '未交'}</div>
          </div>
        </div>`).join('')}
      </div>` : `<p class="hint" style="margin:8px 0 0">还没有练习记录。</p>`}
    </div>

    <p class="hint" style="margin:14px 0 0">说明：这里只显示自己的学习记录，不排名、不公开；老师能看到同样的作答数据。</p>
  `;

  el.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => goScreen(b.dataset.go)));
  el.querySelector('[data-print]')?.addEventListener('click', () => window.print());
}
