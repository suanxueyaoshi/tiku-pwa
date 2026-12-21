// 批次验收：演示页第 3 步——完整性门槛，阻塞项没清完不让入库。
// 只用真数据：草稿来自 proof，检查复用 paperIntegrity / auditDraft。
// 没有豁免、没有强制入库：验收不过就进不了下一步。
import * as proof from '../modules/proof/index.js';
import * as bank from '../modules/bank/index.js';
import { auditBatch } from '../modules/proof/batch-audit.js';
import { goScreen, toast } from '../modules/shell/index.js';
import { paperIntegrity } from '../modules/proof/integrity.js';
import { auditDraft } from '../modules/proof/audit.js';
import { esc } from '../ui/util.js';

export const meta = { id: 'acceptance', title: '批次审计', group: '备课', badge: '事后核验' };

function batchKeyOf(d) { return String(d.batchId || d.sourceDocId || ''); }

/**
 * 算一个批次的验收结果。
 * 四项阻塞（对应演示页）：题号覆盖 / 公式·结构疑点 / 原页凭证 / 答案来源。
 * 外加卷级完整性 paperIntegrity。
 */
function evaluate(drafts) {
  const pending = drafts.filter((d) => d.status === 'pending');
  const approved = drafts.filter((d) => d.status === 'approved');
  const rejected = drafts.filter((d) => d.status === 'rejected');
  const blocks = [];       // { kind, msg, ids:[] } —— 必须清掉
  const notes = [];        // { kind, msg } —— 只提示

  // ① 待校对没清完
  if (pending.length) blocks.push({ kind: '待校对', msg: `还有 ${pending.length} 道题没确认（草稿不会自动入库）`, ids: pending.map((d) => d.id) });

  // ② 公式/结构疑点：auditDraft 的 error 级才算阻塞
  const formulaBad = [];
  for (const d of approved) {
    const errs = auditDraft(d).filter((x) => x.level === 'error');
    if (errs.length) formulaBad.push({ id: d.id, no: d.no, msg: errs[0].msg });
  }
  if (formulaBad.length) blocks.push({ kind: '公式/结构', msg: `${formulaBad.length} 道已入库题仍有结构错误：${formulaBad.slice(0, 2).map((x) => `第${x.no || '?'}题 ${x.msg}`).join('；')}`, ids: formulaBad.map((x) => x.id) });

  // ③ 原页凭证缺失
  const noCrop = approved.filter((d) => !d.sourceCrop && !d.sourceRef?.present && !d.sourceDocId && !d.source_file);
  if (noCrop.length) blocks.push({ kind: '原页凭证', msg: `${noCrop.length} 道题没有原件/原页证据，无法回指核对`, ids: noCrop.map((d) => d.id) });

  // ④ 答案来源缺失
  const noAnswer = approved.filter((d) => !String(d.answer ?? '').trim());
  if (noAnswer.length) blocks.push({ kind: '答案来源', msg: `${noAnswer.length} 道题还没有答案，确认来源卷后再补`, ids: noAnswer.map((d) => d.id) });

  // ⑤ 卷级完整性
  const pi = paperIntegrity(drafts);
  for (const it of pi.issues.slice(0, 8)) blocks.push({ kind: '完整性', msg: it.msg, ids: it.id ? [it.id] : [] });

  if (rejected.length) notes.push({ kind: '已跳过', msg: `${rejected.length} 道已跳过（明确不入库）` });
  if (pi.coverage != null) notes.push({ kind: '题号覆盖', msg: `覆盖率 ${pi.coverage}%` });

  return { pending, approved, rejected, blocks, notes, pi };
}

