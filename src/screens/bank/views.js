// 题库页的纯渲染片段（只拼 HTML，不绑事件、不碰状态）
// 从 bank.js 里抽出来的原因：那个文件 900 行，找东西太费劲。
import * as renderMod from '../../modules/render/index.js';
import { esc, clipStem } from '../../ui/util.js';
import { typeLabel, subjectLabel, displaySubject } from '../../modules/subject/index.js';
import { examTypeLabel } from '../../modules/bank/exam-meta.js';

export const TYPES = { choice: '单选', multi: '多选', judge: '判断', fill: '填空', solve: '解答' };
export const DIFF = { easy: '易', medium: '中', hard: '难' };
export const typeOf = (q) => TYPES[q.type] ?? typeLabel(q?.subject, q?.type);

/**
 * 学科角标：只在「全部科目」混排时显示；单科视图已经有高亮按钮，不再重复标。
 * 未分类带原判定值（如「未分类（物理）」），不把机器没认准的题冒充一门课。
 */
export function subjectTagHtml(q, show = false) {
  if (!show) return '';
  const s = displaySubject(q?.subject);
  const label = subjectLabel(q?.subject, q?.subjectRaw);
  return `<span class="badge subj-tag subj-${s}" title="${esc(label)}">${esc(label)}</span>`;
}

/**
 * 来源锚点：题库里点一下就能回原卷那一块。
 * 只有真的带 sourceCrop/原卷凭证才显示，老题不硬造。
 */
export function sourceAnchorHtml(q = {}) {
  if (!q.sourceCrop && !q.sourceDocId) return '';
  const file = String(q.sourceFileName || q.source_file || q.sourceDocId || '原卷');
  const page = Number(q.sourceCropPage ?? q.page) || null;
  const bbox = Array.isArray(q.bbox) ? q.bbox.map((n) => Math.round(Number(n) || 0)).join(',') : '';
  return `<span class="badge ok" title="原页切图已挂，点题目预览里的「看原卷这块」可回原文">原卷切片</span>`
    + `<span class="badge">${esc(file)}</span>`
    + (page ? `<span class="badge">第 ${page} 页</span>` : '')
    + (bbox ? `<span class="badge" title="原页坐标 [x1,y1,x2,y2]">${esc(bbox)}</span>` : '');
}

