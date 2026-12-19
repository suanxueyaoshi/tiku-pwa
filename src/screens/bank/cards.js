// 题库卡片视图：与表格共用同一批数据和操作
import { esc } from '../../ui/util.js';
import { stemCellHtml, subjectTagHtml, TYPES, DIFF } from './views.js';
import { chapterBadge } from './chapter-wire.js';
import { examTypeLabel } from '../../modules/bank/exam-meta.js';

/** 真题三标签角标（年份/春夏考/地区），列表与预览共用同一口径。 */
export function examMetaBadges(r = {}) {
  const bits = [];
  if (r.examType) bits.push(`<span class="badge">${esc(examTypeLabel(r.examType))}</span>`);
  if (r.year) bits.push(`<span class="badge">${esc(r.year)}</span>`);
  if (r.region) bits.push(`<span class="badge">${esc(r.region)}</span>`);
  return bits;
}

export function metaLineHtml(r, ctx = {}) {
  const { userId, conceptNames = new Map(), ownerNames = new Map() } = ctx;
  const bits = [];
  bits.push(r.ownerId === userId
    ? `<span class="badge">我的${r.visibility === 'school' ? ' · 已共享' : ''}</span>`
    : `<span class="badge">由 ${esc(ownerNames.get(r.ownerId) || '其他老师')} 共享</span>`);
  if (r.stage === 'retired') bits.push('<span class="badge">已停用</span>');
  if (r.chapterPath) bits.push(chapterBadge(r));
  const cid = (r.conceptIds ?? [])[0];
  if (cid && conceptNames.get(cid)) bits.push(`<span class="badge">${esc(conceptNames.get(cid))}</span>`);
  if (r.grade) bits.push(`<span class="badge">${esc(r.grade)}</span>`);
  if (r.source) bits.push(`<span class="badge">${esc(r.source)}</span>`);
  if (r.sourceCrop) bits.push('<span class="badge ok">原卷切片</span>');
  bits.push(...examMetaBadges(r));
  bits.push(r.parts?.[0]?.answer
    ? '<span class="badge ok">有答案</span>'
    : '<span class="badge warn">无答案</span>');
  const shown = bits.slice(0, 6);
  if (bits.length > 6) shown.push(`<span class="badge">+${bits.length - 6}</span>`);
  return `<div class="row" style="gap:4px;margin-top:5px;flex-wrap:wrap">${shown.join('')}</div>`;
}

export function cardHtml(r, ctx = {}) {
  const { userId, cartIds = [], favIds = [], conceptNames = new Map(), ownerNames = new Map(), showSubject = false } = ctx;
  const bits = [];
  bits.push(r.ownerId === userId
    ? `<span class="badge">我的${r.visibility === 'school' ? ' · 已共享' : ''}</span>`
    : `<span class="badge">由 ${esc(ownerNames.get(r.ownerId) || '其他老师')} 共享</span>`);
  if (r.stage === 'retired') bits.push('<span class="badge">已停用</span>');
  if (r.chapterPath) bits.push(chapterBadge(r));
  const cid = (r.conceptIds ?? [])[0];
  if (cid && conceptNames.get(cid)) bits.push(`<span class="badge">${esc(conceptNames.get(cid))}</span>`);
  if (r.source) bits.push(`<span class="badge">${esc(r.source)}</span>`);
  if (r.sourceCrop) bits.push('<span class="badge ok">原卷切片</span>');
  bits.push(...examMetaBadges(r));
  bits.push(r.parts?.[0]?.answer
    ? '<span class="badge ok">有答案</span>'
    : '<span class="badge warn">无答案</span>');
  const shown = bits.slice(0, 6);

  return `<div class="card bank-card" data-card-id="${esc(r.id)}" data-drag-card data-from="bank" data-qid="${esc(r.id)}" data-stem="${esc(String(r.stem ?? '').slice(0, 60))}">
    <div class="row" style="gap:6px;margin-bottom:6px">
      <span class="bank-drag-handle" data-drag-handle title="按住拖到试题篮">⠿</span>
      <input type="checkbox" data-select="${esc(r.id)}">
      ${subjectTagHtml(r, showSubject)}
      <span class="badge">${TYPES[r.type] ?? r.type}</span>
      <span class="badge">${DIFF[r.difficulty] ?? r.difficulty}</span>
      <span class="spacer"></span>
      <button class="btn btn-xs" data-boardq="${esc(r.id)}">讲</button>
      <button class="btn btn-xs ${cartIds.includes(r.id) ? '' : 'btn-primary'}" data-add-cart="${esc(r.id)}" title="${cartIds.includes(r.id) ? '点一下移出试题篮' : '点一下加入试题篮'}">${cartIds.includes(r.id) ? '✓ 已在篮' : '+ 加入篮'}</button>
      ${r.ownerId !== userId ? `<button class="btn btn-xs" data-copy="${esc(r.id)}">复制</button><button class="btn btn-xs" data-feedback="${esc(r.id)}">反馈</button>` : ''}
      <button class="btn btn-xs" data-row-more>⋯</button>
    </div>
    <div data-preview="${esc(r.id)}" style="cursor:pointer;line-height:1.7">${stemCellHtml(r)}</div>
    <div class="row" style="gap:4px;margin-top:7px;flex-wrap:wrap">${shown.join('')}</div>
    <div data-row-menu hidden style="margin-top:8px;padding-top:8px;border-top:1px solid var(--line-soft);display:flex;gap:4px;flex-wrap:wrap">
      <button class="btn btn-xs" data-fav="${esc(r.id)}">${favIds.includes(r.id) ? '取消收藏' : '收藏'}</button>
      ${r.ownerId === userId ? `
        <button class="btn btn-xs" data-edit="${esc(r.id)}">编辑</button>
        <button class="btn btn-xs" data-retire="${esc(r.id)}" data-stage="${esc(r.stage ?? '')}">${r.stage === 'retired' ? '恢复使用' : '停用'}</button>
        <button class="btn btn-xs" data-share="${esc(r.id)}" data-vis="${r.visibility ?? 'private'}">${r.visibility === 'school' ? '取消共享' : '共享'}</button>
        <button class="btn btn-xs danger" data-del="${esc(r.id)}">删除</button>` : '<span style="color:var(--ink-3);font-size:var(--f-xs)">别人的题：只读</span>'}
    </div>
  </div>`;
}
