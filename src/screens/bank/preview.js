// 题库预览弹窗：从 bank.js 抽出来，顺便接「去黑板讲这题」
import * as data from '../../modules/data/index.js';
import * as bank from '../../modules/bank/index.js';
import * as renderMod from '../../modules/render/index.js';
import { openOnBoard } from '../../modules/board/lecture.js';
import { toast, goScreen } from '../../modules/shell/index.js';
import { askPrompt } from '../../ui/ask.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { previewModalHtml } from './views.js';
import { openSourcePage } from '../proof/source-page.js';

async function materialBlock(q) {
  if (!q.materialId) return '';
  const m = await data.get('material', q.materialId).catch(() => null);
  if (!m || (!m.body && !(m.tables ?? []).length)) return '';
  // 语文材料卡（2026-11-09 标准 E）：诗文默认展开、长文折叠、译文独立折叠、表格原样
  if (m.subKind) return renderMod.materialCardHtml(m);
  return `<div style="padding:10px 12px;background:var(--line-soft);border-radius:10px;margin-bottom:10px;font-size:var(--f-sm);line-height:1.9">
    <div style="color:var(--ink-3);font-size:var(--f-xs);margin-bottom:4px">${esc(m.title || '阅读材料')}</div>
    ${renderMod.mathStr(m.body)}
  </div>`;
}

/** 一键把题送到黑板；返回黑板 id（取消时 null） */
export async function launchQuestionToBoard(q) {
  const material = q.materialId ? await data.get('material', q.materialId).catch(() => null) : null;
  const r = await openOnBoard({
    question: q,
    material,
    context: { source: 'bank', questionId: q.id, title: q.no ? `第 ${q.no} 题` : '题目' },
  });
  if (r?.boardId) await goScreen('board');
  return r;
}

/**
 * 打开预览弹窗。
 * @param {{q:object, cartIds:string[], mine:boolean, modal:Function, refresh:Function, onEdit:Function}} ctx
 */
export function openPreview({ q, cartIds, mine, modal, refresh, onEdit, isFav = false, onFav }) {
  const answer = q.parts?.[0]?.answer ?? '';
  const solution = q.parts?.[0]?.solution ?? '';
  const { root, close } = modal(previewModalHtml(q, { mine, answer, solution, inCart: cartIds.includes(q.id), isFav }), () => refresh());

  root.querySelector('[data-qblock]')?.addEventListener('click', () => {
    const ab = root.querySelector('[data-ablock]');
    const hint = root.querySelector('[data-qhint]');
    if (!ab) return;
    const show = ab.hasAttribute('hidden');
    if (show) ab.removeAttribute('hidden'); else ab.setAttribute('hidden', '');
    if (hint) hint.textContent = show ? '点一下这里 → 收起答案' : '点一下这里 → 显示答案';
  });

  root.querySelector('[data-source-page]')?.addEventListener('click', async () => {
    const ok = await openSourcePage(q);
    if (!ok) toast('没有可用的原卷页：Word 导入没有页面图，PDF/图片导入才有');
  });

  root.querySelector('[data-copy-id]')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(q.id); toast('编号已复制'); }
    catch { toast('复制失败，编号是：' + q.id); }
  });

  materialBlock(q).then((html) => {
    const slot = root.querySelector('[data-material]');
    if (slot) slot.innerHTML = html;
  });

  // 动态演示已从看题弹窗移除，改到「设置 → 备课工具 → 动态演示」单独入口。

  root.querySelector('[data-toboard]')?.addEventListener('click', async () => {
    close();
    try { await launchQuestionToBoard(q); }
    catch (err) { toast(humanError(err, '上黑板失败'), 5000); }
  });

  root.querySelector('[data-to-cart]')?.addEventListener('click', async () => {
    const inCart = cartIds.includes(q.id);
    if (inCart) {
      await bank.cartRemove(q.id);
      toast('已移出试题篮');
    } else {
      const r = await bank.cartAdd(q.id);
      toast(r.count === bank.CART_SOFT_LIMIT ? `试题篮已攒到 ${r.count} 题，差不多可以组卷了` : '已加入试题篮');
    }
    close();
    await refresh();
  });

  root.querySelector('[data-fav]')?.addEventListener('click', async () => {
    await onFav?.(q);
    close();
    await refresh();
  });

  root.querySelector('[data-copy-here]')?.addEventListener('click', async () => {
    try {
      const c = await bank.copyQuestion(q.id);
      close();
      toast('已复制到我的题库');
      onEdit?.(c);
    } catch (e) { toast(humanError(e, '复制失败')); }
  });
  root.querySelector('[data-feedback-here]')?.addEventListener('click', async () => {
    const note = await askPrompt('反馈这道题（问题/更好版本题号）', '');
    if (note === null) return;
    try { await bank.submitFeedback(q.id, { note }); toast('已反馈'); }
    catch (e) { toast(humanError(e, '反馈失败')); }
  });
  root.querySelector('[data-edit-here]')?.addEventListener('click', () => {
    close();
    onEdit?.();
  });
}
