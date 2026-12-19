// AI 用量与花费：真实 token / 金额 / 功能 / 预算。
import * as auth from '../modules/auth/index.js';
import * as usage from '../modules/usage/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { toastError } from '../ui/action.js';
import { esc } from '../ui/util.js';

export const meta = { id: 'usage', title: 'AI 用量与花费', group: '设置', badge: '花费' };

const FEATURES = [
  { id: 'import', name: '整页识别', color: '#2563eb' },
  { id: 'answer', name: '补答案', color: '#0f9d58' },
  { id: 'assistant', name: '助理对话', color: '#7c3aed' },
  { id: 'advice', name: '讲评建议', color: '#d97706' },
  { id: 'content', name: '备课 / 出卷', color: '#0891b2' },
  { id: 'polish', name: '润色', color: '#0e7490' },
  { id: 'reason', name: '错因生成', color: '#be185d' },
  { id: 'formula', name: '公式识别', color: '#db2777' },
  { id: 'probe', name: '连接测试', color: '#98a2b3' },
  { id: 'other', name: '其他', color: '#94a3b8' },
];
const FMAP = Object.fromEntries(FEATURES.map((f) => [f.id, f]));

function money(n, d = 2) {
  if (!Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  if (v !== 0 && Math.abs(v) < 0.01) return '¥' + v.toFixed(4);
  return '¥' + v.toFixed(d);
}
function money4(n) { return '¥' + Number(n || 0).toFixed(4); }
function tokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k';
  return String(v);
}
function pct(n) { return (Number(n) * 100).toFixed(1) + '%'; }
function localDay(at) {
  const d = new Date(at); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function localTime(at) {
  return new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function sum(rows, key) { return rows.reduce((s, r) => s + (Number(r[key]) || 0), 0); }
function startOfMonth() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); }
function rangeRows(rows, range) {
  const now = Date.now();
  const from = range === 'month' ? startOfMonth().getTime() : now - (Number(range) - 1) * 86400000;
  return rows.filter((r) => new Date(r.at).getTime() >= from);
}
function fname(id) { return (FMAP[id] || FMAP.other).name; }
function modelName(r, pricing) {
  const hit = (pricing || []).find((p) => p.id === r.modelId || p.model === r.model || p.model === r.modelId);
  return hit?.label || r.model || r.modelId || '未知';
}

