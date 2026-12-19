// 题库页的章节接线：把 HTML/事件从 bank.js 抽出来，避免主文件继续变长
import * as chapter from '../../modules/bank/chapter.js';
import { chapterOptionsHtml, openChapterManager } from './chapter-ui.js';
import { esc } from '../../ui/util.js';

export function loadChapters() {
  return chapter.list().catch(() => []);
}

export function fillChapterSelect(el, chapters, current) {
  const sel = el.querySelector('[data-chapter-select]');
  if (sel) sel.innerHTML = chapterOptionsHtml(chapters, current, { placeholder: '全部章节' });
}

export function chapterEditorField(d, chapters) {
  return `<label>
    <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">教材章节（按教学进度找题；选到章 = 整章）</div>
    <select data-e="chapterPath" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
      ${chapterOptionsHtml(chapters, d.chapterPath ?? '', { placeholder: '（未挂章节）' })}
    </select>
  </label>`;
}

export function chapterFields(editing, chapters) {
  const chapterPath = String(editing?.chapterPath ?? '');
  return {
    chapterPath,
    chapterId: (chapters ?? []).find((c) => c.path === chapterPath)?.id ?? '',
  };
}

export function chapterBadge(q) {
  const p = String(q?.chapterPath ?? '');
  if (!p) return '';
  const label = p.split(' / ').slice(-1)[0];
  return `<span class="badge" title="${esc(p)}">${esc(label)}</span>`;
}

export function wireChapterManager(el, onReload) {
  el.querySelector('[data-chapter-manage]')?.addEventListener('click', async () => {
    await openChapterManager();
    await onReload();
  });
}
