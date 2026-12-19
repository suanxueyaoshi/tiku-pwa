// 把一道题送上黑板：底图只有题目，答案/解析由黑板页单独显示。
// 题目先栅格化成图片底图（和笔迹同一张画布、导出自动带题），失败才退回 DOM 底图。
// 进讲题默认干净：旧板书仍在归档里，但不再自动铺回来——要才用「调出旧板书」按钮。
import * as board from './index.js';
import * as notes from './notes.js';
import * as renderMod from '../render/index.js';
import { rasterizeQuestionCard } from './card-raster.js';
import { esc } from '../../ui/util.js';

/** 题目卡 HTML。注意：绝对不放答案/解析。 */
export function questionCardHtml(q, { material = null, width = 1100 } = {}) {
  const parts = [`<div style="box-sizing:border-box;width:${width}px;padding:30px 34px;background:#fff;color:#111;font-family:'Microsoft YaHei',system-ui,sans-serif;font-size:24px;line-height:1.95">`];
  if (material?.body) {
    parts.push('<div style="background:#f5f6f8;border-radius:12px;padding:16px 20px;margin-bottom:20px;font-size:21px;line-height:1.9">');
    if (material.title) parts.push(`<div style="font-size:16px;color:#667085;margin-bottom:6px">${esc(material.title)}</div>`);
    parts.push(renderMod.mathStr(material.body), '</div>');
  }
  // q-no 这个类名给讲课模式用：投屏时题号放大一档，学生一眼看清讲到哪题。
  if (q?.no) parts.push(`<div class="q-no" style="font-size:15px;color:#667085;margin-bottom:6px">第 ${esc(q.no)} 题</div>`);
  parts.push(`<div>${renderMod.mathStr(q?.stem ?? '')}</div>`);
  for (const tb of q?.tables ?? []) parts.push(renderMod.tableHtml(tb.rows, { spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows }));
  for (const src of q?.images ?? []) parts.push(`<img src="${esc(src)}" alt="题图" style="display:block;max-width:100%;max-height:420px;margin:12px 0;border:1px solid #e5e7eb;border-radius:8px">`);
  if ((q?.options ?? []).length) {
    parts.push('<div style="margin-top:14px;display:grid;gap:4px">');
    for (const o of q.options) parts.push(`<div>${renderMod.mathStr(o)}</div>`);
    parts.push('</div>');
  }
  parts.push('</div>');
  return parts.join('');
}

/**
 * 打开/复用一块黑板，把题铺成底图（优先图片底图，失败退回 DOM 底图）。
 *
 * 上一题的板书会先归档，不会丢；但新题默认是一块干净的黑板——旧板书
 * 要老师自己点「调出旧板书」才回来，避免上次那堆乱线一进来就压在题上。
 * 参数 ask 仅为兼容旧调用保留。
 * @returns {Promise<{boardId:string, created:boolean, restored:number}>}
 */
export async function openOnBoard({ question, material = null, context = {}, ask = true } = {}) {
  void ask;
  if (!question?.id) throw new Error('题目不存在');
  const rows = await board.list().catch(() => []);
  // 优先接着「正在讲题」的那块黑板，多块黑板时才不会串到别的题上
  let boardId = rows.find((b) => b.context?.questionId)?.id ?? rows[0]?.id ?? '';
  let created = false;
  if (!boardId) {
    boardId = (await board.create({ title: '板书' })).id;
    created = true;
  }

  const nextCtx = {
    source: context.source ?? 'bank',
    questionId: question.id,
    paperId: context.paperId ?? null,
    index: context.index ?? null,
    title: context.title ?? '',
  };

  // 归档旧题：黑板上还挂着别的题，就把它的笔迹先存好，别等 600ms 防抖。
  const current = await board.get(boardId).catch(() => null);
  if (current?.context?.questionId && current.context.questionId !== nextCtx.questionId) {
    await notes.saveNote({ ...current.context, strokes: current.strokes ?? [] }).catch(() => {});
  }

  // 新题默认干净：旧板书留在归档里，不再自动铺回来（老师点「调出旧板书」才恢复）。
  const card = questionCardHtml(question, { material });
  const raster = await rasterizeQuestionCard(card, { width: 1100, height: 1400, name: context.title || '题目' });
  if (raster) {
    // A：题目成图片底图，和笔迹同一套坐标；导出 svg 自动带题。
    await board.setBackground(boardId, raster);
    await board.clearBackgroundHtml(boardId).catch(() => {});
  } else {
    // 降级：栅格化不可用（老浏览器/样式读不到）时保持原来的 DOM 底图，不白屏。
    await board.setBackgroundHtml(boardId, {
      html: card, width: 1100, height: 1400, name: context.title || '题目',
    });
  }
  await board.replaceStrokes(boardId, []);
  await board.setView(boardId, { x: 24, y: 24, scale: 1 });
  await board.setContext(boardId, nextCtx);
  return { boardId, created, restored: 0 };
}