export async function render(el) {
  const s = await auth.session().catch(() => null);
  if (!s) { await goScreen('login'); return; }
  if (s.role === 'student') { await goScreen('student-home'); return; }

  let rows = [];
  let pricing = [];
  let budget = usage.budget();
  let range = 'month';
  let tab = 'overview';
  let fFeature = 'all';
  let fStatus = 'all';

  async function load() {
    await usage.syncFromServer().catch(() => 0);
    rows = usage.list().slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
    pricing = await usage.pricing().catch(() => []);
    budget = usage.budget();
  }
  await load();

  el.innerHTML = `
    <style>
      .usage-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;margin-bottom:14px}
      .usage-kpi{background:#fff;border:1px solid var(--line);border-radius:14px;padding:13px 14px;min-width:0}
      .usage-kpi .k{color:var(--ink-3);font-size:var(--f-xs);display:flex;gap:6px;align-items:center}
      .usage-kpi .v{font-size:23px;font-weight:700;line-height:1.25;margin-top:6px;font-variant-numeric:tabular-nums}
      .usage-kpi .s{color:var(--ink-3);font-size:var(--f-xs);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .usage-grid{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(290px,.9fr);gap:14px}
      .usage-chart{display:flex;align-items:flex-end;gap:3px;height:190px;padding:14px 4px 0;border-bottom:1px solid var(--line)}
      .usage-day{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:flex-end;height:100%;position:relative}
      .usage-day:hover{background:#f7faff}
      .usage-day .seg{width:100%;min-height:0}
      .usage-day .lab{position:absolute;bottom:-18px;left:50%;transform:translateX(-50%);font-size:9px;color:var(--ink-3);white-space:nowrap}
      .usage-legend{display:flex;gap:10px 14px;flex-wrap:wrap;margin-top:22px;font-size:11.5px;color:var(--ink-3)}
      .usage-legend i{width:8px;height:8px;border-radius:2px;display:inline-block;margin-right:4px}
      .usage-bar{height:6px;background:var(--line-soft);border-radius:99px;overflow:hidden;min-width:56px}
      .usage-bar i{display:block;height:100%;border-radius:99px}
      .usage-recs{display:grid;grid-template-columns:1fr 1fr;gap:9px}
      .usage-rec{border:1px solid var(--line);border-radius:10px;padding:10px 11px;background:#fcfdff;font-size:12px}
      .usage-rec b{display:block;margin-bottom:3px}
      .usage-tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin:16px 0 14px;overflow:auto}
      .usage-tabs button{border:0;background:transparent;color:var(--ink-3);padding:9px 11px 11px;border-bottom:2px solid transparent;white-space:nowrap}
      .usage-tabs button.on{color:var(--brand);border-bottom-color:var(--brand);font-weight:700}
      .usage-budget{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(300px,.9fr);gap:14px}
      .usage-alert{padding:10px 12px;border-radius:10px;font-size:12px;margin-bottom:8px;border:1px solid}
      .usage-alert.warn{background:#fffaf0;border-color:#fde4b5;color:#7c4a03}
      .usage-alert.bad{background:#fff6f5;border-color:#f6c9c5;color:#8a1c13}
      .usage-alert.ok{background:#f2fbf5;border-color:#bfe6cc;color:#14532d}
      .usage-detail-filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
      .usage-detail-filters select,.usage-detail-filters input{border:1px solid var(--line);background:#fff;border-radius:9px;padding:7px 9px;font:inherit;font-size:12px}
      .usage-empty{padding:34px 10px;text-align:center;color:var(--ink-3);font-size:12.5px}
      @media(max-width:1080px){.usage-kpis{grid-template-columns:repeat(3,1fr)}.usage-grid,.usage-budget{grid-template-columns:1fr}}
      @media(max-width:640px){.usage-kpis{grid-template-columns:1fr 1fr}.usage-kpi .v{font-size:20px}.usage-recs{grid-template-columns:1fr}}
    </style>

    <h1 class="h1">AI 用量与花费</h1>
    <p class="lede">真实 token 与金额，按功能、模型、试卷分账。只记账目，不存试卷原文、图片和 Key。</p>

    <div class="row" style="gap:6px;flex-wrap:wrap;margin:10px 0 4px" data-ranges>
      <span class="hint">范围</span>
      <button class="btn btn-xs" data-range="month">本月</button>
      <button class="btn btn-xs" data-range="7">近 7 天</button>
      <button class="btn btn-xs" data-range="30">近 30 天</button>
      <span class="spacer"></span>
      <button class="btn btn-xs" data-sync>刷新账本</button>
      <button class="btn btn-xs" data-export>导出 CSV</button>
    </div>

    <div class="usage-tabs" data-tabs>
      <button class="on" data-tab="overview">总览</button>
      <button data-tab="details">调用明细</button>
      <button data-tab="budget">预算与告警</button>
      <button data-tab="prices">模型价格</button>
    </div>

    <section data-panel="overview">
      <div class="usage-kpis" data-kpis></div>
      <div class="usage-grid" style="margin-bottom:14px">
        <div class="card"><div class="card-h"><h2>花费趋势</h2><span class="spacer"></span><span class="hint" data-trend-hint></span></div><div class="card-b"><div data-trend></div><div class="usage-legend" data-legend></div></div></div>
        <div class="card"><div class="card-h"><h2>模型占比</h2><span class="spacer"></span><span class="hint">按金额</span></div><div class="card-b" data-models></div></div>
      </div>
      <div class="usage-grid" style="margin-bottom:14px">
        <div class="card"><div class="card-h"><h2>功能账单</h2><span class="spacer"></span><span class="hint">钱花在哪</span></div><div class="card-b" data-features></div></div>
        <div class="card"><div class="card-h"><h2>省钱建议</h2><span class="spacer"></span><span class="hint">按当前账本算</span></div><div class="card-b" data-recs></div></div>
      </div>
      <div class="card"><div class="card-h"><h2>最近调用</h2><span class="spacer"></span><span class="hint" data-recent-count></span></div><div class="card-b" data-recent></div></div>
    </section>

    <section data-panel="details" hidden>
      <div class="card"><div class="card-h"><h2>调用明细</h2><span class="spacer"></span><span class="badge" data-detail-count></span></div>
        <div class="card-b">
          <div class="usage-detail-filters">
            <select data-f-feature><option value="all">全部功能</option>${FEATURES.map((f) => `<option value="${f.id}">${f.name}</option>`).join('')}</select>
            <select data-f-status><option value="all">全部状态</option><option value="ok">成功</option><option value="error">失败</option></select>
            <span class="spacer"></span><span class="hint" data-detail-sum></span>
          </div>
          <div data-details></div>
        </div>
      </div>
    </section>

    <section data-panel="budget" hidden>
      <div class="usage-budget">
        <div class="card"><div class="card-h"><h2>本月预算</h2><span class="spacer"></span><span class="badge" data-budget-badge></span></div>
          <div class="card-b">
            <div class="row" style="justify-content:space-between;padding:7px 0;border-bottom:1px dashed var(--line-soft)"><span>本月已花</span><b data-b-spent></b></div>
            <div class="row" style="justify-content:space-between;padding:7px 0;border-bottom:1px dashed var(--line-soft)"><span>月预算</span><b data-b-total></b></div>
            <div class="usage-bar" style="margin:9px 0 7px;height:10px"><i data-b-bar></i></div>
            <div class="row" style="justify-content:space-between;padding:7px 0;border-bottom:1px dashed var(--line-soft)"><span>预算剩余</span><b data-b-left></b></div>
            <div class="row" style="justify-content:space-between;padding:7px 0;border-bottom:1px dashed var(--line-soft)"><span>按当前速度，月末约</span><b data-b-forecast></b></div>
            <div class="row" style="justify-content:space-between;padding:7px 0"><span>每页试卷平均</span><b data-b-page></b></div>
            <div style="height:12px"></div>
            <label class="hint" style="display:block;margin-bottom:6px">月预算（元）<input data-b-input type="number" min="1" step="1" style="width:100%;margin-top:5px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;font:inherit"></label>
            <label class="hint" style="display:block;margin-bottom:6px">提醒阈值（%）<input data-b-threshold type="number" min="10" max="100" step="5" style="width:100%;margin-top:5px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;font:inherit"></label>
            <p class="hint" style="margin:6px 0 10px">按你的选择：只提醒，不硬停；达到预算也不会拦截调用。</p>
            <button class="btn btn-primary" data-b-save>保存预算</button>
          </div>
        </div>
        <div class="card"><div class="card-h"><h2>告警与建议</h2><span class="spacer"></span><span class="hint">预算先于账单</span></div><div class="card-b" data-alerts></div></div>
      </div>
    </section>

    <section data-panel="prices" hidden>
      <div class="card"><div class="card-h"><h2>模型价格表</h2><span class="spacer"></span><span class="hint">元 / 百万 token；按厂商分别配置</span></div><div class="card-b" data-prices></div>
      <div class="card-b" style="padding-top:0"><div class="usage-alert ok">价格用于本地估算，最终以厂商账单为准；调价只影响新调用，不改历史账。</div></div></div>
    </section>`;

  const q = (sel) => el.querySelector(sel);
  const qa = (sel) => [...el.querySelectorAll(sel)];

  function paintKpis() {
    const list = rangeRows(rows, range);
    const cost = sum(list, 'costCNY');
    const prompt = sum(list, 'promptTokens');
    const cache = prompt ? sum(list, 'cachedTokens') / prompt : 0;
    const imports = list.filter((r) => r.feature === 'import');
    const perPage = imports.length ? sum(imports, 'costCNY') / imports.length : 0;
    const month = rangeRows(rows, 'month');
    const mcost = sum(month, 'costCNY');
    const left = Math.max(0, budget.amount - mcost);
    const ok = list.filter((r) => r.status === 'ok').length;
    const cards = [
      [range === 'month' ? '本月花费' : '所选范围花费', money(cost), `${list.length} 次调用`],
      ['预算剩余', money(left), `本月 ${money(mcost)} / ${money(budget.amount)}`],
      ['调用次数', String(list.length), `成功 ${list.length ? pct(ok / list.length) : '—'}`],
      ['Token 总量', tokens(sum(list, 'totalTokens')), `输入 ${tokens(prompt)} · 输出 ${tokens(sum(list, 'completionTokens'))}`],
      ['缓存命中', pct(cache), `省下 ${money4(sum(list, 'savedCNY'))}`],
      ['每页试卷', money4(perPage), `整页识别 ${imports.length} 页`],
    ];
    q('[data-kpis]').innerHTML = cards.map(([k, v, s]) => `<div class="usage-kpi"><div class="k"><span class="badge" style="padding:0;border:0;background:transparent;color:var(--brand)">●</span>${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`).join('');
  }

  function paintTrend() {
    const list = rangeRows(rows, range);
    const byDay = new Map();
    for (const r of list) {
      const d = localDay(r.at);
      if (!byDay.has(d)) byDay.set(d, {});
      byDay.get(d)[r.feature] = (byDay.get(d)[r.feature] || 0) + (Number(r.costCNY) || 0);
    }
    const days = [...byDay.keys()].sort();
    const max = Math.max(0.0001, ...days.map((d) => Object.values(byDay.get(d)).reduce((s, v) => s + v, 0)));
    q('[data-trend]').innerHTML = days.length ? `<div class="usage-chart">${days.map((d) => {
      const parts = FEATURES.filter((f) => byDay.get(d)[f.id]).map((f) => {
        const v = byDay.get(d)[f.id];
        return `<div class="seg" title="${d} · ${f.name}：${money(v, 4)}" style="height:${Math.max(1, (v / max) * 100)}%;background:${f.color}"></div>`;
      }).join('');
      return `<div class="usage-day" title="${d}：${money(Object.values(byDay.get(d)).reduce((s, v) => s + v, 0), 4)}">${parts}<span class="lab">${d.slice(5)}</span></div>`;
    }).join('')}</div>` : `<div class="usage-empty">这个范围还没有调用。去导入一套卷子试试。</div>`;
    q('[data-trend-hint]').textContent = days.length ? `${days.length} 天 · 最高 ${money(max)}` : '暂无数据';
    q('[data-legend]').innerHTML = FEATURES.filter((f) => list.some((r) => r.feature === f.id)).map((f) => `<span><i style="background:${f.color}"></i>${f.name}</span>`).join('');
  }

  function paintModels() {
    const list = rangeRows(rows, range);
    const total = sum(list, 'costCNY') || 0;
    const agg = new Map();
    for (const r of list) {
      const k = modelName(r, pricing);
      agg.set(k, (agg.get(k) || 0) + (Number(r.costCNY) || 0));
    }
    const entries = [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    q('[data-models]').innerHTML = entries.length ? `<table class="table"><thead><tr><th>模型</th><th class="right">金额</th><th class="right">占比</th></tr></thead><tbody>${entries.map(([name, v]) => `<tr><td>${esc(name)}</td><td class="right mono">${money(v)}</td><td class="right">${pct(total ? v / total : 0)}</td></tr>`).join('')}</tbody></table>` : `<div class="usage-empty">暂无数据</div>`;
  }

  function paintFeatures() {
    const list = rangeRows(rows, range);
    const total = sum(list, 'costCNY') || 0;
    const agg = FEATURES.map((f) => {
      const arr = list.filter((r) => r.feature === f.id);
      return { ...f, calls: arr.length, tokens: sum(arr, 'totalTokens'), cost: sum(arr, 'costCNY') };
    }).filter((f) => f.calls).sort((a, b) => b.cost - a.cost);
    q('[data-features]').innerHTML = agg.length ? `<table class="table"><thead><tr><th>功能</th><th class="right">调用</th><th class="right">Token</th><th class="right">金额</th><th style="width:100px">占比</th></tr></thead><tbody>${agg.map((f) => `<tr><td><span style="display:inline-block;width:7px;height:7px;border-radius:2px;background:${f.color};margin-right:6px"></span>${f.name}</td><td class="right">${f.calls}</td><td class="right">${tokens(f.tokens)}</td><td class="right mono">${money(f.cost)}</td><td><div class="usage-bar"><i style="width:${Math.max(2, total ? (f.cost / total) * 100 : 0)}%;background:${f.color}"></i></div></td></tr>`).join('')}</tbody></table>` : `<div class="usage-empty">暂无数据</div>`;
  }

  function paintRecs() {
    const list = rangeRows(rows, range);
    const total = sum(list, 'costCNY') || 0;
    const fails = list.filter((r) => r.status === 'error');
    const imports = list.filter((r) => r.feature === 'import');
    const perPage = imports.length ? sum(imports, 'costCNY') / imports.length : 0;
    const expensive = list.filter((r) => (Number(r.costCNY) || 0) > 0.01);
    const share = total ? sum(expensive, 'costCNY') / total : 0;
    q('[data-recs]').innerHTML = `
      <div class="usage-rec"><b>缓存省下 ${money4(sum(list, 'savedCNY'))}</b>同一页重复识别命中缓存，不重复计费。</div>
      <div class="usage-rec"><b>失败 ${fails.length} 次 / ${money4(sum(fails, 'costCNY'))}</b>失败也会消耗 token，建议当天检查 Key 与配额。</div>
      <div class="usage-rec"><b>每页 ${money4(perPage)}</b>一套 20 页约 ${money(perPage * 20, 4)}；偏高先查重复识别。</div>
      <div class="usage-rec"><b>高单价调用占 ${pct(share)}</b>长材料用旗舰模型最贵，可对比 Flash 档质量后再切。</div>`;
  }

  function rowHtml(r, withRef = false) {
    return `<tr><td class="mono">${esc(localTime(r.at))}</td><td>${esc(fname(r.feature))}</td><td>${esc(modelName(r, pricing))}</td><td class="right mono">${tokens(r.promptTokens)} / ${tokens(r.completionTokens)}</td><td class="right mono">${money(r.costCNY, 4)}</td><td class="right mono">${(Number(r.latencyMs) / 1000).toFixed(1)}s</td><td>${r.status === 'ok' ? '<span class="badge ok">成功</span>' : '<span class="badge bad">失败</span>'}</td>${withRef ? `<td class="mono" style="color:var(--ink-3);font-size:11px">${esc(r.ref || '—')}</td>` : ''}</tr>`;
  }
  function paintRecent() {
    const list = rangeRows(rows, range).slice(0, 8);
    q('[data-recent-count]').textContent = list.length ? `${list.length} 条` : '';
    q('[data-recent]').innerHTML = list.length ? `<table class="table"><thead><tr><th>时间</th><th>功能</th><th>模型</th><th class="right">输入/输出</th><th class="right">金额</th><th class="right">耗时</th><th>状态</th></tr></thead><tbody>${list.map((r) => rowHtml(r)).join('')}</tbody></table>` : `<div class="usage-empty">还没有调用记录。去导入一套卷子试试。</div>`;
  }

  function paintDetails() {
    let list = rangeRows(rows, range);
    if (fFeature !== 'all') list = list.filter((r) => r.feature === fFeature);
    if (fStatus !== 'all') list = list.filter((r) => r.status === fStatus);
    list = list.slice(0, 300);
    q('[data-detail-count]').textContent = `${list.length} 条`;
    q('[data-detail-sum]').textContent = `合计 ${money(sum(list, 'costCNY'))} · ${tokens(sum(list, 'totalTokens'))} tokens`;
    q('[data-details]').innerHTML = list.length ? `<table class="table"><thead><tr><th>时间</th><th>功能</th><th>模型</th><th class="right">输入/输出</th><th class="right">金额</th><th class="right">耗时</th><th>状态</th><th>关联</th></tr></thead><tbody>${list.map((r) => rowHtml(r, true)).join('')}</tbody></table>` : `<div class="usage-empty">没有匹配的调用。</div>`;
  }

  function paintBudget() {
    const month = rangeRows(rows, 'month');
    const spent = sum(month, 'costCNY');
    const now = new Date();
    const day = now.getDate();
    const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const forecast = day ? spent / day * days : spent;
    const imports = month.filter((r) => r.feature === 'import');
    const perPage = imports.length ? sum(imports, 'costCNY') / imports.length : 0;
    q('[data-b-spent]').textContent = money(spent);
    q('[data-b-total]').textContent = money(budget.amount);
    q('[data-b-left]').textContent = money(Math.max(0, budget.amount - spent));
    q('[data-b-forecast]').textContent = money(forecast) + (forecast > budget.amount ? ' · 可能超预算' : '');
    q('[data-b-page]').textContent = money4(perPage);
    q('[data-b-bar]').style.width = Math.min(100, budget.amount ? (spent / budget.amount) * 100 : 0) + '%';
    q('[data-b-bar]').style.background = spent >= budget.amount ? 'linear-gradient(90deg,#dc2626,#f87171)' : spent >= budget.amount * budget.alertAt / 100 ? 'linear-gradient(90deg,#d97706,#fbbf24)' : 'linear-gradient(90deg,#2563eb,#60a5fa)';
    q('[data-b-input]').value = budget.amount;
    q('[data-b-threshold]').value = budget.alertAt;
    const alerts = [];
    if (spent >= budget.amount) alerts.push(['bad', '已超预算', `本月 ${money(spent)}，超过预算 ${money(budget.amount)}；按你的设置只提醒，不硬停。`]);
    else if (spent >= budget.amount * budget.alertAt / 100) alerts.push(['warn', `已到 ${budget.alertAt}% 阈值`, `本月 ${money(spent)} / ${money(budget.amount)}，按当前速度月末约 ${money(forecast)}。`]);
    else alerts.push(['ok', '预算正常', `本月 ${money(spent)} / ${money(budget.amount)}，剩余 ${money(budget.amount - spent)}。`]);
    if (forecast > budget.amount * 1.1) alerts.push(['warn', '月末预测偏高', `按当前速度约 ${money(forecast)}，建议检查整页识别重复调用。`]);
    const fails = month.filter((r) => r.status === 'error');
    if (fails.length) alerts.push(['warn', `失败调用 ${fails.length} 次`, `失败也消耗 ${money4(sum(fails, 'costCNY'))}，建议排查 Key / 配额。`]);
    q('[data-alerts]').innerHTML = alerts.map(([t, title, desc]) => `<div class="usage-alert ${t}"><b>${esc(title)}</b><div style="margin-top:3px;line-height:1.55">${esc(desc)}</div></div>`).join('');
    q('[data-budget-badge]').textContent = spent >= budget.amount ? '已超预算' : spent >= budget.amount * budget.alertAt / 100 ? '接近预算' : '预算正常';
    q('[data-budget-badge]').className = 'badge ' + (spent >= budget.amount ? 'bad' : spent >= budget.amount * budget.alertAt / 100 ? 'warn' : 'ok');
  }

  function paintPrices() {
    q('[data-prices]').innerHTML = pricing.length ? `<table class="table"><thead><tr><th>厂商</th><th>模型</th><th class="right">输入 / 百万</th><th class="right">输出 / 百万</th><th class="right">缓存输入</th><th>说明</th></tr></thead><tbody>${pricing.map((p) => `<tr><td>${esc(p.provider || '')}</td><td>${esc(p.label || p.model || '')}</td><td class="right mono">${Number(p.input) === 0 ? '免费' : '¥' + p.input}</td><td class="right mono">${Number(p.output) === 0 ? '免费' : '¥' + p.output}</td><td class="right mono">${Number(p.cachedInput) === 0 ? '—' : '¥' + p.cachedInput}</td><td style="color:var(--ink-3)">${esc(p.note || '')}</td></tr>`).join('')}</tbody></table>` : `<div class="usage-empty">价格表需要服务端启动（8787）；当前只显示账本。</div>`;
  }

  function paint() {
    qa('[data-range]').forEach((b) => b.classList.toggle('btn-primary', b.dataset.range === range));
    qa('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    qa('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
    paintKpis(); paintTrend(); paintModels(); paintFeatures(); paintRecs(); paintRecent(); paintDetails(); paintBudget(); paintPrices();
  }

  async function sync() {
    try { await usage.syncFromServer(); rows = usage.list().slice().sort((a, b) => String(b.at).localeCompare(String(a.at))); pricing = await usage.pricing(); budget = usage.budget(); paint(); toast('账本已刷新'); }
    catch (e) { toastError(e); }
  }

  qa('[data-range]').forEach((b) => b.addEventListener('click', () => { range = b.dataset.range; paint(); }));
  qa('[data-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; paint(); }));
  q('[data-f-feature]')?.addEventListener('change', (e) => { fFeature = e.target.value; paintDetails(); });
  q('[data-f-status]')?.addEventListener('change', (e) => { fStatus = e.target.value; paintDetails(); });
  q('[data-sync]')?.addEventListener('click', sync);
  q('[data-b-save]')?.addEventListener('click', () => {
    budget = usage.setBudget({ amount: Number(q('[data-b-input]').value), alertAt: Number(q('[data-b-threshold]').value) });
    paintBudget(); paintKpis(); toast('预算已保存（只提醒，不硬停）');
  });
  q('[data-export]')?.addEventListener('click', () => {
    const list = rangeRows(rows, range);
    const head = ['时间', '功能', '模型', '输入token', '输出token', '缓存token', '金额CNY', '耗时ms', '状态', '关联'];
    const csv = '\ufeff' + [head, ...list.map((r) => [r.at, fname(r.feature), modelName(r, pricing), r.promptTokens, r.completionTokens, r.cachedTokens, Number(r.costCNY).toFixed(6), r.latencyMs, r.status, r.ref])]
      .map((row) => row.map((v) => `"${String(v ?? '').replaceAll('"', '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'ai-usage.csv'; a.click(); URL.revokeObjectURL(a.href);
    toast('已导出当前范围');
  });

  paint();
}