/** 题干 + 选项 + 表格 + 题图（列表页用，带缩略图） */
export function stemCellHtml(q) {
  const crop = q.sourceCrop
    ? `<img class="q-img source-crop" src="${esc(q.sourceCrop)}" alt="原卷切图" loading="lazy" style="height:72px;max-width:180px;object-fit:contain;border:1px solid var(--line);border-radius:6px;background:#fff">`
    : '';
  const stemLine = q.sourceCrop
    ? `<div style="font-size:var(--f-xs);color:var(--ink-3);margin-top:6px">文字轨（搜索 / 组卷 / 判分用）：${renderMod.mathStr(q.stem)}</div>`
    : `<div>${renderMod.mathStr(q.stem)}</div>`;
  return `
    ${crop}${stemLine}
    ${(q.options ?? []).length ? `<div class="q-options" style="margin-top:6px;color:var(--ink-2);font-size:var(--f-sm)">${(q.options ?? []).map((o) => `<span style="white-space:nowrap">${renderMod.mathStr(o)}</span>`).join('')}</div>` : ''}
    ${(q.tables ?? []).map((tb) => renderMod.tableHtml(tb.rows, { spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows })).join('')}
    ${(q.images ?? []).length ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">${(q.images ?? []).map((src) => `<img src="${esc(src)}" alt="题图" loading="lazy" style="height:56px;max-width:120px;object-fit:contain;border:1px solid var(--line);border-radius:6px;background:#fff">`).join('')}</div>` : ''}
  `;
}

/**
 * 预览弹窗的 HTML（事件由调用方绑）
 * @param {object} q 题目
 * @param {{mine:boolean, answer:string, solution:string, inCart:boolean}} opt
 */
export function previewModalHtml(q, { mine, answer, solution, inCart, isFav = false }) {
  const T = typeOf(q);
  const D = DIFF[q.difficulty] ?? q.difficulty;
  const zh = q?.subject === 'chinese';
  return `
    <div class="modal" role="dialog" aria-modal="true">
      <div class="modal-head">
        <b>题目预览</b>
        <span class="badge">${T}</span>
        <span class="badge">${D}</span>
        <span class="badge ${mine ? '' : 'warn'}">${mine ? '我的题' : '公共题库（别人的题）'}</span>
        ${q.source ? `<span class="badge">${esc(q.source)}</span>` : ''}
        ${q.grade ? `<span class="badge">${esc(q.grade)}</span>` : ''}
        ${q.examType ? `<span class="badge">${esc(examTypeLabel(q.examType))}</span>` : ''}
        ${q.year ? `<span class="badge">${esc(q.year)}</span>` : ''}
        ${q.region ? `<span class="badge">${esc(q.region)}</span>` : ''}
        ${answer ? '<span class="badge ok">有答案</span>' : '<span class="badge warn">无答案</span>'}
        <span class="spacer"></span>
        <button class="btn" data-close>关闭</button>
      </div>
      <div class="modal-body">
        <div data-material></div>
        <div data-qblock style="cursor:pointer" title="点一下显示答案/解析，再点一下收起">
          ${q.sourceCrop ? `<img class="q-img source-crop" src="${esc(q.sourceCrop)}" alt="原卷切图" style="max-width:100%;max-height:52vh;margin:0 auto 10px;display:block;border:1px solid var(--line);border-radius:8px;background:#fff">` : ''}
          <div class="stem" ${q.sourceCrop ? 'style="font-size:var(--f-xs);color:var(--ink-3)"' : ''}>${q.sourceCrop ? '文字轨（搜索 / 组卷 / 判分用）：' : ''}${renderMod.mathStr(q.stem)}</div>
          ${(q.tables ?? []).map((tb) => renderMod.tableHtml(tb.rows, { spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows })).join('')}
          ${(q.options ?? []).length ? (
            zh && q.options.length === 4 && q.options.every((o) => String(o).replace(/^[A-H]\s*[.．、:：)）]\s*/, '').length <= 30)
              ? `<div class="opts-2col" style="margin-top:10px">${q.options.map((o) => `<div>${renderMod.mathStr(o)}</div>`).join('')}</div>`
              : `<div style="margin-top:10px">${q.options.map((o) => `<span class="opt">${renderMod.mathStr(o)}</span>`).join('')}</div>`)
            : ''}
          ${(q.images ?? []).map((src) => `<img class="q-img" src="${esc(src)}" alt="题图" loading="lazy">`).join('')}
          <div style="margin-top:10px;color:var(--ink-3);font-size:var(--f-xs)" data-qhint>点一下这里 → 显示答案</div>
        </div>
        <div data-ablock hidden>
          ${answer ? `<div class="answer"><b>答案：</b>${zh ? renderMod.chineseAnswerHtml(answer, { subject: 'chinese' }) : renderMod.mathStr(answer)}</div>` : '<div style="margin-top:10px;color:var(--ink-3);font-size:var(--f-sm)">（这道题还没有答案）</div>'}
          ${solution ? `<div style="margin-top:10px;color:var(--ink-2);font-size:var(--f-sm)"><b>解析：</b>${zh ? renderMod.chineseSolutionHtml(solution, { subject: 'chinese' }) : renderMod.mathStr(solution)}</div>` : ''}
        </div>
        <div class="meta">
          ${sourceAnchorHtml(q)}
          ${(q.tags ?? []).map((t) => `<span class="badge">${esc(t)}</span>`).join('')}
          ${q.visibility === 'school' ? '<span class="badge ok">已共享到公共题库</span>' : ''}
          <button class="btn" data-copy-id style="font-size:var(--f-xs);padding:2px 8px" title="复制内部编号（报问题时用）">复制编号</button>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn ${inCart ? '' : 'btn-primary'}" data-to-cart>${inCart ? '✓ 已在试题篮 · 点此移出' : '+ 加入试题篮'}</button>
        <button class="btn" data-fav>${isFav ? '取消收藏' : '收藏'}</button>
        <button class="btn" data-toboard>去黑板讲这题</button>
        ${q.sourceDocId ? '<button class="btn" data-source-page title="打开这道题的原卷页，和切图/文字当场核对">看原卷这块</button>' : ''}
        ${mine ? '<button class="btn" data-edit-here>编辑</button>' : '<button class="btn" data-copy-here>复制并编辑</button><button class="btn" data-feedback-here>反馈这题</button>'}
        ${mine ? '' : '<span style="color:var(--ink-3);font-size:var(--f-xs)">别人的题：原题只读</span>'}
        <span class="spacer"></span>
        <button class="btn" data-close>关闭</button>
      </div>
    </div>`;
}

export { clipStem };
