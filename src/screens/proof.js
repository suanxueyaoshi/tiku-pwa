// 校对：逐题确认草稿 → 入库
// 界面设计（用户要求）：
//   ① 原文：文档里读到的原样文字（渲染出来，不是代码）
//   ② 左边：切出来的结果，**点哪儿改哪儿**（就在原地编辑）
//   ③ 右边：改完入库的样子，实时跟着变
import { askPrompt, askChoice } from '../ui/ask.js';
import { confirmAction, toastError } from '../ui/action.js';
import { humanError } from '../ui/errors.js';
import { proofToolbar } from './proof/toolbar.js';
import { parseBatchAnswerText, matchPendingBatchAnswers } from '../modules/proof/batch-answers.js';
import * as proof from '../modules/proof/index.js';
import * as chapter from '../modules/bank/chapter.js';
import { chapterOptionsHtml } from './bank/chapter-ui.js';
import { auditSummary } from '../modules/proof/audit.js';
import { firstPassLine } from '../modules/proof/first-pass.js';
import { fieldConfidence, confidenceTier, midTierCandidates } from '../modules/proof/confidence.js';
import { THRESHOLDS as T } from '../modules/parser/thresholds.js';
import { loadCalibration } from '../modules/importer/rules.js';
import { libraryWithAsset } from '../modules/proof/asset-store.js';
import { diffText } from '../modules/proof/diff.js';
import { judgeCrossCheck, adoptionPatch } from '../modules/proof/cross-check.js';
import { suggestEdits, diffFragment } from '../modules/proof/correction-map.js';
import { openMemoryPanel, rebuildMemory } from './proof/memory-panel.js';
import { openCrossCheck } from './proof/cross-check-dialog.js';
import { openFormulaSourceEditor } from './proof/formula-source-editor.js';
import { filterDrafts, sortByPaperOrder, sortByRisk, withRiskScores } from '../modules/proof/nav.js';
import { riskScoreOf } from '../modules/proof/approval.js';
import { pageSpanOf } from '../modules/proof/cross-page.js';
import { sourceMappingOf } from '../modules/proof/source-mapping.js';
import * as data from '../modules/data/index.js';
import { inferAll } from '../modules/importer/meta.js';
import * as renderMod from '../modules/render/index.js';
import { normalizeImageSources } from '../modules/render/image-list.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { openTableEditor } from './proof/table-editor.js';
import { installPasteSanitizer } from '../ui/clipboard.js';
import { reviewQueue, FLAG_REASONS } from '../modules/proof/feedback.js';
import { integrityIssues, paperIntegrity } from '../modules/proof/integrity.js';
import { buildFeedbackPack, feedbackPackText } from '../modules/proof/feedback-pack.js';
import { variantHtml } from '../modules/importer/variants.js';
import { audioHtml } from '../modules/importer/audio.js';
import { showBatchResult } from './proof/batch-result.js';
import { openImageZoom, openAudioDialog, openCropCompare } from './proof/dialogs.js';
import { canShowSourcePage, openSourcePage, pageImageOf, cropQuestionImages, cropSourceForDraft, recropSourceForDraft, stitchImages, originalPagesOf, renderDocxOriginal, loadSourceDoc } from './proof/source-page.js';
import { buildFormulaMessages, parseFormulaReply, planFormulaFix, replaceFormulas, formulaPlanLine } from '../modules/parser/formula-ai.js';
import { recognizeCrop } from '../modules/importer/crop-ocr.js';
import { collectFormulaTargets, formulaTargetsLine, collectFormulaUpdate, formulaFieldLabel } from '../modules/parser/formula-targets.js';
import { selectExamples, formatCaseExamples, caseLibraryLine, shapeFingerprint } from '../modules/proof/case-library.js';
import { SYMBOL_GROUPS, resolveInsert, emptySlotsInMath } from '../modules/proof/formula-palette.js';
import {
  EDIT_FIELDS, draftValue, valuePatch, fieldSnapshot, recognitionOriginal,
  suspectSegments, batchTargets, batchSummary,
} from '../modules/proof/inline-edit.js';
import { toEditableHtml, readEditable, humanize } from '../modules/proof/wysiwyg.js';
import { chatText, isReady as aiReady } from '../modules/ai/index.js';
import { renderTypeStats, collectDraft } from './proof/fragments.js';
import { subjectOptionsHtml, subjectLabel, subjectName, UNCLASSIFIED_SUBJECT, getSubject, typeLabel } from '../modules/subject/index.js';
import { EXAM_TYPES, yearOptions, REGIONS } from '../modules/bank/exam-meta.js';

export const meta = { id: 'proof', title: '待校对', group: '备课', badge: '待确认' };

const TYPES = { choice: '单选题', multi: '多选题', judge: '判断题', fill: '填空题', solve: '解答题' };   // 数学兜底（老数据没写 subject 时用）
const GRADES = ['', '初一', '初二', '初三', '高一', '高二', '高三', '中职一', '中职二', '中职三'];
const SOURCES = ['', '真题', '模拟', '自编', '改编', '教材'];
// 2 = 题号行排除卷首说明后重切；老草稿带着 v1 的错图（切到「1.本试卷…」）要自动换掉。
const SOURCE_CROP_VERSION = 2;
const hasSourceDocument = (d) => Boolean(
  d?.sourceCrop || d?.sourceRef?.present || d?.sourceRef?.sourceDocId || d?.sourceDocId || d?.source_file,
);

let proofUiAbort = null;
const state = {
  viewMode: 'original', idx: 0, list: [], all: [], allRows: [], batchStats: null, batchFilterId: null, bulk: false, issues: new Map(),
  typeFilter: '', cropTried: new Set(), cropLoading: new Set(), memory: null,
  // P0-2 异常优先：默认风险优先，但只是排序——不隐藏任何题。
  sortMode: 'paper', riskFilter: 'all',
};
let keyHandler = null;
// 批量快速过的单题入库：和单题精修一样，遇到审批/查重闸门必须老师逐条确认，
// 不允许批量流程自动确认低可信度题，也不允许绕过硬阻断。
async function approveBulkWithGate(d, patch) {
  let approval = null;
  let forceDup = false;
  for (let round = 0; round < 4; round += 1) {
    try {
      return await proof.approve(d.id, patch, { force: forceDup, approval });
    } catch (err) {
      if (err.code === 'E_APPROVAL_BLOCKED') {
        const detail = (err.blockers ?? []).map((x) => `· ${x.msg}`).join('\n');
        await confirmAction(
          `这道题不能入库：\n${detail || err.message}\n\n请回原页补好证据（看原页 / 重新切图）再确认。`,
          { title: '缺原页证据 · 已拦下', okText: '知道了' },
        );
        return null;
      }
      if (err.code === 'E_APPROVAL_CONFIRM') {
        const detail = (err.warnings ?? []).map((x) => `· ${x.msg}`).join('\n')
          || String(err.message ?? '').split('；').map((x) => `· ${x}`).join('\n');
        const ok = await confirmAction(
          `自动检查发现这几处疑点：\n${detail}\n\n` +
          '批量入库同样要逐题确认。要现在入库吗？\n点“取消”= 不入库，回去再核。',
          { title: '有疑点 · 二次确认', okText: '仍要入库' },
        );
        if (!ok) return null;
        approval = { ...(err.approval ?? {}), confirmed: true, forced: false, reason: '' };
        continue;
      }
      if (err.code === 'E_DUPLICATE_CONFIRM') {
        const m = err.check?.matches?.[0];
        const dupOk = await confirmAction(
          `发现几乎一样的题（${m?.score ?? 0}%）：\n\n` +
          `${String(m?.stem ?? '').slice(0, 240)}\n\n` +
          '确定还要入库吗？\n点“取消”= 不入库，保留待校对。',
        );
        if (!dupOk) return null;
        forceDup = true;
        continue;
      }
      throw err;
    }
  }
  throw new Error('确认流程没走完，题没入库');
}
// 即时改题：每道题打开时存一份识别原值快照（还原用）+ 当前聚焦的原文行号。
// 快照按 id 存，切题回来还是同一份；入库/跳过时清掉，避免攒垃圾。
const fieldOriginals = new Map();

