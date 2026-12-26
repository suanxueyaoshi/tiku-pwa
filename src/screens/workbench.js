// 工作台：老师打开应用后的第一屏——今天有什么要处理、从哪继续、花了多少。
import * as auth from '../modules/auth/index.js';
import * as proof from '../modules/proof/index.js';
import * as compose from '../modules/compose/index.js';
import * as bank from '../modules/bank/index.js';
import * as usage from '../modules/usage/index.js';
import { goScreen } from '../modules/shell/index.js';
import { esc, previewStem } from '../ui/util.js';

export const meta = { id: 'workbench', title: '工作台', group: '开始', badge: '今日' };

function money(n) { return '¥' + Number(n || 0).toFixed(2); }
function dateText(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function greeting() {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export async function render(el) {
  const s = await auth.session().catch(() => null);
  if (!s) { await goScreen('login'); return; }
  if (s.role === 'student') { await goScreen('student-home'); return; }

  const [stats, drafts, allDrafts, papers, qcount] = await Promise.all([
    proof.stats().catch(() => ({ pending: 0, approved: 0, rejected: 0 })),
    proof.list({ status: 'pending' }).catch(() => []),
    proof.list({ status: 'all', limit: 50000 }).catch(() => []),
    compose.list().catch(() => []),
    bank.list({ limit: 1 }).catch(() => ({ total: 0 })),
  ]);
  // 多设备/服务端账本：最多等 500ms，服务端不可用也不拖慢首页。
  await Promise.race([
    usage.syncFromServer().catch(() => 0),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]);
  const recentDrafts = [...drafts].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0, 4);
  // 演示页四项口径（全部取真数据，不写死）：本轮原卷 / 源卷题数 / 验收通过 / 需处理
  const approvedTotal = allDrafts.filter((d) => d.status === 'approved').length;
  const sourceTotal = allDrafts.length;
  const batchMap = new Map();
  for (const d of allDrafts) {
    const id = String(d.batchId || d.sourceDocId || '');
    if (!id) continue;
    if (!batchMap.has(id)) batchMap.set(id, []);
    batchMap.get(id).push(d);
  }
  const recentBatches = [...batchMap.entries()].map(([id, items]) => ({
    id, items,
    latest: Math.max(...items.map((d) => Number(d.createdAt) || Date.parse(d.createdAt) || 0)),
    title: items.find((d) => d.sourceFileName)?.sourceFileName || items.find((d) => d.paper?.title)?.paper.title || items.find((d) => d.source)?.source || '导入批次',
    pending: items.filter((d) => d.status === 'pending').length,
    approved: items.filter((d) => d.status === 'approved').length,
    rejected: items.filter((d) => d.status === 'rejected').length,
    flagged: items.filter((d) => d.flagged || (d.change_log ?? []).some((x) => x?.source === 'teacher')).length,
  })).sort((a, b) => b.latest - a.latest).slice(0, 6);
  const recentPapers = [...papers].sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)).slice(0, 4);
  const rows = usage.list();
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthRows = rows.filter((r) => {
    const d = new Date(r.at);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` === month;
  });
  const spent = monthRows.reduce((n, r) => n + (Number(r.costCNY) || 0), 0);
  const budget = usage.budget();
  const left = Math.max(0, budget.amount - spent);
  const percent = budget.amount ? Math.min(100, spent / budget.amount * 100) : 0;

  el.innerHTML = `
    <style>
      .wb-head{display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:12px}
      .wb-head h1{margin:0;font-size:24px}
      .wb-head p{margin:4px 0 0;color:var(--ink-3);font-size:var(--f-sm)}
      .wb-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:12px}
      .wb-stat{background:#fff;border:1px solid var(--line);border-radius:13px;padding:13px 14px;min-width:0;cursor:pointer}
      .wb-stat .k{font-size:var(--f-xs);color:var(--ink-3)}
      .wb-stat .v{font-size:25px;font-weight:750;line-height:1.2;margin-top:4px;font-variant-numeric:tabular-nums}
      .wb-stat .s{font-size:var(--f-xs);color:var(--ink-3);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .wb-actions{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:12px}
      .wb-action{background:#fff;border:1px solid var(--line);border-radius:13px;padding:12px 13px;text-align:left;cursor:pointer}
      .wb-action b{display:block;font-size:var(--f-sm);margin-bottom:2px}
      .wb-action span{font-size:var(--f-xs);color:var(--ink-3)}
      .wb-action:hover{border-color:#bcd0fb;background:#fbfdff}
      .wb-cols{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(300px,.85fr);gap:12px}
      .wb-card{background:#fff;border:1px solid var(--line);border-radius:13px;padding:12px 14px}
      .wb-card h2{font-size:var(--f-sm);margin:0}
      .wb-list{margin-top:6px}
      .wb-item{display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px dashed var(--line-soft);min-width:0}
      .wb-item:last-child{border-bottom:0}
      .wb-item .t{min-width:0;flex:1}
      .wb-item .t b{display:block;font-size:var(--f-sm);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .wb-item .t span{font-size:var(--f-xs);color:var(--ink-3)}
      .wb-empty{padding:18px 0;color:var(--ink-3);font-size:var(--f-sm)}
      .wb-spend{margin-top:4px}
      .wb-spend .num{font-size:22px;font-weight:750}
      .wb-bar{height:7px;border-radius:99px;background:var(--line-soft);overflow:hidden;margin:6px 0 4px}
      .wb-bar i{display:block;height:100%;background:linear-gradient(90deg,#2563eb,#60a5fa);border-radius:99px}
      /* 演示页视觉（dm- 前缀，不覆盖旧样式）：浅灰底白卡片 + 流程步骤 + 状态徽标 */
      .dm-flow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .dm-step{padding:7px 12px;border-radius:9px;background:#eef1f6;color:#718096;font-size:var(--f-xs);white-space:nowrap}
      .dm-step.done{background:#e8f7ee;color:#147848}
      .dm-step.on{background:#eaf1ff;color:#205bd0;font-weight:650}
      .dm-arrow{color:#b0b8c5}
      .dm-chip{background:#f1f4f8;border-radius:20px;padding:4px 9px;font-size:var(--f-xs);color:#536176}
      .dm-chip.blue{background:#eaf1ff;color:#215cce}
      .dm-chip.green{background:#e8f7ee;color:#14804a}
      .dm-chip.red{background:#fff0ee;color:#c53929}
      .dm-chip.amber{background:#fff4e5;color:#a55b00}
      .dm-stat .v.ok{color:#14804a}.dm-stat .v.bad{color:#c53929}.dm-stat .v.blue{color:#2563eb}
      .dm-batch{display:flex;gap:8px;align-items:center;padding:11px 0;border-bottom:1px dashed var(--line-soft)}
      .dm-batch:last-child{border-bottom:0}
      .dm-batch .t{flex:1;min-width:0}
      .dm-batch .t b{display:block;font-size:var(--f-sm);font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dm-batch .t span{font-size:var(--f-xs);color:var(--ink-3)}
      @media(max-width:900px){.wb-grid,.wb-actions{grid-template-columns:1fr 1fr}.wb-cols{grid-template-columns:1fr}}
    </style>

    <div class="wb-head">
      <div><h1>${greeting()}，${esc(s.user?.name || '老师')}</h1><p>${new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })} · 先把今天的活干完，再谈新功能。</p></div>
      <span class="spacer"></span>
      <button class="btn" data-go="import">＋ 导入试卷</button>
    </div>

    <div class="wb-card" style="margin-bottom:12px;padding:13px 15px">
      <div class="dm-flow"><b>录题流程</b>
        <span class="dm-step ${recentBatches.length ? 'done' : 'on'}">1 导入批次</span><span class="dm-arrow">›</span>
        <span class="dm-step ${stats.pending ? 'on' : (approvedTotal ? 'done' : '')}">2 逐题校对</span><span class="dm-arrow">›</span>
        <span class="dm-step ${!stats.pending && sourceTotal ? 'on' : ''}" data-go="acceptance" style="cursor:pointer">3 批次验收</span><span class="dm-arrow">›</span>
        <span class="dm-step ${approvedTotal ? 'done' : ''}">4 入库复用</span>
        <span class="spacer"></span><button class="btn btn-xs" data-go="import">＋ 新建导入批次</button>
      </div>
      <div class="hint" style="margin:9px 0 0">按本机真实记录显示进度：先导入原卷 → 逐题校对 → 批次验收 → 入库复用。统计只算已生成的题目草稿，不推算原卷未提取的题。</div>
    </div>

    <div class="wb-grid">
      <div class="wb-stat dm-stat" data-go="import"><div class="k">本轮原卷</div><div class="v blue">${recentBatches.length}<span style="font-size:13px;font-weight:500;color:var(--ink-3)"> 份</span></div><div class="s">可追溯来源批次</div></div>
      <div class="wb-stat dm-stat" data-go="proof"><div class="k">源卷题数</div><div class="v">${sourceTotal}<span style="font-size:13px;font-weight:500;color:var(--ink-3)"> 题</span></div><div class="s">已提取的题目草稿</div></div>
      <div class="wb-stat dm-stat" data-go="bank"><div class="k">验收通过</div><div class="v ok">${approvedTotal}<span style="font-size:13px;font-weight:500;color:var(--ink-3)"> 题</span></div><div class="s">已确认入库 · 题库共 ${Number(qcount.total) || 0} 题</div></div>
      <div class="wb-stat dm-stat" data-go="proof"><div class="k">需处理</div><div class="v ${stats.pending ? 'bad' : ''}">${stats.pending}<span style="font-size:13px;font-weight:500;color:var(--ink-3)"> 题</span></div><div class="s">待校对 · 我的试卷 ${papers.length} 份</div></div>
    </div>

    <div class="wb-actions">
      <button class="wb-action" data-go="import"><b>＋ 导入一套卷</b><span>Word / PDF / 拍照，先到待校对</span></button>
      <button class="wb-action" data-go="proof"><b>继续校对</b><span>${stats.pending ? `还有 ${stats.pending} 道` : '当前没有待校对'}</span></button>
      <button class="wb-action" data-go="compose"><b>从试题篮组卷</b><span>选题 → 排版 → 导出 Word</span></button>
      <button class="wb-action" data-go="usage"><b>看 AI 花费</b><span>按功能、模型、试卷分账</span></button>
    </div>

    <div class="wb-card" style="margin-bottom:12px">
      <div class="row"><h2>最近导入批次</h2><span class="badge">${recentBatches.length} 份可追溯来源</span><span class="spacer"></span><button class="btn btn-xs" data-go="proof">打开待校对</button></div>
      <div class="wb-list">${recentBatches.length ? recentBatches.map((b) => `
        <div class="dm-batch"><div class="t"><b title="${esc(b.title)}">${esc(b.title)}</b><span>${b.items.length} 条草稿记录 · 待校对 ${b.pending} · 跳过 ${b.rejected}${b.flagged ? ` · 有标记 ${b.flagged}` : ''}</span></div>
          <span class="dm-chip ${b.pending ? 'red' : 'green'}">${b.pending ? `需修 ${b.pending}` : '已通过'}</span>
          <span class="dm-chip green">入库 ${b.approved}</span>
          <button class="btn btn-xs" data-go="proof" data-batch-id="${esc(b.id)}">查看批次</button></div>`).join('') : '<div class="wb-empty">还没有带来源批次的导入记录。上传试卷后，这里会显示实际批次状态。</div>'}</div>
    </div>

    <div class="wb-cols">
      <div class="wb-card">
        <div class="row"><h2>最近待校对</h2><span class="spacer"></span><button class="btn btn-xs" data-go="proof">全部</button></div>
        <div class="wb-list">${recentDrafts.length ? recentDrafts.map((d) => `
          <div class="wb-item"><div class="t"><b title="${previewStem(d.stem, 200) || '未命名题目'}">${previewStem(d.stem, 46) || '未命名题目'}</b><span>${esc(d.subject || '未分类')} · ${dateText(d.createdAt)}</span></div><button class="btn btn-xs" data-go="proof">去校对</button></div>`).join('') : '<div class="wb-empty">没有待校对。导入一套卷子，校对完再入库。</div>'}</div>
      </div>
      <div class="wb-card">
        <div class="row"><h2>最近试卷</h2><span class="spacer"></span><button class="btn btn-xs" data-go="compose">全部</button></div>
        <div class="wb-list">${recentPapers.length ? recentPapers.map((p) => `
          <div class="wb-item"><div class="t"><b>${esc(p.title || '未命名试卷')}</b><span>${(p.items || []).length} 题 · ${dateText(p.updatedAt ?? p.createdAt)}</span></div><button class="btn btn-xs" data-go="compose">打开</button></div>`).join('') : '<div class="wb-empty">还没有试卷。从试题篮或“按条件抽题”开始。</div>'}</div>
      </div>
    </div>

    <div class="wb-card wb-spend" style="margin-top:12px">
      <div class="row"><h2>本月 AI 花费</h2><span class="spacer"></span><span class="hint" style="margin:0">只提醒，不硬停</span></div>
      <div class="row" style="align-items:flex-end;gap:10px;margin-top:4px"><div class="num">${money(spent)}</div><div class="hint" style="margin:0 0 3px">/ ${money(budget.amount)} · 剩 ${money(left)}</div></div>
      <div class="wb-bar"><i style="width:${percent}%"></i></div>
      <div class="row"><span class="hint" style="margin:0">${monthRows.length} 次调用 · 缓存省 ${money(monthRows.reduce((n, r) => n + (Number(r.savedCNY) || 0), 0))}</span><span class="spacer"></span><button class="btn btn-xs" data-go="usage">看明细</button></div>
    </div>`;

  el.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => {
    const batchId = b.dataset.batchId;
    if (b.dataset.go === 'proof' && batchId) goScreen('proof', { batchId });
    else goScreen(b.dataset.go);
  }));
}