export async function render(el) {
  let all;
  try { all = await proof.list({ status: 'all', limit: 50000, strict: true }); }
  catch (error) {
    el.innerHTML = '<div class="card" style="padding:20px;color:#b42318"><h2>批次数据读取失败</h2><p>' + esc(error?.message || '未知错误') + '</p><p>为避免读取失败被误报成空批次，本页已停止显示审计结论。</p></div>';
    return;
  }
  const groups = new Map();
  const ungrouped = [];
  for (const d of all) {
    const k = batchKeyOf(d);
    if (!k) { ungrouped.push(d); continue; }
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  const batches = [...groups.entries()].map(([key, items]) => {
    const label = items.find((d) => d.sourceFileName)?.sourceFileName
      || items.find((d) => d.paper?.title)?.paper.title
      || items.find((d) => d.source)?.source || `批次 ${key.slice(0, 8)}`;
    return { key, label, items, latest: Math.max(...items.map((d) => Number(d.createdAt) || Date.parse(d.createdAt) || 0)) };
  }).sort((a, b) => b.latest - a.latest);

  const approvedIds = [...new Set(all.filter((d) => d.status === 'approved' && d.questionId).map((d) => d.questionId))];
  const bankQuestions = await Promise.all(approvedIds.map((id) => bank.get(id).catch(() => null)));
  const verifiedBankIds = bankQuestions.filter(Boolean).map((q) => q.id);

  el.innerHTML = `
    <style>
      .ac-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}
      .ac-head h1{margin:0;font-size:24px}
      .ac-flow{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px}
      .ac-step{padding:7px 12px;border-radius:9px;background:#eef1f6;color:#718096;font-size:var(--f-xs)}
      .ac-step.done{background:#e8f7ee;color:#147848}.ac-step.on{background:#eaf1ff;color:#205bd0;font-weight:650}
      .ac-card{background:#fff;border:1px solid var(--line);border-radius:13px;padding:17px 19px;margin-bottom:13px;box-shadow:var(--shadow-1)}
      .ac-batch{display:flex;gap:10px;align-items:center;padding:11px 0;border-bottom:1px dashed var(--line-soft)}
      .ac-batch:last-child{border-bottom:0}
      .ac-batch .t{flex:1;min-width:0}
      .ac-batch .t b{display:block;font-size:var(--f-sm);font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .ac-batch .t span{font-size:var(--f-xs);color:var(--ink-3)}
      .ac-chip{background:#f1f4f8;border-radius:20px;padding:4px 9px;font-size:var(--f-xs);color:#536176}
      .ac-chip.green{background:#e8f7ee;color:#14804a}.ac-chip.red{background:#fff0ee;color:#c53929}.ac-chip.amber{background:#fff4e5;color:#a55b00}
      .ac-block{display:flex;gap:9px;align-items:flex-start;padding:9px 11px;border:1px solid #f2c8c2;background:#fff7f5;border-radius:9px;margin-bottom:7px;color:#a73427;font-size:var(--f-sm)}
      .ac-ok{display:flex;gap:9px;align-items:center;padding:13px 15px;border:1px solid #c9ebd5;background:#f2fbf5;border-radius:10px;color:#237648;font-size:var(--f-sm)}
      .ac-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:10px 0 14px}
      .ac-metric{background:var(--surface-2);border:1px solid var(--line);border-radius:10px;padding:11px 13px}
      .ac-metric .k{font-size:var(--f-xs);color:var(--ink-3)}
      .ac-metric .v{font-size:22px;font-weight:750;margin-top:3px;font-variant-numeric:tabular-nums}
      @media(max-width:900px){.ac-metrics{grid-template-columns:1fr 1fr}}
    </style>
    <div class="ac-head">
      <div><h1>批次验收</h1><p style="margin:4px 0 0;color:var(--ink-3);font-size:var(--f-sm)">逐题审批后的批次审计报告；本页不执行批量入库。</p></div>
    </div>
    <div class="ac-flow">
      <span class="ac-step done">1 导入批次</span><span style="color:#b0b8c5">›</span>
      <span class="ac-step done">2 逐题校对</span><span style="color:#b0b8c5">›</span>
      <span class="ac-step on">3 批次验收</span><span style="color:#b0b8c5">›</span>
      <span class="ac-step">4 入库复用</span>
    </div>

    <div class="ac-card">
      <div class="row"><b>选择要审计的批次</b><span class="spacer"></span><span class="hint" style="margin:0">共 ${batches.length} 个批次 · 未归批记录 ${ungrouped.length} 条</span></div>
      <div style="margin-top:8px">${batches.length ? batches.map((b) => `
        <div class="ac-batch">
          <div class="t"><b title="${esc(b.label)}">${esc(b.label)}</b><span>${b.items.length} 条草稿记录</span></div>
          <button class="btn btn-xs" data-ac="${esc(b.key)}">查看审计</button>
        </div>`).join('') : '<div style="padding:18px 0;color:var(--ink-3);font-size:var(--f-sm)">还没有批次。先去「录题」导入一套卷。</div>'}</div>
    </div>
    ${ungrouped.length ? `<div class="ac-card"><b>未归批记录（${ungrouped.length}）</b><p class="hint">以下记录没有批次编号，不会被悄悄归入其他批次。</p>${ungrouped.slice(0,30).map((d) => `<div class="ac-batch"><div class="t"><b>${esc(d.no ? `第${d.no}题` : '无题号记录')}</b><span>${esc(String(d.stem || '').slice(0,80))}</span></div><span class="ac-chip">${esc(d.status || '未知状态')}</span></div>`).join('')}${ungrouped.length > 30 ? `<p class="hint">另有 ${ungrouped.length - 30} 条未展示，但已计入总数。</p>` : ''}</div>` : ''}
    <div data-ac-result></div>`;

  const resultEl = el.querySelector('[data-ac-result]');
  function showBatch(key) {
    const b = batches.find((x) => x.key === key);
    if (!b) return;
    const audited = auditBatch(b.items, { bankQuestionIds: verifiedBankIds });
    const r = { ...audited, blocks: [...audited.blockers, ...audited.reviews], pi: audited.integrity };
    resultEl.innerHTML = `
      <div class="ac-card">
        <div class="row"><h2 style="margin:0;font-size:var(--f-md)">审计：${esc(b.label)}</h2><span class="spacer"></span><span class="ac-chip ${r.blockers.length ? 'red' : 'amber'}">${r.blockers.length ? `阻塞 ${r.blockers.length} 项` : `待人工核验 ${r.reviews.length} 项`}</span></div>
        <div class="ac-metrics">
          <div class="ac-metric"><div class="k">待校对</div><div class="v" style="color:${r.pending.length ? '#c53929' : '#14804a'}">${r.pending.length}</div></div>
          <div class="ac-metric"><div class="k">已通过</div><div class="v" style="color:#14804a">${r.approved.length}</div></div>
          <div class="ac-metric"><div class="k">已跳过</div><div class="v">${r.rejected.length}</div></div>
          <div class="ac-metric"><div class="k">覆盖率</div><div class="v">${r.pi.coverage == null ? '—' : r.pi.coverage + '%'}</div></div>
        </div>
        ${r.blockers.length ? `<div style="font-weight:650;margin:4px 0 9px;font-size:var(--f-sm)">阻塞项：</div>${r.blockers.map((x) => `<div class="ac-block"><b style="white-space:nowrap">${esc(x.code)}</b><span>${esc(x.msg)}</span></div>`).join('')}` : `<div class="ac-ok">没有结构性阻塞项；仍须完成下列人工核验。</div>`}
        ${r.reviews.length ? `<div style="font-weight:650;margin:12px 0 8px;font-size:var(--f-sm)">待人工核验：</div>${r.reviews.map((x) => `<div class="ac-block"><b style="white-space:nowrap">${esc(x.code)}</b><span>${esc(x.msg)}</span></div>`).join('')}` : ''}
        ${r.notes.length ? `<div class="row" style="gap:8px;margin-top:10px">${r.notes.map((n) => `<span class="ac-chip amber">${esc(n)}</span>`).join('')}</div>` : ''}
        <div class="row" style="margin-top:14px;gap:8px">
          <button class="btn" data-to-proof>回到逐题校对</button>
        </div>
        <p class="hint" style="margin:9px 0 0">逐题入库由校对页审批闸门执行；本页只做事后核验。</p>
      </div>`;
    resultEl.querySelector('[data-to-proof]').addEventListener('click', () => goScreen('proof'));
    resultEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  el.querySelectorAll('[data-ac]').forEach((btn) => btn.addEventListener('click', () => showBatch(btn.dataset.ac)));
  if (batches.length) showBatch(batches[0].key);
}