export async function render(el, ctx = {}) {
  proofUiAbort?.abort();
  proofUiAbort = new AbortController();
  const uiSignal = proofUiAbort.signal;
  state.batchFilterId = ctx?.batchId ? String(ctx.batchId) : null;
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  state.chapters = await chapter.list().catch(() => []);

  el.innerHTML = `
    ${proofToolbar()}
    <div class="card" data-main><span class="badge">读取中…</span></div>
    <div data-batch-result></div>`;

  /* ================= 批量工具：填答案（识别没读到答案表时的手动补丁） ================= */

  // ① 批量填答案：贴「1 B」这样的行
  el.querySelector('[data-batch-answer]')?.addEventListener('click', async () => {
    const pendingRows = await proof.list({ status: 'pending' });
    const pending = state.batchFilterId
      ? pendingRows.filter((d) => String(d.batchId || d.sourceDocId || '') === state.batchFilterId)
      : pendingRows;
    if (!pending.length) { toast('没有待校对的题'); return; }
    const box = await askPrompt('把答案贴进来：每行一个，格式「题号 答案」\n例如：\n1 B\n2 A\n21 -1<x<3\n\n共 ' + pending.length + ' 道待校对', '');
    if (!box) return;
    const answers = parseBatchAnswerText(box);
    if (!answers.size) { toast('没看懂：每行要写成「题号 空格 答案」，例如 1 B', 6000); return; }
    const plan = matchPendingBatchAnswers(answers, pending);
    let done = 0;
    const failed = [];
    for (const hit of plan.matched) {
      const d = hit.draft;
      try { await proof.update(d.id, { answer: hit.answer }); done++; }
      catch (e) { failed.push({ no: hit.no, id: d.id, reason: humanError(e) }); }
    }
    const ambiguousText = plan.ambiguous.length
      ? '；重复题号未修改：' + plan.ambiguous.map((x) => x.no).join('、') + '（可能来自不同批次）'
      : '';
    const unmatchedText = plan.unmatched.length
      ? '；未匹配题号：' + plan.unmatched.join('、')
      : '';
    toast('批量填答案：成功 ' + done + ' 道'
      + (failed.length ? '，失败 ' + failed.length + ' 道（可重试）' : '')
      + ambiguousText + unmatchedText, 7000);
    showBatchResult({
      host: el.querySelector('[data-batch-result]'),
      title: '批量填答案', ok: done, failed,
      onReload: load,
      retry: async (items) => {
        const still = [];
        for (const f of items) {
          try { await proof.update(f.id, { answer: answers.get(String(f.no)) }); }
          catch (e) { still.push({ ...f, reason: humanError(e) }); }
        }
        return still;
      },
    });
    load();
  });

  /* ================= 改法记忆：看规则、停用、从错例包重建 ================= */
  el.querySelector('[data-memory]')?.addEventListener('click', async () => {
    await openMemoryPanel((m) => { if (m) state.memory = m; load(); });
  });

  /* ================= 用切图逐题重认：文字层把公式拆坏时的兜底 ================= */
  // 切图是按题边界切的，每题一张、范围干净；整页文字层会把分式拆散、整页识别又会被
  // 长页分块切碎公式。这条路只替换这题的文字，切图不动，仍需人工确认入库。
  el.querySelector('[data-crop-ocr]')?.addEventListener('click', async () => {
    if (!aiReady()) { toast('还没配好云端识别：先去设置页配好 Key 或启动本地后端，再重认', 8000); return; }
    const pendingRows = await proof.list({ status: 'pending' });
    const pending = state.batchFilterId
      ? pendingRows.filter((d) => String(d.batchId || d.sourceDocId || '') === state.batchFilterId)
      : pendingRows;
    const targets = pending.filter((d) => d.sourceCrop);
    if (!targets.length) { toast('这批题还没有原卷切图，先等切图出来再重认'); return; }
    const ok = await confirmAction(
      `会把 ${targets.length} 张原卷切图逐题送去识别（按题计费），识别结果替换这 ${targets.length} 道题的文字；切图不动，入库仍要你逐题确认。继续？`,
      { title: '用切图重认', okText: '开始重认' },
    );
    if (!ok) return;
    const btn = el.querySelector('[data-crop-ocr]');
    const old = btn.textContent;
    btn.disabled = true;
    let done = 0;
    const failed = [];
    for (let i = 0; i < targets.length; i += 1) {
      const d = targets[i];
      btn.textContent = `重认中 ${i + 1}/${targets.length}`;
      try {
        const r = await recognizeCrop(d);
        if (!r.ok) { failed.push({ no: d.no, id: d.id, reason: r.error }); continue; }
        const f = r.fields;
        await proof.update(d.id, {
          stem: f.stem || d.stem || '',
          options: f.options.length ? f.options : (d.options ?? []),
          ...(f.answer ? { answer: f.answer } : {}),
          ...(f.solution ? { solution: f.solution } : {}),
        }, { source: 'crop-ocr' });
        done += 1;
      } catch (e) { failed.push({ no: d.no, id: d.id, reason: humanError(e) }); }
    }
    btn.disabled = false;
    btn.textContent = old;
    toast(`用切图重认：成功 ${done} 道${failed.length ? `，失败 ${failed.length} 道` : ''}`, 6000);
    if (failed.length) {
      showBatchResult({ host: el.querySelector('[data-batch-result]'), title: '用切图重认', ok: done, failed, onReload: load });
    }
    await load();
  });

  /* ===== 单张图片：点开看大图 / 删除 / 移到相邻题（PDF 挂错图时手动修） ===== */
  el.addEventListener('click', async (e) => {
    const zoom = e.target.closest?.('img[data-img-zoom]');
    if (zoom) {
      openImageZoom({ title: '题图', src: zoom.getAttribute('src') || '', width: '1100px' });
      return;
    }
    const del = e.target.closest('[data-img-del]');
    const move = e.target.closest('[data-img-move]');
    if (!del && !move) return;
    const d = state.list[state.idx];
    if (!d) return;
    const idx = Number((del ?? move).dataset.imgDel ?? (del ?? move).dataset.imgIdx);
    const src = (d.images ?? [])[idx];
    if (!src) return;
    if (del) {
      if (!(await confirmAction('删除这张题图？', { title: '删除题图', okText: '删除' }))) return;
      const images = (d.images ?? []).filter((_, i) => i !== idx);
      await proof.update(d.id, { images }).catch((err) => toastError(err, 5000));
      load();
      return;
    }
    const dir = Number(move.dataset.imgMove);
    const ti = state.idx + dir;
    const target = state.list[ti];
    if (!target) { toast(dir < 0 ? '已经是第一题' : '已经是最后一题'); return; }
    if (!(await confirmAction(`把这张图移到第 ${target.no ?? ti + 1} 题？`, { title: '移动题图', okText: '移动' }))) return;
    const images = (d.images ?? []).filter((_, i) => i !== idx);
    const targetImages = [...(target.images ?? []), src];
    try {
      await proof.update(d.id, { images });
      await proof.update(target.id, { images: targetImages });
      toast('已移动，记得核对两题');
      load();
    } catch (err) { toastError(err, 5000); }
  }, { signal: uiSignal });

  el.querySelector('[data-bulk]').addEventListener('click', () => {
    state.bulk = !state.bulk;
    el.querySelector('[data-bulk]').textContent = state.bulk ? '退出批量（逐条精修）' : '批量快速过';
    if (state.bulk) paint();
    else load();
  });
  el.querySelector('[data-wipe]').addEventListener('click', async () => {
    const pendingRows = await proof.list({ status: 'pending' });
    const targets = state.batchFilterId
      ? pendingRows.filter((d) => String(d.batchId || d.sourceDocId || '') === state.batchFilterId)
      : pendingRows;
    if (!targets.length) { toast('当前队列没有待校对的题'); return; }
    const scopeLabel = state.batchFilterId ? '当前导入批次' : '全部批次';
    if (!(await confirmAction(`把${scopeLabel}的 ${targets.length} 条待校对题全部扔掉？（扔掉的不会进题库）`, { title: '清空待校对', okText: '扔掉' }))) return;
    for (const d of targets) await proof.reject(d.id, '批量清空');
    await load();
    toast(`已清空${scopeLabel}待校对`);
  });
  el.querySelector('[data-export-feedback]')?.addEventListener('click', async () => {
    try {
      const all = await proof.list({ status: 'all' });
      const pack = buildFeedbackPack(all, { exportedAt: new Date().toISOString() });
      if (!pack.count) { toast('还没有人工修改过的草稿；改一道题再导出'); return; }
      const blob = new Blob([feedbackPackText(pack)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tiku-feedback-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(`已导出 ${pack.count} 条错例；只在本机下载，不会自动上传`);
    } catch (err) { toastError(err); }
  });

  el.querySelector('[data-clear]').addEventListener('click', async () => {
    const r = await proof.clearDone({ batchId: state.batchFilterId });
    toast(`清掉 ${r.cleared} 条已处理草稿`);
    await load();
  });
  // 同一份卷导两遍：队列里会残留更早那一批。只删更早的，本批和已入库的一条不碰。
  el.querySelector('[data-drop-old]')?.addEventListener('click', async () => {
    const ids = state.olderIds ?? [];
    if (!ids.length) { toast('没有更早批次的草稿'); return; }
    const ok = await confirmAction(
      `会删掉更早导入的 ${ids.length} 条待校对草稿（多半是同一份卷导了两遍）。\n\n`
      + '不影响：最近这次导入的题、已经入库的题。删掉不能恢复，要留就先入库。',
      { title: '清掉更早导入的', okText: `删掉 ${ids.length} 条` },
    );
    if (!ok) return;
    await proof.removeDrafts(ids);
    toast(`已清掉 ${ids.length} 条更早批次的草稿`, 5000);
    await load();
  });

  /* ================= 筛选（只按题型；队列恒按原卷题号，不因疑点打乱） ================= */

  function applyFilter({ reset = false } = {}) {
    const all = withRiskScores(state.all ?? [], riskScoreOf);
    state.scored = all;
    const filtered = filterDrafts(all, { type: state.typeFilter, risk: state.riskFilter });
    const prevId = reset ? null : state.list[state.idx]?.id;
    state.list = state.sortMode === 'risk' ? sortByRisk(filtered) : sortByPaperOrder(filtered);
    if (prevId) {
      const at = state.list.findIndex((d) => d.id === prevId);
      if (at >= 0) state.idx = at;
    }
    if (reset || state.idx >= state.list.length) state.idx = 0;
    paintRiskBar();
    paint();
    autoEnsureWordCrops();
  }

  function paintRiskBar() {
    el.querySelectorAll('[data-sort]').forEach((b) => {
      const on = b.dataset.sort === state.sortMode;
      b.classList.toggle('btn-primary', on);
    });
    el.querySelectorAll('[data-risk]').forEach((b) => {
      const on = b.dataset.risk === state.riskFilter;
      b.classList.toggle('btn-primary', on);
    });
    const issueCount = (state.list ?? []).filter((d) => (state.issues.get(d.id) ?? []).length).length;
    const nextIssue = el.querySelector('[data-next-issue]');
    if (nextIssue) {
      nextIssue.textContent = issueCount ? `下一处异常 ${issueCount}` : '下一处异常';
      nextIssue.disabled = !issueCount;
      nextIssue.title = issueCount ? `当前筛选有 ${issueCount} 道题待检查，点击跳到下一道` : '当前筛选没有自动检查异常';
    }
    const cnt = el.querySelector('[data-risk-count]');
    if (cnt) {
      const shown = state.list?.length ?? 0;
      const total = state.all?.length ?? 0;
      cnt.textContent = state.riskFilter === 'all'
        ? `${total} 题`
        : `筛出 ${shown} / ${total} 题`;
      cnt.className = 'badge' + (state.riskFilter !== 'all' ? ' warn' : '');
    }
  }

  el.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => {
    state.sortMode = b.dataset.sort;
    applyFilter();
  }));
  el.querySelectorAll('[data-risk]').forEach((b) => b.addEventListener('click', () => {
    state.riskFilter = b.dataset.risk;
    applyFilter({ reset: true });
  }));

  el.querySelector('[data-next-issue]')?.addEventListener('click', () => {
    const ordered = state.list;
    if (!ordered.length) { toast('当前筛选下没有题目'); return; }
    const start = ordered.findIndex((d) => d.id === ordered[state.idx]?.id);
    for (let step = 1; step <= ordered.length; step += 1) {
      const i = (Math.max(-1, start) + step) % ordered.length;
      if ((state.issues.get(ordered[i].id) ?? []).length) { state.idx = i; paint(); return; }
    }
    toast('当前队列没有自动检查异常；仍需逐题确认原卷');
  });

  // 「跨页合并」：导入时会自动合（证据充分的），这里给的是手动入口——
  // 自动判据刻意保守，漏掉的（判成 suggest 或根本没判出来）由老师一键合。
  // 合并本身带快照，合错了右上角「撤销合并」还原。
  el.querySelector('[data-view-toggle]')?.addEventListener('click', () => { state.viewMode = state.viewMode === 'original' ? 'text' : 'original'; paint(); });

  el.querySelector('[data-cross-page]')?.addEventListener('click', async () => {
    const btn = el.querySelector('[data-cross-page]');
    btn.disabled = true;
    try {
      const pairs = await proof.crossPageCandidates();
      if (!pairs.length) { toast('没找到跨页的题（要 PDF/有页码的卷子才判得出来）'); return; }
      const auto = pairs.filter((p) => p.verdict === 'merge');
      const suggest = pairs.filter((p) => p.verdict === 'suggest');
      const lines = [
        auto.length ? `可自动合并 ${auto.length} 处：${auto.slice(0, 5).map((p) => `${p.a.no || '无题号'}（第 ${p.a.page} 页）`).join('、')}` : '',
        suggest.length ? `疑似 ${suggest.length} 处（证据不够硬，会一起合）：${suggest.slice(0, 5).map((p) => `${p.a.no || '无题号'}（第 ${p.a.page} 页）`).join('、')}` : '',
        '',
        '合并后可在题目右上角点「撤销合并」还原。继续？',
      ].filter(Boolean).join('\n');
      const ok = await confirmAction(lines, { title: '跨页合并', okText: '合并' });
      if (!ok) return;
      const r = await proof.autoMergeCrossPage({ only: 'all', batchId: state.batchFilterId });
      toast(`已合并 ${r.merged.length} 处${r.skipped ? `，跳过 ${r.skipped} 处` : ''}`, 5000);
      await load();
    } catch (e) {
      toastError(e);
    } finally {
      btn.disabled = false;
    }
  });


  async function load() {
    // 改法记忆：进入校对页时扫一次草稿攒规则；后面入库后增量重建。
    // 失败静默降级：记忆是辅助，绝不能挡住校对。
    if (state.memory === null) state.memory = await rebuildMemory().catch(() => null);
    // 旧导入可能把同一道题重复塞进队列；先静默合并，避免导航里 5、5、5
    const dd = state.batchFilterId
      ? { removed: 0 }
      : await proof.dedupePending().catch(() => ({ removed: 0 }));
    if (dd.removed) toast(`已自动合并 ${dd.removed} 条重复草稿`, 4000);
    state.allRows = await proof.list({ status: 'all', limit: 50000 });
    const visibleRows = state.batchFilterId
      ? state.allRows.filter((d) => String(d.batchId || d.sourceDocId || '') === state.batchFilterId)
      : state.allRows;
    state.all = visibleRows.filter((d) => d.status === 'pending');
    // 导入时可能没带元数据；校对页先按题干里的明确信息自动补
    for (const d of state.all) {
      const m = inferAll(`${d.stem ?? ''} ${d.group ?? ''} ${d.source ?? ''}`, state.chapters ?? []);
      if (!d.grade && m.grade) d.grade = m.grade;
      if ((!d.source || /导入|图片|粘贴|Word|PDF/.test(d.source)) && m.source) d.source = m.source;
      if (!d.chapterPath && m.chapterPath) {
        d.chapterId = m.chapterId;
        d.chapterPath = m.chapterPath;
      }
    }
    const st = await proof.stats({ batchId: state.batchFilterId });
    // 「30 道题怎么显示 55」的答案：队列会跨批次累积，界面必须自己说清哪个是新的一批。
    // 以最新一条草稿的 batchId 当"本批"，其余算更早导入的旧草稿（不隐去、不自动删）。
    let newestBatch = state.batchFilterId;
    let newestAt = -1;
    for (const d of (state.batchFilterId ? visibleRows : state.allRows)) {
      const key = String(d.batchId || d.sourceDocId || '');
      const at = Number(d.createdAt) || Date.parse(d.createdAt) || 0;
      if (key && at > newestAt) { newestAt = at; newestBatch = key; }
    }
    const batchRows = newestBatch
      ? state.allRows.filter((d) => String(d.batchId || d.sourceDocId || '') === newestBatch)
      : [];
    state.batchStats = batchRows.length ? {
      key: newestBatch,
      label: batchRows.find((d) => d.sourceFileName)?.sourceFileName || batchRows.find((d) => d.paper?.title)?.paper.title || '最近导入批次',
      total: batchRows.length,
      pending: batchRows.filter((d) => d.status === 'pending').length,
      approved: batchRows.filter((d) => d.status === 'approved').length,
      rejected: batchRows.filter((d) => d.status === 'rejected').length,
    } : null;
    const olderDrafts = state.batchFilterId ? [] : (newestBatch
      ? state.all.filter((d) => String(d.batchId || d.sourceDocId || '') && String(d.batchId || d.sourceDocId || '') !== newestBatch)
      : []);
    const olderCount = olderDrafts.length;
    // 只放"有批次号且不是本批"的，手工粘贴/贴图题（没有批次号）一律不动，免得误删
    state.olderIds = olderDrafts.map((d) => d.id);
    const dropEl = el.querySelector('[data-drop-old]');
    if (dropEl) {
      dropEl.hidden = !olderCount;
      const oc = dropEl.querySelector('[data-old-count]');
      if (oc) oc.textContent = olderCount ? String(olderCount) : '';
    }
    // 低置信度条数只做统计展示，不排序、不额外定位；队列恒按原卷题号。
    const rq = reviewQueue(state.all);
    el.querySelector('[data-stat]').textContent =
      `待校对 ${st.pending} · 已入库 ${st.approved} · 已跳过 ${st.rejected}`
      + (olderCount ? ` · 其中 ${olderCount} 条来自更早的导入` : '')
      + (rq.lowCount ? ` · 低置信度 ${rq.lowCount} 条` : '')
      + ` · ${firstPassLine(st.firstPass)}`;

    // 自动检查只做提示：当前题上给告警框；是否入库一律老师逐条确认，
    // 不提供"没问题的自动过"，也不为疑点打乱队列顺序。
    const sum = auditSummary(state.all);
    state.issues = sum.byId;
    for (const d of state.all ?? []) {
      const extra = integrityIssues(d).map((x) => ({ code: x.code, msg: x.msg }));
      if (extra.length) state.issues.set(d.id, [...(state.issues.get(d.id) ?? []), ...extra]);
    }
    // P1-3 卷级完整性：漏题/重号/断图/跨页碎片/覆盖率，逐条标到具体题上（标黄）。
    const paper = paperIntegrity(state.all ?? []);
    state.paperIntegrity = paper;
    for (const [id, list] of paper.byId) {
      state.issues.set(id, [
        ...(state.issues.get(id) ?? []),
        ...list.map((x) => ({ code: x.code, msg: x.msg })),
      ]);
    }
    const batchEl = el.querySelector('[data-batch-progress]');
    if (batchEl) {
      const b = state.batchStats;
      const batchPendingIssues = b ? state.all.filter((d) => String(d.batchId || d.sourceDocId || '') === b.key && (state.issues.get(d.id) ?? []).length).length : 0;
      batchEl.textContent = b
        ? `本批：${b.approved + b.rejected}/${b.total} 已处理 · 入库 ${b.approved} · 跳过 ${b.rejected} · 待校对 ${b.pending} · 异常 ${batchPendingIssues}`
        : '暂无带批次来源的草稿';
      batchEl.className = 'badge' + (batchPendingIssues ? ' warn' : '');
      batchEl.title = b ? `${b.label}；已入库 ${b.approved}，已跳过 ${b.rejected}，待校对 ${b.pending}。这里按导入批次内已有草稿统计，不代替原卷题数覆盖检查。` : '';
    }

    const auditEl = el.querySelector('[data-audit]');
    if (auditEl) {
      const flagged = [...state.issues.values()].filter((x) => x.length).length;
      auditEl.textContent = sum.total
        ? (flagged ? `自动检查：${flagged} 条有疑点${paper.coverage != null ? ` · 覆盖率 ${paper.coverage}%` : ''}` : '自动检查：未发现明显疑点')
        : '';
      auditEl.className = 'badge' + (flagged ? ' warn' : ' ok');
      auditEl.title = paper.summary;
    }

  // 跨页合并入口：有事才出现，并直接显示有几处
  {
    const crossEl = el.querySelector('[data-cross-page]');
    if (crossEl) {
      const pairs = await proof.crossPageCandidates().catch(() => []);
      crossEl.hidden = !pairs.length;
      const n = crossEl.querySelector('[data-cross-count]');
      if (n) n.textContent = pairs.length ? String(pairs.length) : '';
      crossEl.title = pairs.length
        ? `${pairs.length} 处：上一页末尾没写完、下一页接着写`
        : '';
    }
  }

    renderTypeStats({
      host: el.querySelector('[data-type-stats]'),
      all: state.all,
      typeFilter: state.typeFilter,
      onPick: (type) => {
        state.typeFilter = type && state.typeFilter !== type ? type : '';
        applyFilter({ reset: true });
      },
    });
    applyFilter();
  }

  /* ---------- 渲染一块题（带编辑能力） ---------- */
  // draft 字段：stem / optionsText / answer / solution / type / difficulty / score
  const fields = ['stem', 'optionsText', 'answer', 'solution'];

  /**
   * 双通道互校入口：B（未切题原文 sourceText）对 A（切题结果），只查漏和切分。
   * Word 也能用——不依赖页面图；查对错请另存 PDF 走看原页。
   * 一致时按钮也在，但弹窗只给「确认通过」，不打扰、也不自动入库（逐题确认铁律）。
   */
  async function mountCrossTools(root, d) {
    const slot = root.querySelector('[data-cross-slot]');
    if (!slot || !d) return;
    if (!d.sourceText || !String(d.sourceText).trim()) { slot.remove(); return; }
    const judge = judgeCrossCheck(d);
    const btn = document.createElement('button');
    btn.className = 'btn btn-xs';
    btn.dataset.crossCheck = '1';
    btn.textContent = judge.verdict === 'split' || judge.verdict === 'bothMissing' ? '双通道互校 ⚠' : '双通道互校';
    btn.title = '把未切题原文和切题结果并排看：只查内容丢没丢、切分错没错；采用才写草稿，不自动覆盖';
    btn.addEventListener('click', () => {
      openCrossCheck({
        d,
        judge,
        source: d.page ? 'pdf' : 'word',
        onPass: () => { /* 只跳过仲裁卡，题目仍需在主界面点确认才入库 */ },
        onFlag: async (reasonCode) => {
          try { await proof.setFlag(d.id, { on: true, reason: reasonCode, note: '双通道互校发现的疑点' }); toast('已标记疑点'); }
          catch (e) { toast('标记失败：' + humanError(e)); }
        },
        onAdopt: async (which) => {
          const pick = adoptionPatch(d, judge, which);
          if (!pick) { toast('B 这边没有可用正文，不能覆盖'); return; }
          if (!Object.keys(pick.patch).length) {
            // 采用 A：维持切题结果，只把可能存在的旧疑点清掉
            if (d.flagged) { try { await proof.setFlag(d.id, { on: false }); } catch { /* 清标失败不影响 */ } }
            toast('维持切题结果');
            return;
          }
          try {
            await proof.update(d.id, pick.patch);
            if (d.flagged) await proof.setFlag(d.id, { on: false }).catch(() => {});
            toast(`已采用${which === 'b' ? '原文题干' : '切题结果'}写入草稿，仍要确认才入库`);
            paint(); // 重绘题卡，让改动立刻可见
          } catch (e) { toast('采用失败：' + humanError(e)); }
        },
      });
    });
    slot.replaceWith(btn);
  }

  /**
   * 题目卡片右上角的原页工具：「看原页」+「AI 认公式」。
   * 两个都要求真的有原文凭证（PDF / 图片）且这道题带页码；
   * Word 导入没有页面图 → 一个都不显示，不造假（原文对照已经在本页上方）。
   */
  async function mountPageTools(root, d) {
    const slot = root.querySelector('[data-page-slot]');
    if (!slot || !d) return;
    const info = await canShowSourcePage(d);
    if (!info.ok || !slot.isConnected) { slot.remove(); return; }
    const { from, to } = pageSpanOf(d);
    const label = to > from ? `第 ${from}–${to} 页` : `第 ${from} 页`;
    const wrap = document.createElement('span');
    wrap.className = 'row';
    wrap.style.gap = '6px';

    const btn = document.createElement('button');
    btn.className = 'btn btn-xs';
    btn.dataset.sourcePage = '1';
    btn.textContent = `看原页（${label}）`;
    btn.title = to > from
      ? `这道题跨了两页，会一次打开「${info.name || '原文'}」${label}，拼成一张看全`
      : `打开「${info.name || '原文'}」${label}，和原卷当面对一遍`;
    btn.addEventListener('click', () => { openSourcePage(d); });
    wrap.append(btn);

    // 切图对照：只在这里（有页面图）出现；现场按题号切出这一题，跟文字并排核。
    // 绝不自动用图覆盖文字，看完自己回去点字段改。
    const cmp = document.createElement('button');
    cmp.className = 'btn btn-xs';
    cmp.dataset.cropCompare = '1';
    cmp.textContent = '切图对照';
    cmp.title = '把这一题从原页切出来，跟文字草稿并排看；不自动覆盖文字，看出差异自己改';
    cmp.addEventListener('click', async () => {
      cmp.disabled = true;
      cmp.textContent = '切图中…';
      const images = await cropQuestionImages(d);
      cmp.disabled = false;
      cmp.textContent = '切图对照';
      if (!images.length) {
        toast('这一题没自动切到图（可能没有文字层或题号对不上），请用「看原页」自己定位');
        return;
      }
      openCropCompare({
        title: `切图对照 · 第 ${d.no ?? '?'} 题`,
        images,
        stem: blocks().stem ?? d.stem ?? '',
        no: String(d.no ?? ''),
        onEdit: () => {
          const node = document.querySelector('[data-slot="stem"]');
          if (node) { node.scrollIntoView({ block: 'center' }); node.click(); }
        },
      });
    });
    wrap.append(cmp);

    // AI 认公式：只在配了模型时出现。照原页重写 题干/答案/解析 里的公式段，
    // 中文一个字都不碰；每个字段数量对不上直接拒绝——按顺序硬套会从中间开始全错。
    if (aiReady()) {
      const ai = document.createElement('button');
      ai.className = 'btn btn-xs';
      ai.dataset.formulaAi = '1';
      ai.textContent = 'AI 认公式';
      ai.title = '把这一页发给视觉模型，照着原页把题干/答案/解析里的公式重写一遍（只换公式、不动中文，采用前给你看对照）';
      ai.addEventListener('click', () => { runFormulaAi(d, ai); });
      wrap.append(ai);
    }
    slot.replaceWith(wrap);
  }

  /** 左侧始终先展示导入的原始文件页面；不以切题结果代替原件。 */
  async function mountOriginalSourcePanel(root, d, { openDetails = false, summary = '原始文件 · 只读（整页原件）', hint = '点开看整页、切换页码或标记本题所在页' } = {}) {
    const slot = root.querySelector('[data-source-crop-slot]');
    if (!slot) return;
    const stamp = String(d?.id ?? '') + '|' + String(d?.sourceDocId || d?.source_file || '');
    if (slot.dataset.originalFor === stamp && slot.querySelector('[data-original-source-panel]')) return;
    slot.dataset.originalFor = stamp;
    const old = slot.querySelector('[data-original-source-panel]');
    old?.remove();
    const panel = document.createElement('section');
    panel.className = 'pu-original';
    panel.dataset.originalSourcePanel = '1';
    panel.innerHTML = `<details class="pu-orig-details"${openDetails ? ' open' : ''}><summary class="pu-head"><b>${esc(summary)}</b><span class="hint">${esc(hint)}</span></summary><div class="pu-original-body"><span class="hint">正在读取原始文件…</span></div></details>`;
    slot.append(panel);
    const body = panel.querySelector('.pu-original-body');
    try {
      const result = await originalPagesOf(d, {
        onProgress: (message) => { if (body.isConnected) body.textContent = message; },
      });
      if (!body.isConnected || slot.dataset.originalFor !== stamp) return;
      const fileLink = result.originalDataUrl
        ? `<a class="btn btn-xs" href="${esc(result.originalDataUrl)}" download="${esc(result.name || '原始文件')}">下载原始文件</a>`
        : '';
      if (!result.ok) {
        body.innerHTML = `<div class="pu-original-note warn">${esc(result.reason || '原始文件暂不可查看')}</div>`;
        return;
      }
      if (result.kind === 'docx') {
        body.innerHTML = `
          <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
            <span class="badge">Word原件排版预览</span>
            <span class="badge warn" data-source-mapping-badge>${sourceMappingOf(d).label}</span>
            <span class="hint">${esc(result.name || '原始 DOCX')}</span>
            <span class="spacer"></span>${fileLink}
          </div>
          <div class="pu-original-note">下面的页面由本机浏览器根据原始 DOCX 的排版信息呈现，原始文件不会被修改，也不会上传到第三方。不同电脑的字体和 Word 版本可能造成细微差异。</div>
          <div class="pu-docx-preview" data-docx-original-preview><span class="hint">正在呈现 Word 原件页面…</span></div>`;
        const preview = body.querySelector('[data-docx-original-preview]');
        try {
          const rendered = await renderDocxOriginal(d, preview, {
            onPageSelect: async (page, nextPages) => {
              try {
                const next = Array.isArray(nextPages) ? nextPages : [page];
                await proof.update(d.id, {
                  sourcePages: next,
                  sourcePage: next[0] ?? null,
                  sourceMappingStatus: next.length ? 'teacher-confirmed' : 'pending',
                });
                const fresh = await proof.get(d.id);
                const index = state.list.findIndex((item) => item.id === d.id);
                if (index >= 0) state.list[index] = fresh;
                root.querySelectorAll('[data-source-mapping-badge]').forEach((badge) => {
                  const mapping = sourceMappingOf(fresh);
                  badge.textContent = mapping.label;
                  badge.classList.toggle('ok', mapping.state === 'confirmed');
                  badge.classList.toggle('bad', mapping.state === 'missing');
                  badge.classList.toggle('warn', mapping.state !== 'confirmed' && mapping.state !== 'missing');
                });
                toast(next.length
                  ? `已确认 Word 第 ${next.join('、')} 页与这道题对应；原文件没有被修改`
                  : '已取消这道题的 Word 原页定位；原文件没有被修改');
                return true;
              } catch (error) { toastError(error); return false; }
            },
          });
          const note = body.querySelector('.pu-original-note');
          if (note) note.textContent = `共呈现 ${rendered.pageCount} 页。点任一页右上角“标记为本题原页”，即可建立人工确认的题目—原件页对应关系。此预览依据原文件排版信息生成，不是 Word 软件截图。Word 切图取自这份排版预览（不是扫描原卷）；预览里显示不出来的图片或公式，切图里也不会有，需要原卷保真请把 Word 另存为 PDF 后重新导入。`;
        } catch (error) {
          preview.innerHTML = `<div class="pu-original-note warn">${esc(humanError(error, 'Word 页面呈现失败'))}。仍可下载原始 DOCX，在 Word 中查看。</div>`;
        }
        return;
      }
      let selectedPages = new Set(
        d.sourceMappingStatus === 'teacher-confirmed'
          ? (Array.isArray(d.sourcePages) && d.sourcePages.length ? d.sourcePages.map(Number)
            : Number(d.sourcePage) > 0 ? [Number(d.sourcePage)] : [])
          : [],
      );
      let currentPage = Number(result.pages[0]?.page) || Number(d.sourcePage || d.page) || 1;
      body.innerHTML = `
        <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
          <span class="badge ok">${result.kind === 'pdf' ? 'PDF原页呈现' : '原始图片'}</span>
          <span class="badge ${sourceMappingOf(d).state === 'confirmed' ? 'ok' : 'warn'}" data-source-mapping-badge>${sourceMappingOf(d).label}</span>
          <span class="hint">${esc(result.name || '原始文件')}</span>
          ${result.kind === 'pdf' ? `<label class="hint">查看原件第 <select data-original-page-picker>${Array.from({ length: result.pageCount }, (_, i) => `<option value="${i + 1}" ${i + 1 === currentPage ? 'selected' : ''}>${i + 1}</option>`).join('')}</select> 页（可切换整份 PDF）</label>` : ''}
          <span class="spacer"></span>
          ${fileLink}
        </div>
        <div class="pu-original-note">${result.kind === 'pdf' ? '页码识别结果只作参考。可切换任意原件页，逐页标记本题所在页；跨页题可标记多个页面。' : '这是导入的原始图片；可确认本题对应这张原图。'}</div>
        <div class="pu-original-pages" data-original-page-host></div>`;
      const pageHost = body.querySelector('[data-original-page-host]');
      const paintPages = (pages) => {
        pageHost.innerHTML = pages.map((page) => `
          <figure class="pu-original-page">
            <figcaption>原件第 ${page.page} 页</figcaption>
            <img src="${esc(page.image)}" alt="原件第 ${page.page} 页" loading="lazy" data-original-zoom="${page.page}">
            <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px">
              <button class="btn btn-xs" data-original-page-mark="${page.page}">${selectedPages.has(page.page) ? '取消本题原页标记' : '标记为本题原页'}</button>
              <button class="btn btn-xs" data-source-manual-map="${page.page}">框选本页题目位置</button>
            </div>
          </figure>`).join('');
        pageHost.querySelectorAll('[data-original-zoom]').forEach((img) => {
          img.addEventListener('click', () => openImageZoom({
            title: `${result.name || '原始文件'} · 第 ${img.dataset.originalZoom} 页`,
            src: img.src, width: '1200px', zoomable: true,
          }));
        });
        pageHost.querySelectorAll('[data-original-page-mark]').forEach((button) => {
          button.addEventListener('click', async () => {
            const page = Number(button.dataset.originalPageMark);
            const next = new Set(selectedPages);
            if (next.has(page)) next.delete(page); else next.add(page);
            const ordered = [...next].sort((a, b) => a - b);
            button.disabled = true;
            try {
              const cropPage = Number(d.sourceCropPage ?? d.page);
              const keepCrop = Boolean(d.sourceCrop) && ordered.includes(cropPage);
              await proof.update(d.id, {
                sourcePages: ordered,
                sourcePage: ordered[0] ?? null,
                sourceMappingStatus: ordered.length ? 'teacher-confirmed' : 'pending',
                ...(!keepCrop ? { sourceCrop: '', sourceCropPage: null, sourceCropVersion: null, bbox: null } : {}),
              });
              selectedPages = next;
              const fresh = await proof.get(d.id);
              const index = state.list.findIndex((item) => item.id === d.id);
              if (index >= 0) state.list[index] = fresh;
              if (!keepCrop) {
                slot.dataset.cropFor = '';
                mountSourceCropCard(root, fresh);   // 清掉切图后左栏回到「框选本题位置」入口，不再被整页占满
              }
              root.querySelectorAll('[data-source-mapping-badge]').forEach((badge) => {
                const mapping = sourceMappingOf(fresh);
                badge.textContent = mapping.label;
                badge.classList.toggle('ok', mapping.state === 'confirmed');
                badge.classList.toggle('bad', mapping.state === 'missing');
                badge.classList.toggle('warn', mapping.state !== 'confirmed' && mapping.state !== 'missing');
              });
              pageHost.querySelectorAll('[data-original-page-mark]').forEach((item) => {
                const selected = selectedPages.has(Number(item.dataset.originalPageMark));
                item.textContent = selected ? '取消本题原页标记' : '标记为本题原页';
                item.classList.toggle('btn-primary', selected);
              });
              toast(ordered.length
                ? `已确认原件第 ${ordered.join('、')} 页与这道题对应`
                : '已取消原件页定位；原件仍完整保留');
            } catch (error) {
              toastError(error);
            } finally {
              if (button.isConnected) button.disabled = false;
            }
          });
        });
        pageHost.querySelectorAll('[data-source-manual-map]').forEach((button) => {
          button.addEventListener('click', async () => {
            const page = Number(button.dataset.sourceManualMap);
            button.disabled = true;
            const oldText = button.textContent;
            button.textContent = '正在打开框选…';
            try {
              const shot = await recropSourceForDraft(d, { page });
              if (!shot) return;
              const ordered = [...new Set([...selectedPages, page])].sort((a, b) => a - b);
              await proof.update(d.id, {
                sourceCrop: shot.image,
                sourceCropPage: shot.page ?? page,
                sourceFileName: shot.sourceName || d.sourceFileName || result.name || '',
                sourceCropVersion: SOURCE_CROP_VERSION,
                sourcePage: ordered[0],
                sourcePages: ordered,
                sourceMappingStatus: 'teacher-confirmed',
                bbox: shot.box ?? null,
              });
              const fresh = await proof.get(d.id);
              const index = state.list.findIndex((item) => item.id === d.id);
              if (index >= 0) state.list[index] = fresh;
              slot.dataset.cropFor = '';
              mountSourceCropCard(root, fresh);
              root.querySelectorAll('[data-source-mapping-badge]').forEach((badge) => {
                const mapping = sourceMappingOf(fresh);
                badge.textContent = mapping.label;
                badge.classList.toggle('ok', mapping.state === 'confirmed');
                badge.classList.toggle('bad', mapping.state === 'missing');
                badge.classList.toggle('warn', mapping.state !== 'confirmed' && mapping.state !== 'missing');
              });
              toast(`已保存老师确认的原件第 ${page} 页位置；原始文件没有被修改`);
            } catch (error) {
              toastError(error);
            } finally {
              if (button.isConnected) { button.disabled = false; button.textContent = oldText; }
            }
          });
        });
      };
      paintPages(result.pages);
      body.querySelector('[data-original-page-picker]')?.addEventListener('change', async (event) => {
        const page = Number(event.currentTarget.value);
        currentPage = page;
        const picker = event.currentTarget;
        picker.disabled = true;
        try {
          const next = await originalPagesOf(d, { pageOverride: page });
          if (!next.ok) throw new Error(next.reason || '原件页面呈现失败');
          paintPages(next.pages);
        } catch (error) {
          toastError(error);
        } finally {
          if (picker.isConnected) picker.disabled = false;
        }
      });
    } catch (error) {
      if (body.isConnected) body.innerHTML = `<div class="pu-original-note warn">原始文件读取失败：${esc(humanError(error, '未知原因'))}</div>`;
    }
  }

  /**
   * 双轨呈现：原页切图 + 来源锚点。
   * 只把原卷那道题物理切下来摆在这里；绝不拿图覆盖文字，左边照旧点字就改。
   * 没有原文凭证（Word 导入）就完全没有这一块，不造假图。
   */
  async function mountSourceCropCard(root, d) {
    const slot = root.querySelector('[data-source-crop-slot]');
    if (!slot) return;
    const unified = root.querySelector('.proof-unified');
    unified?.classList.toggle('orig-first', state.viewMode === 'original');
    // Word 没有固定页面图，不能像 PDF/图片那样按题切「原卷切图」；
    // 左栏直接展开 Word 原件的本机排版预览，不给无效的「框选本题位置」入口。
    const srcDoc = await loadSourceDoc(d?.sourceDocId || d?.source_file).catch(() => null);
    const wordSource = Boolean(srcDoc?.kind) && !['pdf', 'image'].includes(srcDoc.kind);
    if (!d?.sourceCrop && wordSource) {
      slot.dataset.cropFor = '';
      slot.hidden = false;
      unified?.classList.add('no-crop');
      slot.querySelectorAll('.pu-crop').forEach((n) => n.remove());
      slot.dataset.originalFor = '';
      slot.insertAdjacentHTML('afterbegin', `
        <div class="pu-crop pu-crop-empty">
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <b style="font-size:var(--f-sm)">Word 排版预览切图 · 第 ${esc(String(d?.no ?? '').trim() || '?')} 题</b>
            <span class="badge warn">待定位</span>
            <span class="badge" title="切图来自本机 Word 排版预览，不是 Microsoft Word 原生输出，也不是扫描原卷">源自排版预览</span>
          </div>
          <div class="hint">Word 原文件没有固定页面图，这里切的是下方 Word 排版预览（不是扫描原卷）。先选本题所在预览页，再点「框选本题位置」框一次，左边就会换成这道题自己的图。</div>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            <label class="hint" data-word-page-wrap hidden>预览第 <select data-word-locate-page></select> 页</label>
            <button class="btn btn-primary" data-crop-locate>框选本题位置</button>
            <button class="btn" data-crop-view-original>看整页原件</button>
          </div>
          <div class="hint">若题跨多页：先在下方预览里用「标记为本题原页」标出所有页，再点框选，会逐页框、拼成一张。</div>
        </div>`);
      await mountOriginalSourcePanel(root, d, {
        openDetails: true,
        summary: '原始文件 · 只读（Word 排版预览）',
        hint: '按原始 DOCX 排版信息在本机呈现，不是 Word 截图，也不是原卷页面图',
      });
      const sel = slot.querySelector('[data-word-locate-page]');
      const pageCount = [...slot.querySelectorAll('[data-docx-original-preview] .docx')].length;
      if (sel && pageCount > 1) {
        sel.innerHTML = Array.from({ length: pageCount }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
        const marked = d.sourceMappingStatus === 'teacher-confirmed' && Array.isArray(d.sourcePages) && d.sourcePages.length
          ? Number(d.sourcePages[0]) : 0;
        const initial = marked || Number(d.sourcePage ?? d.sourceCropPage ?? d.page) || 1;
        sel.value = String(Math.min(pageCount, Math.max(1, initial)));
        const wrap = slot.querySelector('[data-word-page-wrap]'); if (wrap) wrap.hidden = false;
      }
      const locate = slot.querySelector('[data-crop-locate]');
      locate?.addEventListener('click', async () => {
        const old = locate.textContent;
        locate.disabled = true; locate.textContent = '正在打开框选…';
        try {
          const selEl = slot.querySelector('[data-word-locate-page]');
          const marked = d.sourceMappingStatus === 'teacher-confirmed' && Array.isArray(d.sourcePages) && d.sourcePages.length
            ? d.sourcePages.map(Number).filter((n) => n > 0) : [];
          const chosen = selEl && selEl.value ? Number(selEl.value) || 1 : (Number(d.sourcePage ?? d.sourceCropPage ?? d.page) || 1);
          const pages = marked.length > 1 ? [...new Set(marked)].sort((a, b) => a - b).slice(0, 3) : [chosen];
          const shots = [];
          for (let i = 0; i < pages.length; i += 1) {
            locate.textContent = pages.length > 1 ? `框选第 ${i + 1}/${pages.length} 页（预览第 ${pages[i]} 页）…` : `正在打开预览第 ${pages[i]} 页…`;
            const shot = await recropSourceForDraft(d, { page: pages[i] });
            if (!shot) return;                       // 取消：整体不保存
            shots.push(shot);
          }
          const image = shots.length > 1 ? await stitchImages(shots.map((s) => s.image)) : shots[0].image;
          const ordered = [...new Set(shots.map((s) => Number(s.page) || pages[0]).filter((n) => n > 0))].sort((a, b) => a - b);
          await proof.update(d.id, {
            sourceCrop: image,
            sourceCropPage: ordered[0] ?? pages[0],
            sourceFileName: shots[0].sourceName || d.sourceFileName || '',
            sourceCropVersion: SOURCE_CROP_VERSION,
            sourcePage: ordered[0] ?? pages[0],
            sourcePages: ordered,
            sourceMappingStatus: 'teacher-confirmed',
            bbox: shots[0].box ?? d.bbox ?? null,
            sourceCropOrigin: 'word-layout-preview',
          });
          const fresh = await proof.get(d.id);
          const i = state.list.findIndex((item) => item.id === d.id);
          if (i >= 0) state.list[i] = fresh;
          slot.dataset.cropFor = '';
          mountSourceCropCard(el.querySelector('[data-main]'), fresh);
          slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
          toast(`已保存第 ${String(fresh.no ?? '').trim() || '?'} 题的 Word 排版预览切图${ordered.length > 1 ? `（跨 ${ordered.length} 页拼成一张）` : ''}；源自本机排版预览，不是扫描原卷`);
        } catch (error) { toastError(error); }
        finally { if (locate.isConnected) { locate.disabled = false; locate.textContent = old; } }
      });
      slot.querySelector('[data-crop-view-original]')?.addEventListener('click', () => {
        const details = slot.querySelector('.pu-orig-details');
        if (details) { details.open = true; details.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
      });
      return;
    }
    if (!d?.sourceCrop) {
      slot.dataset.cropFor = '';
      slot.hidden = false;
      unified?.classList.add('no-crop');
      // 左栏主位留给"本题原卷切图"（一题一图）。自动定位没成功时也不退回整页占满左栏，
      // 而是给一个明确的框选入口；整页原件折叠在下面，需要时展开。
      slot.querySelectorAll('.pu-crop').forEach((n) => n.remove());
      slot.insertAdjacentHTML('afterbegin', `
        <div class="pu-crop pu-crop-empty">
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <b style="font-size:var(--f-sm)">原卷切图 · 第 ${esc(String(d?.no ?? '').trim() || '?')} 题</b>
            <span class="badge warn">待定位</span>
          </div>
          <div class="hint">左边默认应显示这道题在原卷里的切图（一题一图）。自动定位没成功时，点下面按钮在整页原件上把这道题框出来，存一次以后左边就是这道题自己的图。</div>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            <button class="btn btn-primary" data-crop-locate>框选本题位置</button>
            <button class="btn" data-crop-auto-retry title="再按文字层题号自动定位一次（扫描卷可能认不出题号）">再自动识别一次</button>
            <button class="btn" data-crop-view-original>看整页原件</button>
          </div>
        </div>`);
      mountOriginalSourcePanel(root, d);
      const locate = slot.querySelector('[data-crop-locate]');
      locate?.addEventListener('click', async () => {
        const old = locate.textContent;
        locate.disabled = true;
        try {
          // 跨页题逐页框选（最多 3 页），每页框一次，最后上下拼成一张图；任意一页取消就整体不保存
          const span = pageSpanOf(d);
          const mapped = d.sourceMappingStatus === 'teacher-confirmed' && Array.isArray(d.sourcePages) && d.sourcePages.length
            ? d.sourcePages.map(Number).filter((n) => n > 0) : null;
          const pages = [...new Set((mapped && mapped.length ? mapped : span.pages).filter((n) => n > 0))].sort((a, b) => a - b).slice(0, 3);
          if (!pages.length) pages.push(Number(d.sourcePage ?? d.sourceCropPage ?? d.page) || 1);
          const shots = [];
          for (let i = 0; i < pages.length; i += 1) {
            const page = pages[i];
            locate.textContent = pages.length > 1 ? `框选第 ${i + 1}/${pages.length} 页（原件第 ${page} 页）…` : '正在打开框选…';
            const shot = await recropSourceForDraft(d, { page });
            if (!shot) return;                       // 老师取消：前面框的也不保存，保持原样
            shots.push(shot);
          }
          const image = shots.length > 1 ? await stitchImages(shots.map((s) => s.image)) : shots[0].image;
          const ordered = [...new Set(shots.map((s) => Number(s.page) || pages[0]).filter((n) => n > 0))].sort((a, b) => a - b);
          await proof.update(d.id, {
            sourceCrop: image,
            sourceCropPage: ordered[0] ?? pages[0],
            sourceFileName: shots[0].sourceName || d.sourceFileName || '',
            sourceCropVersion: SOURCE_CROP_VERSION,
            sourcePage: ordered[0] ?? pages[0],
            sourcePages: ordered,
            sourceMappingStatus: 'teacher-confirmed',
            bbox: shots[0].box ?? d.bbox ?? null,
          });
          const fresh = await proof.get(d.id);
          const i = state.list.findIndex((item) => item.id === d.id);
          if (i >= 0) state.list[i] = fresh;
          slot.dataset.cropFor = '';
          mountSourceCropCard(el.querySelector('[data-main]'), fresh);
          slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
          toast(`已保存第 ${String(fresh.no ?? '').trim() || '?'} 题的原卷切图${ordered.length > 1 ? `（跨 ${ordered.length} 页拼成一张）` : ''}；左边现在就是这道题自己的图，题干文字没有改动`);
        } catch (error) { toastError(error); }
        finally { if (locate.isConnected) { locate.disabled = false; locate.textContent = old; } }
      });
      const retryAuto = slot.querySelector('[data-crop-auto-retry]');
      retryAuto?.addEventListener('click', async () => {
        const old = retryAuto.textContent;
        retryAuto.disabled = true; retryAuto.textContent = '正在自动识别…';
        try {
          const shot = await cropSourceForDraft(d);
          if (!shot) { toast('还是没自动定位到这道题（扫描卷没有文字层，认不出题号），请用「框选本题位置」'); return; }
          await proof.update(d.id, {
            sourceCrop: shot.image,
            sourceCropPage: shot.page,
            sourceFileName: shot.sourceName || d.sourceFileName || '',
            sourceCropVersion: SOURCE_CROP_VERSION,
          });
          const fresh = await proof.get(d.id);
          const i = state.list.findIndex((item) => item.id === d.id);
          if (i >= 0) state.list[i] = fresh;
          slot.dataset.cropFor = '';
          mountSourceCropCard(el.querySelector('[data-main]'), fresh);
          slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
          toast('已自动切出这道题的原卷图');
        } catch (error) { toastError(error); }
        finally { if (retryAuto.isConnected) { retryAuto.disabled = false; retryAuto.textContent = old; } }
      });
      slot.querySelector('[data-crop-view-original]')?.addEventListener('click', () => {
        const details = slot.querySelector('.pu-orig-details');
        if (details) { details.open = true; details.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
      });
      return;
    }
    slot.hidden = false;
    unified?.classList.remove('no-crop');
    const stamp = String(d.id ?? '') + '|' + String(d.sourceCrop).length + '|' + String(d.sourceCropVersion ?? 0);
    if (slot.dataset.cropFor === stamp) return;
    slot.dataset.cropFor = stamp;
    const no = String(d.no ?? '').trim();
    const file = String(d.sourceFileName || d.source_file || '原文');
    const page = Number(d.sourceCropPage ?? d.page) || null;
    const bbox = Array.isArray(d.bbox) ? d.bbox.map((n) => Math.round(Number(n) || 0)).join(',') : '';
    const cropHeading = wordSource ? `Word 排版预览切图 · 第 ${esc(no || '?')} 题` : `原卷切图 · 第 ${esc(no || '?')} 题`;
    const cropHint = wordSource ? '源自本机 Word 排版预览，不是扫描原卷；文字轨照旧可改，图不会覆盖文字' : '从原页物理切下来的，放大看细节；文字轨照旧可改，图不会覆盖文字';
    const cropRecropTitle = wordSource ? '回到 Word 排版预览重新框选这道题；只改呈现用的切图，不动题干文字' : '复用讲评页「按图切题」的框选，回原页重新裁这道题；只改呈现用的切图，不动题干文字';
    slot.innerHTML = `
      <div class="pu-crop">
        <div class="row" style="margin-bottom:6px">
          <b style="font-size:var(--f-sm)">${cropHeading}</b>
          ${wordSource ? '<span class="badge" title="切图来自本机 Word 排版预览，不是 Microsoft Word 原生输出，也不是扫描原卷">源自排版预览</span>' : ''}
          <span class="hint">${cropHint}</span>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-source-crop-recrop title="${cropRecropTitle}">回原卷重新裁切</button>
        </div>
        <div class="pu-crop-figure">
          <img src="${esc(d.sourceCrop)}" alt="第${esc(no || '?')}题原卷切图" data-source-crop-zoom title="点开放大，可缩放拖动看笔画细节">
          <div class="hint" style="text-align:center;margin-top:4px">点图放大 · 可放大到 5 倍并拖动，逐笔看细节</div>
        </div>
        <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap">
          <button class="btn btn-xs" data-source-crop-zoom-btn>放大看细节</button>
          <button class="btn btn-xs" data-source-crop-compare>切图对照</button>
          <button class="btn btn-xs" data-source-crop-page>看原卷这块</button>
        </div>
        <div class="pu-link-hint" data-link-hint>悬停右侧疑点或候选，这里会提示对照这张原卷切图</div>
        <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px">
          <span class="badge">${esc(file)}</span>
          ${page ? `<span class="badge">第 ${page} 页</span>` : ''}
          ${bbox ? `<span class="badge" title="原页坐标 [x1,y1,x2,y2]">${esc(bbox)}</span>` : ''}
          <span class="badge ${sourceMappingOf(d).state === 'confirmed' ? 'ok' : 'warn'}">${sourceMappingOf(d).label}</span>
        </div>
      </div>`;
    const zoom = () => openImageZoom({
      title: `第 ${no || '?'} 题原卷切图 · ${file}`,
      src: d.sourceCrop, width: '1200px', zoomable: true,
    });
    if (wordSource) {
      mountOriginalSourcePanel(root, d, { summary: '原始文件 · 只读（Word 排版预览）', hint: '按原始 DOCX 排版信息在本机呈现，不是 Word 截图，也不是原卷页面图' });
    } else {
      mountOriginalSourcePanel(root, d);
    }
    slot.querySelector('[data-source-crop-zoom]')?.addEventListener('click', zoom);
    slot.querySelector('[data-source-crop-zoom-btn]')?.addEventListener('click', zoom);
    slot.querySelector('[data-source-crop-compare]')?.addEventListener('click', () => {
      openCropCompare({
        title: `切图对照 · 第 ${no || '?'} 题`,
        images: [d.sourceCrop],
        stem: blocks().stem ?? d.stem ?? '',
        no,
        onEdit: () => {
          const node = document.querySelector('[data-slot="stem"]');
          if (node) { node.scrollIntoView({ block: 'center' }); node.click(); }
        },
      });
    });
    slot.querySelector('[data-source-crop-page]')?.addEventListener('click', () => { openSourcePage(d); });
    slot.querySelector('[data-source-crop-recrop]')?.addEventListener('click', async () => {
      const btn = slot.querySelector('[data-source-crop-recrop]');
      const old = btn.textContent;
      btn.disabled = true; btn.textContent = '正在重裁…';
      try {
        const shot = await recropSourceForDraft(d);
        if (!shot) return;                       // 老师取消：保留原切图，什么都不动
        await proof.update(d.id, {
          sourceCrop: shot.image,
          sourceCropPage: shot.page ?? d.page ?? null,
          sourceFileName: shot.sourceName || d.sourceFileName || '',
          sourceCropVersion: SOURCE_CROP_VERSION,
          sourceMappingStatus: 'teacher-confirmed',
          bbox: shot.box ?? d.bbox ?? null,
          ...(shot.fromWordPreview ? { sourceCropOrigin: 'word-layout-preview' } : {}),
        });
        const fresh = await proof.get(d.id);
        const i = state.list.findIndex((x) => x.id === d.id);
        if (i >= 0) state.list[i] = fresh;
        if (state.list[state.idx]?.id === d.id) {
          slot.dataset.cropFor = '';             // 强制重画切图卡
          mountSourceCropCard(el.querySelector('[data-main]'), fresh);
        }
        toast('已按新框更新原卷切图；题干文字一个字没动，仍需你确认才入库');
      } catch (e) { toastError(e); }
      finally { btn.disabled = false; btn.textContent = old; }
    });
  }

  /**
   * Word 题一题一图自动切好：进入校对队列后按题号顺序，把还没有切图的 Word 草稿逐题从排版预览里
   * 自动定位并切出来。切不出来/位置识别不准的题保留手动「框选本题位置」兜底，不挡校对。
   */
  let wordAutoCropRunning = false;
  let wordAutoCropAgain = false;
  async function autoEnsureWordCrops() {
    if (wordAutoCropRunning) { wordAutoCropAgain = true; return; }
    wordAutoCropRunning = true;
    try {
      do {
        wordAutoCropAgain = false;
        const queue = [...(state.list ?? [])].filter((item) => item && !item.sourceCrop && item.status === 'pending' && !state.cropTried.has(item.id));
        for (const item of queue) {
          if (!state.list.some((x) => x.id === item.id && !x.sourceCrop)) continue;
          const srcDoc = await loadSourceDoc(item.sourceDocId || item.source_file).catch(() => null);
          if (!srcDoc || srcDoc.kind !== 'docx') continue;
          try {
            const shot = await cropSourceForDraft(item);
            if (!shot || !shot.fromWordPreview) continue;
            const latest = await proof.get(item.id);
            if (!latest || latest.status !== 'pending' || latest.sourceCrop) continue;
            await proof.update(item.id, {
              sourceCrop: shot.image,
              sourceCropPage: shot.page,
              sourceFileName: shot.sourceName || item.sourceFileName || '',
              sourceCropVersion: SOURCE_CROP_VERSION,
              sourceCropOrigin: 'word-layout-preview',
            });
            const updated = await proof.get(item.id);
            const idx = state.list.findIndex((x) => x.id === item.id);
            if (idx >= 0) state.list[idx] = updated;
            if (state.list[state.idx]?.id === item.id) {
              const mainEl = el.querySelector('[data-main]');
              if (mainEl) mountSourceCropCard(mainEl, updated);
            }
          } catch { /* 单题自动切图失败：保留手动入口 */ }
        }
      } while (wordAutoCropAgain);
    } finally { wordAutoCropRunning = false; }
  }

  /** 第一次遇到有原文凭证的题时切一次图并存进草稿；切不出来就当没有，不挡校对。 */
  async function ensureSourceCrop(d) {
    if (!d || state.cropTried.has(d.id)) return;
    state.cropTried.add(d.id);
    // 老版本把卷首说明当成第 1、2 题切进了草稿；带版本号才算切对过。
    // 老师手动重裁过的也写了版本号，不会被这里覆盖。
    const stale = d.sourceCrop && d.sourceCropVersion !== SOURCE_CROP_VERSION;
    if (d.sourceCrop && !stale) return;
    state.cropLoading.add(d.id);
    try {
      const shot = await cropSourceForDraft(d);
      if (!shot) return;
      const fresh = await proof.get(d.id);
      if (!fresh || fresh.status !== 'pending') return;
      await proof.update(d.id, {
        sourceCrop: shot.image,
        sourceCropPage: shot.page,
        sourceFileName: shot.sourceName,
        sourceCropVersion: SOURCE_CROP_VERSION,
        ...(shot.fromWordPreview ? { sourceCropOrigin: 'word-layout-preview' } : {}),
        ...(shot.box && !Array.isArray(fresh.bbox) ? { bbox: shot.box } : {}),
      });
      const updated = await proof.get(d.id);
      const i = state.list.findIndex((x) => x.id === d.id);
      if (i >= 0) state.list[i] = updated;
      if (state.list[state.idx]?.id === d.id) mountSourceCropCard(el.querySelector('[data-main]'), updated);
    } catch { /* 切图失败不影响校对，原页按钮仍在 */ }
    finally { state.cropLoading.delete(d.id); }
  }

  /**
   * AI 认公式：文字层拿不出结构（根号是矢量笔画、分式被拆散、子集字体映射错乱）时，
   * 把原页图交给视觉模型照着重读。范围从题干扩到 题干/答案/解析——
   * 答案和解析里的公式坏了一样会让整题不可用，以前只认题干等于漏了一半。
   * 三条不许松：只换公式不碰中文、数量对不上就不替换、点了「采用」才写库。
   */
  async function runFormulaAi(d, btn) {
    const targets = collectFormulaTargets(d);
    if (!targets.length) { toast('这道题的题干/答案/解析里都没有 $...$ 公式段，用不上 AI'); return; }
    const { from, to } = pageSpanOf(d);
    const span = to > from ? `第 ${from}–${to} 页` : `第 ${from} 页`;
    const ok = await confirmAction([
      `会把原卷「${span}」的图发给视觉模型，照着原页重写这道题的公式。`,
      formulaTargetsLine(targets),
      '',
      '· 只换公式，中文不动；',
      '· 每个字段数量对不上（少给/多给）就整个不替换；',
      '· 结果先给你看对照，点「采用」才写进草稿。',
      '',
      `共 ${targets.length} 个字段要认，按识别模型计费，一页约 1 分钱。继续？`,
    ].join('\n'), { title: 'AI 认公式', okText: '开始' });
    if (!ok) return;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '正在认…';
    try {
      const img = await pageImageOf(d);
      if (!img) { toast('拿不到这一页的图（Word 卷没有页面图，只能核文字）', 6000); return; }
      // 案例库即时闭环：只在攒够同形态真修正时才带 few-shot。
      // 不足就明说没带，绝不拿一条随手改糊弄成"典型案例"。
      let caseSection = '';
      let caseCount = 0;
      let caseNote = '';
      try {
        // 三路合并：本机草稿 + 已入库题 + 导入的修正资产。旧写法只读 draft，
        // 换设备/换老师就全丢，后来者吃不到前面的人改过什么。
        const sel = selectExamples(await libraryWithAsset(), { fingerprint: shapeFingerprint(d) });
        caseSection = formatCaseExamples(sel.examples);
        caseCount = sel.examples.length;
        caseNote = caseLibraryLine(sel);
      } catch { /* 案例库出岔子不能挡住认公式主流程 */ }

      // 每个字段独立跑一遍：各自对齐公式数，任何一个不对就整体中止，
      // 不出现「题干认对了、解析错位了却一起写进去」的静默改错。
      const plans = [];
      let usedModel = '';
      for (const t of targets) {
        const r = await chatText(buildFormulaMessages({ pageImage: img, text: t.text, caseSection }), { feature: 'formula', timeoutMs: 120000 });
        const list = parseFormulaReply(r.content);
        const plan = planFormulaFix(t.text, list);
        if (!plan.ok) {
          toast(`${t.label}：${plan.reason}`, 9000);
          return;
        }
        plans.push({ target: t, list, plan, model: String(r.model ?? '') });
        if (r.model) usedModel = String(r.model);
      }
      const rows = [];
      for (const p of plans) {
        rows.push(`【${formulaFieldLabel(p.target.key)}】${formulaPlanLine(p.plan)}`);
        rows.push(...p.plan.rows.map((x, i) => `  ${i + 1}. ${x.changed ? '改' : '同'}  ${x.before}  →  ${x.after}`).slice(0, 14));
      }
      const totalChanged = plans.reduce((n, p) => n + p.plan.changed, 0);
      const go = await confirmAction([
        `共 ${targets.length} 个字段、${totalChanged} 处与现在不同。`,
        '',
        ...rows.slice(0, 48),
        rows.length > 48 ? `…对照太长，只列前 48 行` : '',
        '',
        caseNote ? `案例库：${caseNote}。` : '',
        '采用后只改这些字段里的公式段，中文原样保留。',
      ].filter((x) => x !== '').join('\n'), { title: 'AI 认公式 · 对照', okText: '采用' });
      if (!go) return;

      const replacements = plans.map((p) => ({ key: p.target.key, result: replaceFormulas(p.target.text, p.list) }));
      const bad = replacements.find((x) => !x.result.ok);
      if (bad) { toast(`${formulaFieldLabel(bad.key)}：${bad.result.reason}`, 9000); return; }
      const { update, replaced } = collectFormulaUpdate(replacements, {
        aiModel: usedModel || d.aiModel || '',
        aiCasesUsed: caseCount,
      });
      await proof.update(d.id, update);
      toast(`已替换 ${replaced} 处公式${usedModel ? `（${usedModel}）` : ''}${caseCount ? `；带了 ${caseCount} 条案例` : ''}`, 5000);
      await load();
    } catch (e) {
      toastError(e);
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }


  /** 把候选压成老师能看懂的一行：改了哪段、依据是什么，不露代码 */
  function candidateViews(list = []) {
    return list.map((c) => {
      let label = '';
      if (c.field === 'options') {
        const a = Array.isArray(c.from) ? c.from : [];
        const b = Array.isArray(c.to) ? c.to : [];
        const i = a.findIndex((x, n) => String(x ?? '') !== String(b[n] ?? ''));
        label = String(b[i < 0 ? 0 : i] ?? '').slice(0, 24);
      } else {
        const change = diffFragment(c.from, c.to);
        label = change ? change.to : String(c.to ?? '').slice(0, 24);
      }
      return {
        ...c,
        label: humanize(label) || '改这一处',
        why: humanize(c.why),
        source: c.rule === 'memory' ? `你以前改过 ${Number(c.hits) || 0} 次` : '格式规则',
      };
    });
  }

  /** 候选涉及的原文片段：给右侧疑点标波浪线，悬停时点亮左边这张原卷切图 */
  function watchFragments(list = []) {
    const out = [];
    for (const c of list) {
      if (c.field === 'options') {
        const a = Array.isArray(c.from) ? c.from : [];
        const b = Array.isArray(c.to) ? c.to : [];
        a.forEach((x, i) => {
          if (String(x ?? '') !== String(b[i] ?? '')) out.push(String(x ?? '').slice(0, 40));
        });
      } else {
        const change = diffFragment(c.from, c.to);
        if (change?.from) out.push(change.from);
      }
    }
    return [...new Set(out.filter(Boolean))].slice(0, 6);
  }

  function paint() {
    if (state.bulk) return paintBulk();
    const main = el.querySelector('[data-main]');
    const d = state.list[state.idx];

    if (!d) {
      main.innerHTML = `
        <div style="text-align:center;padding:30px 0">
          <p style="font-size:var(--f-md);color:var(--ink-2);margin:0 0 6px">队列空了 🎉</p>
          <p style="color:var(--ink-3);font-size:var(--f-sm);margin:0 0 14px">没有待校对的草稿。</p>
          <button class="btn btn-primary" data-go-import>去导入试卷</button>
        </div>`;
      main.querySelector('[data-go-import]').addEventListener('click', () => goScreen('import'));
      return;
    }

    // 有带原卷切图的题才放出「用切图重认」：没有切图这条路无从谈起
    const cropBtn = el.querySelector('[data-crop-ocr]');
    if (cropBtn) cropBtn.hidden = !state.all.some((x) => x.status === 'pending' && x.sourceCrop);

    key = { stem: d.stem ?? '', optionsText: (d.options ?? []).join('\n'), answer: d.answer ?? '', solution: d.solution ?? '' };
    if (!fieldOriginals.has(d.id)) fieldOriginals.set(d.id, fieldSnapshot(d));
    const fc = confidenceTier(d, loadCalibration());
    state.fc = fc;
    // 中档：先跑一遍确定性规则，只给候选，老师点「采用建议」才写草稿。
    // 改法记忆是老师自己攒的规则，任何档位都给候选，但同样只给候选、不自动改。
    const memoryCandidates = suggestEdits(d, state.memory ?? {});
    const midCandidates = [
      ...(fc.tier === 'mid' ? midTierCandidates(d) : []),
      ...memoryCandidates,
    ];
    state.midCandidates = midCandidates;
    state.watchFragments = watchFragments(midCandidates);

    main.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <h2 style="margin:0">${d.no ? `第 ${esc(String(d.no))} 题` : `第 ${state.idx + 1} 条`}</h2>
        <span class="badge">队列 ${state.idx + 1} / ${state.list.length}</span>
        <span class="badge">${typeLabel(d.subject, d.type)}</span>
        <span class="badge">${d.score ?? 5} 分</span>
        ${d.part ? `<span class="badge">${esc(d.part.includes('非选择') ? '卷二·主观' : '卷一·客观')}</span>` : ''}
        <span class="badge tier-${fc.tier}" title="题干/选项/答案分别打分后的总可信度；高≥${fc.thresholds.high}、中≥${fc.thresholds.low}、低&lt;${fc.thresholds.low}">可信度 ${fc.overall} · ${{ high: '高', mid: '中', low: '低' }[fc.tier]}档</span>
        ${d.paperTitle ? `<span class="badge" title="当前题目所属试卷">${esc(d.paperTitle)}</span>` : ''}
        ${Number(d.paperIndex) > 0 ? `<span class="badge">第 ${Number(d.paperIndex) + 1} 套</span>` : ''}
        ${d.page ? `<span class="badge">原卷第 ${Number(d.page)} 页${Number(d.pageEnd) > Number(d.page) ? `–${Number(d.pageEnd)} 页` : ''}</span>` : ''}
        ${d.source ? `<span class="badge">${esc(d.source)}</span>` : ''}
${(() => { const m = sourceMappingOf(d); return `<span class="badge ${m.state === 'confirmed' ? 'ok' : m.state === 'missing' ? 'bad' : 'warn'}" data-source-mapping-badge title="原件保存与题目位置定位是两件事">${m.label}</span>`; })()}
        ${(d.mergedFrom ?? []).length ? `<span class="badge warn" title="原本是两条（跨页被切开），已合并成一道">合并 ${d.mergedFrom.length} 处</span>` : ''}
        <span data-page-slot></span>
        <span data-cross-slot></span>
        <span class="spacer"></span>
        ${(d.editUndo ?? []).length ? '<button class="btn btn-xs" data-undo-edit title="恢复这道题上一次人工修改前的题干、选项、答案或解析">撤销上次修改</button>' : ''}
        ${(d.mergedFrom ?? []).length ? '<button class="btn btn-xs" data-unmerge title="拆回合并前的两条，都回到待校对">撤销合并</button>' : ''}
        <button class="btn" data-prev ${state.idx === 0 ? 'disabled' : ''}>上一条</button>
        <button class="btn" data-next ${state.idx >= state.list.length - 1 ? 'disabled' : ''}>下一条</button>
      </div>

      ${state.list.some((x) => typeof x.sourceCrop === 'string' && x.sourceCrop.startsWith('data:')) ? `<div class="thumb-strip" data-thumb-strip title="每题一张原页小图；红点=有疑点，点一下跳到那题">
        ${state.list.map((x, i) => {
          const score = Number(x.__riskScore ?? 0);
          const risky = score > 0 || Boolean(x.flagged) || (state.issues.get(x.id) ?? []).length > 0;
          const src = typeof x.sourceCrop === 'string' && x.sourceCrop.startsWith('data:') ? x.sourceCrop : '';
          const mapping = sourceMappingOf(x);
          const noPageImage = src ? '' : (mapping.state === 'missing' ? '缺原件'
            : mapping.state === 'pending' ? '原件已存，题目位置待定位'
              : mapping.state === 'confirmed' ? '原件页已定位' : '自动定位待核对');
          const thumbLabel = mapping.state === 'confirmed' && (x.sourcePage || x.sourcePages?.length)
            ? 'Word原页已定位' : mapping.state === 'pending' ? '待定位' : mapping.state === 'missing' ? '缺原件' : '无切图';
          return `<button class="thumb${i === state.idx ? ' on' : ''}${risky ? ' risky' : ''}" data-thumb="${i}" data-draft-id="${esc(String(x.id))}" title="第 ${esc(String(x.no || i + 1))} 题${risky ? ' · 有疑点' : ''}${noPageImage ? ` · ${noPageImage}` : ''}">${src
            ? `<img src="${esc(src)}" alt="">` : `<span class="thumb-none">${thumbLabel}</span>`}${risky ? '<i class="thumb-dot"></i>' : ''}</button>`;
        }).join('')}
      </div>` : (state.list.length > 1 ? `<div class="thumb-summary" data-thumb-summary style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 10px;padding:8px 12px;border:1px dashed var(--line);border-radius:10px;color:var(--ink-2);font-size:var(--f-sm)" title="本批次暂无原页切图；先给题目标记原页，之后这里会显示逐题小图">
        <span>本批次 ${state.list.length} 题均未定位原页</span>
        <span class="hint">先点左边「查看本题原件页面 / 定位」，标记本题页码后，这里会变成逐题小图</span>
        <button class="btn btn-xs" data-thumb-go-first>从第 1 题开始标记</button>
      </div>` : '')}

      ${d.flagged ? `
      <div class="flagbar">
        <b>你标记了这条有问题</b>${d.flagReason ? `：${esc(FLAG_REASONS.find((r) => r.id === d.flagReason)?.label ?? d.flagReason)}` : ''}${d.flagNote ? ` · ${esc(d.flagNote)}` : '（没写补充说明）'}
      </div>` : ''}

      ${(() => {
        // 演示页四项检查清单的真实版本：题干 / 疑点 / 原页凭证 / 答案来源
        const hasStem = Boolean(String(d.stem ?? '').trim());
        const issuesN = (state.issues.get(d.id) ?? []).length;
        const hasOriginal = hasSourceDocument(d);
        const hasAnswer = Boolean(String(d.answer ?? '').trim());
        const cell = (ok, label) => `<span class="dm-check ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '!'} ${label}</span>`;
        return `<div class="dm-checklist">
          ${cell(hasStem, '题干')}
          ${cell(!issuesN, issuesN ? `疑点 ${issuesN}` : '公式/疑点')}
          ${cell(hasOriginal, hasOriginal ? '原件已存' : '缺原件')}
          ${cell(hasAnswer, hasAnswer ? '答案' : '答案待补')}
        </div>`;
      })()}
      ${(state.issues.get(d.id) ?? []).length ? `
      <div style="margin-bottom:12px;padding:10px 12px;border-radius:10px;background:#fff8e6;border:1px solid #f5d78e">
        <b style="font-size:var(--f-sm)">自动检查发现 ${(state.issues.get(d.id) ?? []).length} 处可疑：</b>
        <ul style="margin:6px 0 0;padding-left:18px;font-size:var(--f-sm);color:#8a6100">
          ${(state.issues.get(d.id) ?? []).map((i) => `<li>${esc(i.msg)}</li>`).join('')}
        </ul>
      </div>` : `
      <div style="margin-bottom:12px;padding:8px 12px;border-radius:10px;background:#eef7ee;color:#067647;font-size:var(--f-sm)">
        ✓ 自动检查未发现明显疑点（仍需你确认后才会入库）
      </div>`}
      ${midCandidates.length ? `
      <div class="cand-wrap" data-cand-wrap style="margin-bottom:12px">
        <div class="cand-head"><b>修改建议（${midCandidates.length} 条：只给候选，采用才写草稿）</b><span class="hint">悬停候选可点亮左边原卷这张切图</span></div>
        <div class="cand-list">
          ${candidateViews(midCandidates).map((c, i) => `<button class="cand ${c.rule === 'memory' ? 'rec' : ''}" data-mid-fix="${i}" title="只把这条候选写进草稿，仍要确认才入库"><span class="cand-v">${esc(c.label)}</span><span class="cand-why">${esc(c.why)}</span><span class="cand-src">${esc(c.source)}</span></button>`).join('')}
          <button class="cand cand-keep" data-mid-keep title="不写草稿"><span class="cand-v">不动</span><span class="cand-why">保留现在这样，自己对照左边原卷再定</span><span class="cand-src">保留原样</span></button>
        </div>
        <div class="hint" style="margin-top:6px">规则只给候选，绝不自动改——你不点，这道题一个字都不会动。</div>
      </div>` : ''}
      ${(d.regions ?? []).length ? `
      <div style="margin-bottom:12px">
        <div class="row" style="margin-bottom:6px"><b style="font-size:var(--f-sm)">表格 / 图形 / 公式区域</b><span class="hint">识别时从原图裁下来的，点图放大</span></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${(d.regions ?? []).map((r, i) => `<div class="card" style="padding:6px;margin:0;width:150px;overflow:hidden">
            <div class="badge" style="margin-bottom:4px">${esc(r.type || '区域')}</div>
            <img src="${esc(r.image)}" data-region-zoom="${i}" alt="${esc(r.type || '区域')}" style="width:100%;max-height:110px;object-fit:contain;cursor:zoom-in;background:#fff">
          </div>`).join('')}
        </div>
      </div>` : ''}
      <div data-mat-main></div>

            ${!d.sourceCrop && !hasSourceDocument(d) ? `<div style="margin-bottom:12px;padding:10px 12px;border:1px dashed #f0b4ad;border-radius:10px;background:#fff8f7;color:#8a2c24;font-size:var(--f-sm)"><b>缺原页占位：</b>这道题没有原件或原页裁图。先保留文字草稿，请补传原卷后再核对；不会自动当成完整题。</div>` : ''}
<div class="proof-unified">
        <div class="pu-left" data-source-crop-slot></div>
        <div class="pu-right">
          <div class="pu-head">
            <b>可入库的题目</b>
            <span class="hint">这一面就是入库后的样子；点任意文字直接改，改完这里立刻按入库效果重排</span>
          </div>
          <div class="pu-surface" data-preview></div>
        </div>
      </div>

      <div class="row" style="margin-top:12px;gap:8px;flex-wrap:wrap;align-items:center">
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          学科
          <select data-meta="subject" title="这道题的学科" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            ${subjectOptionsHtml(d.subject)}
          </select>
        </label>
        ${d.subject === UNCLASSIFIED_SUBJECT && d.subjectRaw ? `<span class="badge warn" title="机器给的原判定值，已保留供人工判断">原判定：${esc(subjectName(d.subjectRaw))}</span>` : ''}
        <span class="spacer"></span>
        <select data-bulk-subject title="把当前队列所有待校对草稿统一改成这个学科" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
          ${subjectOptionsHtml(d.subject)}
        </select>
        <button class="btn btn-xs" data-apply-subject-all>整批改本批学科</button>
      </div>

      <div class="row" style="margin-top:12px;gap:10px">
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          题型
          <select data-meta="type" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            ${Object.entries(getSubject(d.subject).types).map(([k, v]) => `<option value="${k}" ${k === d.type ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          难度
          <select data-meta="difficulty" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            ${[['easy', '易'], ['medium', '中'], ['hard', '难']].map(([k, v]) => `<option value="${k}" ${k === d.difficulty ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          年级
          <select data-meta="grade" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            ${GRADES.map((g) => `<option value="${g}" ${g === (d.grade ?? '') ? 'selected' : ''}>${g || '（未填）'}</option>`).join('')}
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          来源
          <select data-meta="source" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            ${SOURCES.map((v) => `<option value="${v}" ${v === (d.source ?? '') ? 'selected' : ''}>${v || '（未填）'}</option>`).join('')}
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          年份
          <select data-meta="year" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            <option value="">（未标）</option>
            ${yearOptions(d.year ?? '').map((y) => `<option value="${y}" ${y === String(d.year ?? '') ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          考试类型
          <select data-meta="examType" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            ${EXAM_TYPES.map(([v, label]) => `<option value="${v}" ${v === (d.examType ?? '') ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          地区
          <select data-meta="region" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            ${REGIONS.map((r) => `<option value="${r}" ${r === (d.region ?? '') ? 'selected' : ''}>${r || '（未标）'}</option>`).join('')}
            ${d.region && !REGIONS.includes(d.region) ? `<option value="${d.region}" selected>${d.region}</option>` : ''}
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2);flex:1 1 260px">
          章节
          <select data-meta="chapterPath" style="padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff;max-width:320px">
            ${chapterOptionsHtml(state.chapters ?? [], d.chapterPath ?? '', { placeholder: '（未挂章节）' })}
          </select>
        </label>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          分值
          <input data-meta="score" value="${d.score ?? 5}" style="width:64px;padding:6px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
        </label>
        <span class="spacer"></span>
        ${d.materialId
          ? `<span class="badge ok">材料题 · 第 ${d.blankNo ?? 1} 小题</span>
             <button class="btn" data-ungroup>拆成独立题</button>`
          : '<button class="btn" data-group>标为材料题</button>'}
        <button class="btn" data-merge-next title="把当前题和队列下一条合成一道（跨页/误切时用）">合并下一条</button>
        <button class="btn" data-split title="按行把当前题拆成两道">拆成两题</button>
        <button class="btn" data-audio title="给听力题挂音频链接（英语支持）">听力音频</button>
        <button class="btn ${d.flagged ? '' : 'danger'}" data-mark>${d.flagged ? '取消标记' : '标记有问题'}</button>
        <button class="btn btn-primary" data-approve>确认并下一题 →</button>
        <button class="btn" data-reject>跳过这条</button>
        <span data-msg style="font-size:var(--f-sm);color:var(--bad)"></span>
      </div>`;

    // 缩略图条：点一下跳到对应题（不隐藏任何题，只是快速定位）
    main.querySelectorAll('[data-thumb]').forEach((b) => b.addEventListener('click', () => {
      const to = Number(b.dataset.thumb);
      if (Number.isInteger(to) && to >= 0 && to < state.list.length) { state.idx = to; paint(); }
    }));

    // 整批都没有原页切图时的摘要行：点一下从第 1 题开始标记原页
    main.querySelectorAll('[data-thumb-go-first]').forEach((b) => b.addEventListener('click', () => {
      if (!state.list.length) return;
      state.idx = 0;
      paint();
    }));

    paintPreview();
    fillMaterialCard();
    mountPageTools(main, d);
    mountCrossTools(main, d);
    mountSourceCropCard(main, d);
    ensureSourceCrop(d);

    // 双栏悬停定位：右侧疑点/候选 ↔ 左侧这张原卷切图整卡高亮。
    // 这里只定位到题级凭证——草稿存的是题的 bbox，没有字符级坐标，不假装有精确到字的定位。
    const linkOn = () => {
      main.querySelector('.pu-crop')?.classList.add('linked');
      const hint = main.querySelector('[data-link-hint]');
      if (hint) hint.textContent = '正在对照：右边这一处 ↔ 左边这张原卷切图（点图放大逐笔看）';
    };
    const linkOff = () => {
      main.querySelector('.pu-crop')?.classList.remove('linked');
      const hint = main.querySelector('[data-link-hint]');
      if (hint) hint.textContent = '悬停右侧疑点或候选，这里会提示对照这张原卷切图';
    };
    main.querySelectorAll('[data-suspect], .cand').forEach((n) => {
      n.addEventListener('mouseenter', linkOn);
      n.addEventListener('mouseleave', linkOff);
    });
    main.querySelector('[data-mid-keep]')?.addEventListener('click', () => toast('保留原样，没改动；仍要确认才入库'));

    main.querySelector('[data-prev]').addEventListener('click', () => { state.idx--; paint(); });
    main.querySelector('[data-next]').addEventListener('click', () => { state.idx++; paint(); });
    // 中档 / 改法记忆候选：只写草稿 + change_log，绝不入库；采用后重算档位。
    // options 的候选值本身就是数组（两条路都给数组），不能用 valuePatch 的字符串口径。
    main.querySelectorAll('[data-mid-fix]').forEach((b) => b.addEventListener('click', async () => {
      const c = state.midCandidates?.[Number(b.dataset.midFix)];
      if (!c) return;
      try {
        const patch = c.field === 'options' && Array.isArray(c.to)
          ? { options: c.to.map((x) => String(x ?? '')) }
          : valuePatch(c.field, c.to);
        await proof.update(d.id, patch);
        toast(c.rule === 'memory' ? '按你以前的改法写进草稿并留痕；仍需确认才入库' : '建议已写进草稿并留痕；仍需确认才入库', 4000);
        await load();
      } catch (e) { toastError(e); }
    }));
    main.querySelector('[data-unmerge]')?.addEventListener('click', async () => {
      const ok = await confirmAction('会把这道题拆回合并前的两条，都回到待校对队列。', { title: '撤销合并', okText: '拆回去' });
      if (!ok) return;
      try {
        await proof.unmergeDraft(d.id);
        toast('已拆回两条');
        await load();
      } catch (e) { toastError(e); }
    });
    main.querySelector('[data-undo-edit]')?.addEventListener('click', async () => {
      const ok = await confirmAction('恢复题干、选项、答案或解析到上一次人工修改之前的内容？这次撤销也会记入修改记录。', {
        title: '撤销上次修改', okText: '恢复上一版',
      });
      if (!ok) return;
      try {
        const result = await proof.undoLastEdit(d.id);
        toast(`已恢复上一版：${result.fields.join('、')}`, 4000);
        await load();
      } catch (e) { toastError(e); }
    });
    main.querySelectorAll('[data-region-zoom]').forEach((img) => img.addEventListener('click', () => {
      const r = (d.regions ?? [])[Number(img.dataset.regionZoom)];
      if (!r) return;
      openImageZoom({ title: r.type || '区域', src: r.image, width: '1000px' });
    }));
    main.querySelector('[data-table-edit]')?.addEventListener('click', openCurrentTableEditor);

    main.querySelector('[data-merge-next]')?.addEventListener('click', async () => {
      const next = state.list[state.idx + 1];
      if (!next) { toast('后面没有可合并的题'); return; }
      if (!(await confirmAction('把当前题和下一题合并成一道？', { title: '合并题目', okText: '合并' }))) return;
      try {
        await proof.mergeDrafts(d.id, next.id);
        toast('已合并，请检查题干/选项');
        await load();
      } catch (err) { toastError(err); }
    });

    main.querySelector('[data-split]')?.addEventListener('click', async () => {
      const lines = String(d.stem ?? '').split(/\r?\n/);
      if (lines.length < 2) { toast('这道题只有一行，没法按行拆'); return; }
      const preview = lines.map((x, i) => `${i + 1}. ${x.slice(0, 60)}`).join('\n');
      const n = Number(await askPrompt(`从第几行开始属于第二题？\n\n${preview}`, String(Math.ceil(lines.length / 2))));
      if (!Number.isInteger(n) || n <= 1 || n > lines.length) return;
      try {
        await proof.splitDraft(d.id, n - 1);
        toast('已拆成两道，第二道标记为待检查');
        await load();
      } catch (err) { toastError(err); }
    });

    // P1-⑦：听力音频链接（外链 / audio/ 相对路径），校对时挂上就能试听
    main.querySelector('[data-audio]')?.addEventListener('click', () => {
      openAudioDialog({
        audio: d.audio ?? null,
        onSave: async (audio) => {
          try {
            await proof.update(d.id, { audio });
            toast(audio ? '听力音频已挂上' : '已移除音频');
            await load();
          } catch (err) { toastError(err); }
        },
      });
    });

    main.querySelector('[data-mark]').addEventListener('click', async () => {
      try {
        if (d.flagged) {
          await proof.setFlag(d.id, { on: false });
          toast('已取消标记');
        } else {
          // 原因码一次点击，结果进 change_log 留痕；不改规则、不自动处理。
          const picked = await askChoice({
            title: '这条哪里有问题？',
            hint: '选一个最接近的原因即可（可补一句说明）。标记只留痕，不会自动改规则。',
            options: FLAG_REASONS.map((r) => ({ id: r.id, label: r.label })),
          });
          if (picked === null) return;
          await proof.setFlag(d.id, { on: true, reason: picked.value, note: picked.note });
          toast('已标记', 4500);
        }
        await load();
      } catch (err) { toastError(err); }
    });

    main.querySelector('[data-group]')?.addEventListener('click', async () => {
      const count = Number(await askPrompt('这道后面（含这道）有几道小题属于同一篇材料？', '3'));
      if (!count || count < 1) return;
      const body = await askPrompt('材料正文（可修改）', d.stem.slice(0, 500));
      if (body === null) return;
      try {
        const r = await proof.groupAsMaterial(d.id, { count, body });
        toast(`已把 ${r.count} 道题挂到同一篇材料下`);
        await load();
      } catch (err) { toastError(err); }
    });

    main.querySelector('[data-ungroup]')?.addEventListener('click', async () => {
      const r = await proof.ungroupMaterial(d.id);
      toast(`已拆开 ${r.changed} 道题`);
      await load();
    });
    // P0：整批改学科 —— 混合卷 / 自动判错科目时不用一题一题点
    main.querySelector('[data-apply-subject-all]')?.addEventListener('click', async () => {
      const v = main.querySelector('[data-bulk-subject]')?.value;
      if (!v) return;
      const targets = state.list.filter((x) => x && x.id);
      if (!targets.length) { toast('当前队列没有待校对的题'); return; }
      if (!(await confirmAction(`把当前队列 ${targets.length} 条草稿的学科统一改成「${subjectName(v)}」？`, { title: '整批改学科', okText: '统一修改' }))) return;
      let n = 0;
      for (const x of targets) {
        try {
          await proof.update(x.id, { subject: v, subjectRaw: v === UNCLASSIFIED_SUBJECT ? (x.subjectRaw ?? '') : '' });
          n += 1;
        } catch { /* 单条失败不影响其它 */ }
      }
      toast(`已把 ${n} 条改成「${subjectName(v)}」`, 4000);
      await load();
    });

    main.querySelector('[data-approve]').addEventListener('click', async () => {
      const msg = main.querySelector('[data-msg]');
      const advance = async () => {
        state.list.splice(state.idx, 1);
        if (state.idx >= state.list.length) state.idx = Math.max(0, state.list.length - 1);
        await load();
      };
      try {
        const patch = collectDraft({
          main: el.querySelector('[data-main]'),
          blocks: blocks(),
          cur: state.list[state.idx] ?? {},
          chapters: state.chapters ?? [],
        });
        await proof.update(d.id, patch);
        let res;
        // P0-1 入库闸门：先过审批，再过查重。两道确认各问各的，互不替代；
        // 疑点确认后还可能撞查重，所以用循环接住，避免漏掉任何一道闸门。
        let approval = null;
        let forceDup = false;
        for (let round = 0; round < 4; round += 1) {
          try {
            res = await proof.approve(d.id, patch, { force: forceDup, approval });
            break;
          } catch (err) {
            if (err.code === 'E_APPROVAL_BLOCKED') {
              const detail = (err.blockers ?? []).map((x) => `· ${x.msg}`).join('\n');
              await confirmAction(
                `这道题不能入库：\n${detail}\n\n请回原页补好证据（看原页 / 重新切图）再确认。`,
                { title: '缺原页证据 · 已拦下', okText: '知道了' },
              );
              return;
            }
            if (err.code === 'E_APPROVAL_CONFIRM') {
              const detail = (err.warnings ?? []).map((x) => `· ${x.msg}`).join('\n')
                || String(err.message ?? '').split('；').map((x) => `· ${x}`).join('\n');
              const ok = await confirmAction(
                `自动检查发现这几处疑点：\n${detail}\n\n` +
                '入库后仍可在题库里改。要现在入库吗？\n点“取消”= 不入库，回去再核。',
                { title: '有疑点 · 二次确认', okText: '仍要入库' },
              );
              if (!ok) { toast('没入库，回去再核一下'); return; }
              approval = { ...(err.approval ?? {}), confirmed: true, forced: false, reason: '' };
              continue;
            }
            if (err.code === 'E_DUPLICATE_CONFIRM') {
              const m = err.check?.matches?.[0];
              const dupOk = await confirmAction(
                `发现几乎一样的题（${m?.score ?? 0}%）：\n\n` +
                `${String(m?.stem ?? '').slice(0, 240)}\n\n` +
                '确定还要入库吗？\n点“取消”= 不入库，直接跳过。'
              );
              if (!dupOk) {
                await proof.reject(d.id, '重复题，跳过');
                await advance();
                toast('已跳过重复题', 3500);
                return;
              }
              forceDup = true;
              continue;
            }
            throw err;
          }
        }
        if (!res) throw new Error('确认流程没走完，题没入库');
        const lv = res.check?.level;
        if (lv === 'duplicate') toast(`已入库，但和已有题几乎一样（${res.check.matches[0].score}%）`, 4500);
        else if (lv === 'similar') toast(`已入库（有相似题 ${res.check.matches[0].score}%）`, 4000);
        else toast('已入库');
        // 入库完成后后台重建改法记忆：这次确认留下的 change_log 才算数。
        // 不 await、不报错给用户——记忆坏了不影响入库。
        rebuildMemory().then((m) => { if (m) state.memory = m; }).catch(() => {});
        await advance();
      } catch (err) { msg.textContent = humanError(err); }
    });

    main.querySelector('[data-reject]').addEventListener('click', async () => {
      await proof.reject(d.id, '校对时跳过');
      state.list.splice(state.idx, 1);
      if (state.idx >= state.list.length) state.idx = Math.max(0, state.list.length - 1);
      await load();
    });
  }

  /* ---------- 左侧：可点击编辑 ---------- */
  let key = { stem: '', optionsText: '', answer: '', solution: '' };

  function blocks() {
    return {
      stem: key.stem,
      optionsText: key.optionsText,
      answer: key.answer,
      solution: key.solution,
    };
  }

  function imageStrip(images) {
    // 老草稿的 optionImages 可能是一维数组甚至单张字符串；先归一，别让整页脚本挂掉。
    return normalizeImageSources(images).map((s) => {
      // WMF/EMF 是 Word/MathType 的矢量公式对象，浏览器显示不了；parseDocx 已换成占位 SVG，
      // 挂成 <img> 就是一块灰卡片（老师原话「怎么处理这个图片」）。这些对象大多已被
      // MTEF 转成正文里的 LaTeX，这里只留一行紧凑提示，不再占一大块版面。
      // 占位 SVG（WMF/EMF 公式对象）还是灰条；带 tiku-figure 标记的是真还原出来的几何图，正常显示
      if (s.startsWith('data:image/svg+xml') && !s.includes('tiku-figure')) {
        return `<span style="display:inline-block;margin:4px 0;padding:1px 6px;border:1px dashed var(--line);border-radius:6px;background:var(--line-soft);color:var(--ink-3);font-size:var(--f-xs)" title="Word/MathType 的 WMF 公式对象，浏览器不能直接显示；确实需要这张图时，请在 Word 里另存为 PNG 后替换">〔WMF 公式未转换〕</span>`;
      }
      // 校对页一屏要过好几题，题图统一收成缩略图（老师原话「图片小一点不行么」）；
      // 点一下用现成的大图弹窗看原图，缩小后不影响核对细节。
      return `<img class="q-img" src="${esc(s)}" alt="题图" loading="lazy" data-img-zoom style="display:block;max-width:100%;width:auto;height:auto;max-height:96px;margin:6px 0;object-fit:contain;cursor:zoom-in" title="点开看原图">`;
    }).join('');
  }
  /**
   * 校对页题图的正确口径（2026-11-24 修正）：
   *   stemImages = 挂题干的图；optionImages[i] = 第 i 个选项的图；
   *   images      = 这道题「所有图」的超集（含已挂到 stem/option 的），只是备份/搬运用，
   *                 不是「未认领的孤儿图」。
   * 原代码把 images 当孤儿图丢到预览最底部（带「移到上一题」按钮），于是：
   *   题13(stemImages=0,images=4) 4张选项图全跑到底部、题18(stemImages=1,images=5) 底部一堆重复图。
   * 这就是老师说的「图乱」。正确做法：题干只认 stemImages、选项只认 optionImages，
   * images 不单独铺出来（内容已经分别显示在题干/选项里了）。
   */
  function stemPictureSources(d) {
    return normalizeImageSources(d?.stemImages);
  }

  /** 题干配图带「移除」叉：JSON / Paddle 有时把整页图当题干图挂上来，
   *  此前校对页没有入口删它。只动 stemImages；images 是超集，若这张图还挂在
   *  选项上就留着，别连带删掉别处的图。原卷切图 sourceCrop 不走这一路，不受影响。 */
  function stemImageStrip(d) {
    const imgs = stemPictureSources(d);
    if (!imgs.length) return '';
    return imgs.map((s, i) => `<span style="position:relative;display:inline-block;vertical-align:top;margin:6px 8px 6px 0">${imageStrip([s])}<button type="button" class="btn btn-xs" data-stem-img-del="${i}" title="这张图挂错了？从题干移除（原卷切图不受影响）" style="position:absolute;top:0;right:0;padding:0 5px;line-height:1.4;background:#fff">×</button></span>`).join('');
  }

  /** 真·孤儿图：images 里有、但既没进 stemImages 也没进任何 optionImages 的图。
   *  只有这种才需要在底部给「删除/移到上一题」的搬运入口。 */
  function orphanPictureSources(d) {
    const placed = new Set([
      ...normalizeImageSources(d?.stemImages),
      ...normalizeImageSources(d?.optionImages),
    ]);
    // 保留 d.images 的原始下标：底部「删除此图」按钮靠它定位到原数组。
    const all = Array.isArray(d?.images) ? d.images : normalizeImageSources(d?.images);
    return all.map((src, index) => ({ src: String(src ?? ''), index }))
      .filter(({ src }) => src && !placed.has(src));
  }

  /** 低置信字段的片段标波浪线（不拆公式定界符，避免露出半截公式） */
  function markedText(text) {
    const watch = state.watchFragments ?? [];
    return suspectSegments(text).map((seg) => {
      if (seg.suspect) {
        return `<span class="suspect" data-suspect="1" title="${esc(seg.label)}">${renderMod.mathStr(seg.text)}</span>`;
      }
      // 候选要改的那一段也标出来：悬停时到左边原卷切图上找同一处
      let found = '';
      if (seg.type === 'text') {
        for (const f of watch) if (f && seg.text.includes(f)) { found = f; break; }
      }
      if (!found) return renderMod.mathStr(seg.text);
      const at = seg.text.indexOf(found);
      return renderMod.mathStr(seg.text.slice(0, at))
        + `<span class="suspect" data-suspect="1" title="候选要改这一处；悬停看左边原卷">${renderMod.mathStr(found)}</span>`
        + renderMod.mathStr(seg.text.slice(at + found.length));
    }).join('');
  }

  /** 表格编辑入口：右侧题面每次重绘后都要重新挂，统一走这里 */
  function openCurrentTableEditor() {
    const d = state.list[state.idx];
    if (!d) return;
    openTableEditor({
      tables: d.tables ?? [],
      onSave: async (tables) => {
        await proof.update(d.id, { tables });
        toast('表格已保存');
        await load();
      },
    });
  }

  /**
   * 字段编辑：采用 / 还原 / 取消三件套（第 1 批）+ 实时公式预览（第 2 批）。
   * 「采用」只写草稿（带 change_log），绝不直接入库；「还原」取识别原值，
   * 历史改动仍留在 change_log 里，不抹掉。
   */
  function startEdit(node) {
    const field = node.dataset.slot;
    if (node.querySelector('textarea')) return;
    const d = state.list[state.idx];
    const raw = blocks()[field] ?? '';
    const snap = fieldOriginals.get(d?.id) ?? fieldSnapshot(d);
    const orig = recognitionOriginal(d, field, snap);
    // 所见即所得：公式直接渲染成符号，老师看不到 $、\frac 这类源码。
    const ta = document.createElement('div');
    ta.className = 'wysiwyg-editor';
    ta.contentEditable = 'true';
    ta.setAttribute('role', 'textbox');
    ta.setAttribute('aria-label', '题目内容');
    ta.innerHTML = toEditableHtml(raw);
    node.innerHTML = '';
    node.classList.add('textarea-open');
    node.appendChild(ta);

    const tools = document.createElement('div');
    tools.className = 'field-tools';
    const btn = (label, cls, fn, title = '') => {
      const b = document.createElement('button');
      b.className = `btn btn-xs ${cls}`;
      b.textContent = label;
      if (title) b.title = title;
      // 点按钮不抢 textarea 焦点：否则 blur→commit 重画题面会把按钮所在的 DOM 毁掉，click 就丢了
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', fn);
      return b;
    };
    const hint = document.createElement('div');
    hint.className = 'hint wysiwyg-hint';
    hint.textContent = '直接改字就行；公式已经渲染成看得懂的样子，点下面的符号按钮也能插。';

    // 轻量符号面板：点一下插到光标处，老师不用会写 LaTeX（沿用现有 mathStr 渲染）
    const palette = document.createElement('div');
    palette.className = 'formula-palette';
    for (const group of SYMBOL_GROUPS) {
      const g = document.createElement('span');
      g.className = 'fp-group';
      const lab = document.createElement('b');
      lab.className = 'fp-label';
      lab.textContent = group.label;
      g.appendChild(lab);
      for (const item of group.items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-xs fp-key';
        b.textContent = item.label;
        b.title = `插入 ${item.label}`;
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => {
          const ins = resolveInsert(item.tex);
          const node2 = document.createTextNode(ins.text);
          const sel = window.getSelection();
          if (sel && sel.rangeCount && ta.contains(sel.anchorNode)) {
            const r = sel.getRangeAt(0);
            r.deleteContents();
            r.insertNode(node2);
            r.setStartAfter(node2);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
          } else {
            ta.appendChild(node2);
          }
          ta.focus();
        });
        g.appendChild(b);
      }
      palette.appendChild(g);
    }

    tools.append(
      btn('采用', 'btn-primary', () => adoptField(field, readEditable(ta)), '写进草稿并记 change_log；入库仍需逐题确认'),
      btn('取消', '', () => { key[field] = raw; paintPreview(); }, '放弃这次编辑，回到打开时的值'),
      // 高级入口收起来：平时不露源码，只有老师自己要点开才看写法
      btn('高级：公式写法', '', () => openFormulaSourceEditor(readEditable(ta), {
        title: '公式写法（高级）',
        hint: '这里会看到符号写法；只改公式，中文原样保留。',
        onApply: (v) => { ta.innerHTML = toEditableHtml(v); ta.focus(); },
      }), '只有要改公式写法时才用；平时不用点'),
      ...(orig.ok && orig.value !== raw
        ? [btn('还原到识别原值', '', () => revertField(field, orig.value), '还原机器最初读到的值；以前的改动仍留痕')]
        : []),
    );
    node.appendChild(hint);
    node.appendChild(palette);
    node.appendChild(tools);
    installPasteSanitizer(node);
    ta.focus();

    const commit = () => { key[field] = readEditable(ta); paintPreview(); };
    ta.__commit = commit;
    ta.addEventListener('blur', () => {
      // 点工具条按钮时 blur 会先发生；按钮自己会接管，这里不抢
      if (tools.contains(document.activeElement)) return;
      commit();
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        key[field] = raw;
        paintPreview();
        toast('已取消这次编辑');
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        adoptField(field, ta.value);
      }
    });
  }

  /** 采用：只写草稿 + change_log，逐题确认的闸门不动 */
  async function adoptField(field, value) {
    const d = state.list[state.idx];
    if (!d) return;
    // 批量基准取「草稿里采用前的值」，不是内存 key（key 可能已被 blur 改过）：
    // 别的题要和本题改之前长得一样，不能和改之后一样。
    const before = draftValue(d, field);
    if (String(value ?? '') === before) { toast('没有变化，不用采用'); return; }
    // 空框闸门：公式段里有 \frac{}{} / \sqrt{} / ^{} / _{} 没填就不让采用
    // （正文里的填空横线 ____ / _{} 是题目本身，不算空框）
    const slots = emptySlotsInMath(String(value ?? ''));
    if (slots.length) {
      toast(`还有 ${slots.length} 处公式没填完：${slots.map((s) => s.label).join('；')}——填好再采用`, 6000);
      return;
    }
    try {
      await proof.update(d.id, valuePatch(field, value));
      key[field] = String(value ?? '');
      // 本地对象同步，避免「确认并下一题」时把同一个改动重复记一遍日志
      Object.assign(d, valuePatch(field, value));
      paint();
      toast(`已采用：写进草稿并记 change_log；入库仍需逐题确认`, 4200);
      maybeOfferBatch(d, field, before, String(value ?? ''));
    } catch (e) {
      toastError(e);
    }
  }

  /** 还原到识别原值：写草稿并留痕，不删历史 */
  async function revertField(field, value) {
    const d = state.list[state.idx];
    if (!d) return;
    try {
      await proof.update(d.id, valuePatch(field, value));
      key[field] = String(value ?? '');
      Object.assign(d, valuePatch(field, value));
      paint();
      toast('已还原到识别原值（以前的改动仍留痕）', 4200);
    } catch (e) {
      toastError(e);
    }
  }

  /** 同形态批量：只出候选 + 二次确认，确认后逐条写草稿；绝不自动入库 */
  async function maybeOfferBatch(current, field, before, after) {
    const targets = batchTargets(state.all, current, field, before, { limit: 20 });
    if (!targets.length) return;
    const ok = await confirmAction(batchSummary(targets, field, after), { title: '应用到同形态', okText: `改这 ${targets.length} 道` });
    if (!ok) return;
    const failed = [];
    let done = 0;
    for (const t of targets) {
      try { await proof.update(t.id, valuePatch(field, after)); done++; }
      catch (e) { failed.push({ id: t.id, no: t.no, reason: humanError(e) }); }
    }
    toast(`同形态批量改草稿：成功 ${done} 道${failed.length ? `，失败 ${failed.length} 道` : ''}；都要逐题确认才入库`, 6000);
    showBatchResult({
      host: el.querySelector('[data-batch-result]'),
      title: '同形态批量修正', ok: done, failed,
      onReload: load,
      retry: async (items) => {
        const still = [];
        for (const f of items) {
          try { await proof.update(f.id, valuePatch(field, after)); }
          catch (e) { still.push({ ...f, reason: humanError(e) }); }
        }
        return still;
      },
    });
  }

  /** 语文管线：材料组卡片（标准 E）——主卡片区和"入库后长这样"都显示 */
  async function fillMaterialCard() {
    const d = state.list[state.idx];
    const slots = [...el.querySelectorAll('[data-mat-main], [data-mat-pv]')];
    if (!slots.length) return;
    let html = '';
    if (d?.materialId) {
      const m = await data.get('material', d.materialId).catch(() => null);
      if (m) {
        html = renderMod.materialCardHtml(m);
        if (d.materialRole === 'child') {
          html += `<div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:10px">↑ 本题与同组题目共享这篇材料</div>`;
        }
      }
    }
    slots.forEach((x) => { x.innerHTML = html; });
  }

  /**
   * 右侧唯一显示面：画出来的就是入库后的题面，字上直接点就能改。
   * 不再有「可改文字 / 入库预览」两份副本——改完失焦或采用，这一面立刻重画成入库样子。
   */
  function paintPreview() {
    const pv = el.querySelector('[data-preview]');
    if (!pv) return;
    const d = state.list[state.idx];
    const zh = d?.subject === 'chinese';
    const en = d?.subject === 'english';   // P0-③：英语也有两栏选项、分条答案、范文折叠
    const b = blocks();
    const opts = b.optionsText.split('\n').map((x) => x.trim()).filter(Boolean);
    const tables = (d?.tables ?? [])
      .map((tb) => renderMod.tableHtml(tb.rows, { spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows, colWidths: tb.colWidths, cellStyles: tb.cellStyles })).join('');
    const fc = state.fc ?? { stem: 100, options: 100, answer: 100, reasons: {} };
    const lowLine = fc.thresholds?.low ?? T.review.lowConfidence;
    const highLine = fc.thresholds?.high ?? T.review.highConfidence;
    const low = (n) => (n < lowLine ? ' field-low' : n < highLine ? ' field-mid' : '');
    // 重绘时保留已经填好的材料题卡片，不去重复拉取。
    const matHtml = pv.querySelector('[data-mat-pv]')?.innerHTML ?? '';
    const answerHtml = b.answer
      ? (zh ? renderMod.chineseAnswerHtml(b.answer, { subject: 'chinese' }) : en ? renderMod.englishAnswerHtml(b.answer) : renderMod.mathStr(b.answer))
      : '<span style="color:var(--ink-3)">（还没答案，点这里填）</span>';
    const solutionHtml = b.solution
      ? (zh ? renderMod.chineseSolutionHtml(b.solution, { subject: 'chinese' }) : en ? renderMod.englishSolutionHtml(b.solution) : renderMod.mathStr(b.solution))
      : '<span style="color:var(--ink-3)">（无解析，点这里补）</span>';
    pv.innerHTML = `
      <div data-mat-pv>${matHtml}</div>
      <div data-slot="stem" class="proof-field${low(fc.stem)}" style="font-size:var(--f-md);line-height:2;min-height:2.4em" title="点这里直接改题干；改完就是入库后的样子">
        ${b.stem.trim() ? `${markedText(b.stem)}${stemImageStrip(d)}` : '<span style="color:var(--ink-3)">（空题干，点这里补）</span>'}
      </div>
      ${tables ? `<div style="margin-top:8px"><div class="row" style="margin-bottom:4px"><b style="font-size:var(--f-sm)">表格</b><span class="spacer"></span><button class="btn btn-xs" data-table-edit>编辑表格</button></div>${tables}</div>` : ''}
      <div data-slot="optionsText" class="proof-field${low(fc.options)}" style="margin-top:6px;line-height:2" title="点这里直接改选项；改完就是入库后的样子">
        ${opts.length
          ? opts.map((o, i) => `<div>${markedText(o)}${imageStrip(d?.optionImages?.[i])}</div>`).join('')
          : '<span style="color:var(--ink-3);font-size:var(--f-sm)">（无选项，点这里加）</span>'}
      </div>
      <div data-slot="answer" class="proof-field${low(fc.answer)}" style="margin-top:10px;color:#067647" title="点这里直接改答案；改完就是入库后的样子"><b>答案：</b>${answerHtml}</div>
      <div data-slot="solution" class="proof-field" style="margin-top:8px;color:var(--ink-2);font-size:var(--f-sm)" title="点这里直接改解析；改完就是入库后的样子"><b>解析：</b>${solutionHtml}</div>
      ${variantHtml(d ?? {})}
      ${audioHtml(d?.audio ?? null)}
      ${orphanPictureSources(d).map(({ src, index }) => `<div style="margin:6px 0">${imageStrip([src])}<div class="row" style="gap:4px;margin-top:4px"><button class="btn" data-img-del="${index}" style="font-size:var(--f-xs)">删除此图</button><button class="btn" data-img-move="-1" data-img-idx="${index}" style="font-size:var(--f-xs)">移到上一题</button><button class="btn" data-img-move="1" data-img-idx="${index}" style="font-size:var(--f-xs)">移到下一题</button></div></div>`).join('')}
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:12px 0 0">点题面里的字直接改；失焦或点「采用」后，这一面立即按入库效果重排。采用只写草稿，入库仍要逐题确认。</p>`;

    pv.querySelectorAll('[data-slot]').forEach((node) => {
      node.addEventListener('mousedown', (e) => {
        if (e.target.closest('button, a, img, input, select, textarea')) return;
        e.preventDefault();                       // 别让上一个输入框抢焦点造成重复重画
        const active = document.activeElement;
        if (active?.tagName === 'TEXTAREA' && typeof active.__commit === 'function') active.__commit();
        const field = node.dataset.slot;
        const fresh = pv.querySelector(`[data-slot="${field}"]`) || node;
        startEdit(fresh);
      });
    });
    pv.querySelector('[data-table-edit]')?.addEventListener('click', openCurrentTableEditor);
    pv.querySelectorAll('[data-stem-img-del]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();                     // 别冒到 data-slot 的「点字编辑」
        const d = state.list[state.idx];
        if (!d) return;
        const idx = Number(btn.dataset.stemImgDel);
        const list = stemPictureSources(d);
        const removed = list[idx];
        if (!removed) return;
        const stemImages = list.filter((_, i) => i !== idx);
        // images 是超集：还挂在选项上就留着，否则一起清掉，免得它掉到孤儿图区又冒出来
        const usedElsewhere = normalizeImageSources(d.optionImages).flat().includes(removed);
        const images = usedElsewhere ? (d.images ?? []) : (d.images ?? []).filter((x) => x !== removed);
        await proof.update(d.id, { stemImages, images });
        toast('已从题干移除这张图');
        await load();
      });
    });
  }


  /* ---------- 批量快速过 ---------- */
  function paintBulk() {
    const main = el.querySelector('[data-main]');
    if (!state.list.length) {
      main.innerHTML = `<p style="color:var(--ink-3);margin:0">队列空了 🎉 没有待校对的草稿。</p>`;
      return;
    }

    const rows = state.list
      .map((d, i) => ({ d, i, issues: state.issues.get(d.id) ?? [] }))
      .filter((r) => (state.onlyFlagged ? r.issues.length : true));

    main.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <b>批量校对</b>
        <span class="badge">${state.list.length} 条待过</span>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          <input type="checkbox" data-only ${state.onlyFlagged ? 'checked' : ''}> 只看有问题的
        </label>
        <span class="spacer"></span>
        <span style="color:var(--ink-3);font-size:var(--f-xs)">填答案 → 点 ✓；不要的点 ✗</span>
      </div>
      <table>
        <thead><tr>
          <th style="width:38px">#</th>
          <th style="width:120px">自动检查</th>
          <th>题干</th>
          <th style="width:78px">答案</th>
          <th style="width:64px">分值</th>
          <th style="width:96px">操作</th>
        </tr></thead>
        <tbody>
        ${rows.length ? rows.map(({ d, i, issues }) => `<tr data-row="${i}">
          <td class="mono">${esc(String(d.no || i + 1))}</td>
          <td>${issues.length
            ? `<span class="badge warn" title="${esc(issues.map((x) => x.msg).join('；'))}">${issues.length} 处可疑</span>`
            : '<span class="badge ok">✓ 没发现</span>'}</td>
          <td>
            <div style="max-height:4.6em;overflow:hidden">${renderMod.mathStr(d.stem)}</div>
            <div style="color:var(--ink-3);font-size:var(--f-xs);margin-top:2px">
              ${typeLabel(d.subject, d.type)}${d.options.length ? ` · ${d.options.length} 选项` : ''}${(d.images ?? []).length ? ` · 图 ${(d.images ?? []).length}` : ''}
            </div>
            ${issues.length ? `<div style="color:#8a6100;font-size:var(--f-xs);margin-top:2px">${esc(issues[0].msg)}${issues.length > 1 ? ` 等 ${issues.length} 处` : ''}</div>` : ''}
          </td>
          <td><input data-ans="${i}" value="${esc(d.answer)}" placeholder="填答案" style="width:100%;padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:var(--f-sm)"></td>
          <td><input data-score="${i}" value="${d.score ?? 5}" style="width:100%;padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:var(--f-sm)"></td>
          <td class="row" style="gap:4px">
            <button class="btn btn-primary" data-ok="${i}" style="padding:4px 10px">✓</button>
            <button class="btn" data-skip="${i}" style="padding:4px 10px">✗</button>
          </td>
        </tr>`).join('') : '<tr><td colspan="6" style="color:var(--ink-3)">没有"有问题的"了，剩下的都干净。</td></tr>'}
        </tbody>
      </table>`;

    main.querySelector('[data-only]').addEventListener('change', (e) => {
      state.onlyFlagged = e.target.checked;
      paintBulk();
    });

    const rowOf = (i) => main.querySelector(`tr[data-row="${i}"]`);

    main.querySelectorAll('[data-ok]').forEach((btn) => btn.addEventListener('click', async () => {
      const i = Number(btn.dataset.ok);
      const d = state.list[i];
      const tr = rowOf(i);
      const patch = {
        answer: tr.querySelector(`[data-ans="${i}"]`).value.trim(),
        score: Number(tr.querySelector(`[data-score="${i}"]`).value) || 5,
      };
      try {
        await proof.update(d.id, patch);
        const res = await approveBulkWithGate(d, patch);
        if (!res) { tr.style.background = '#fef3f2'; return; }
        tr.style.background = '#ecfdf3';
        state.list.splice(i, 1);
        paintBulk();
        if (res.check?.level === 'duplicate') toast(`第 ${i + 1} 条入库：和已有题几乎一样`, 3500);
      } catch (err) {
        tr.style.background = '#fef3f2';
        toastError(err);
      }
    }));

    main.querySelectorAll('[data-skip]').forEach((btn) => btn.addEventListener('click', async () => {
      const i = Number(btn.dataset.skip);
      await proof.reject(state.list[i].id, '批量跳过');
      state.list.splice(i, 1);
      paintBulk();
    }));
  }

  // 校对快捷键：J/K 上下题，Ctrl+Enter 确认并下一题。
  // 输入框里的 Ctrl+Enter 由字段编辑器自己转发（见 startEdit），这里不抢。
  if (keyHandler) window.removeEventListener('keydown', keyHandler);
  const onKey = (e) => {
    if (!el.isConnected) { window.removeEventListener('keydown', onKey); if (keyHandler === onKey) keyHandler = null; return; }
    if (state.bulk) return;
    const t = e.target;
    if (t && (t.closest?.('input, textarea, select, [contenteditable="true"]'))) return;
    if (document.querySelector('.modal, dialog[open], [role="dialog"]')) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      el.querySelector('[data-approve]')?.click();
      return;
    }
    if (!state.list.length) return;
    const key = String(e.key || '').toLowerCase();
    if (key === 'j' || e.key === 'ArrowDown') {
      if (state.idx >= state.list.length - 1) return;
      e.preventDefault(); state.idx += 1; paint();
    } else if (key === 'k' || e.key === 'ArrowUp') {
      if (state.idx <= 0) return;
      e.preventDefault(); state.idx -= 1; paint();
    } else if (key === 'f') {
      // F 标疑：复用按钮自己的处理，避免两套逻辑（原因码、留痕）走偏。
      e.preventDefault();
      el.querySelector('[data-mark]')?.click();
    } else if (key === 'o') {
      // O 看原页：按钮是异步挂载的，没有原页凭证时不出现，点了也没反应。
      e.preventDefault();
      const btn = el.querySelector('[data-sourcePage]');
      if (btn) btn.click();
      else toast('这道题没有原页凭证（Word/粘贴题没有页面图）', 3200);
    }
    // Esc：编辑框自己的 keydown 已处理取消；这里只兜底关闭我们自己的弹层，
    // 且不放行 A 键批量通过 / Enter 直接入库——闸门只能显式点「确认」。
  };
  keyHandler = onKey;
  window.addEventListener('keydown', onKey, { signal: uiSignal });

  await load();
}
