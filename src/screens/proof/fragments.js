// 校对页纯 HTML 片段与入库对象组装（从 proof.js 拆出）
import { typeCounts } from '../../modules/proof/nav.js';
import { esc } from '../../ui/util.js';
import { UNCLASSIFIED_SUBJECT } from '../../modules/subject/index.js';

/** 题型统计：点一下只看这个题型，再点一下取消 */
export function renderTypeStats({ host, all, typeFilter, onPick }) {
  if (!host) return;
  const t = typeCounts(all ?? []);
  const button = (type, label, count) => {
    const active = type ? typeFilter === type : !typeFilter;
    return `<button class="btn btn-xs ${active ? 'btn-primary' : ''}" data-type-filter="${esc(type)}">${esc(label)} ${count}</button>`;
  };
  host.innerHTML = button('', '全部', t.total) + t.rows.map((r) => button(r.type, r.label, r.count)).join('');
  host.querySelectorAll('[data-type-filter]').forEach((btn) => {
    btn.addEventListener('click', () => onPick(btn.dataset.typeFilter));
  });
}

/** 入库 patch 组装（从编辑控件里取值） */
export function collectDraft({ main, blocks, cur = {}, chapters = [] }) {
  const chapterPath = main.querySelector('[data-meta="chapterPath"]')?.value ?? '';
  // P0：逐题改学科。改成了正式科目就清掉原判定值；没有控件时（批量快速过）完全不动。
  const subjectEl = main.querySelector('[data-meta="subject"]');
  const subject = subjectEl?.value ?? cur.subject ?? '';
  return {
    ...(subjectEl && subject ? {
      subject,
      subjectRaw: subject === UNCLASSIFIED_SUBJECT ? (cur.subjectRaw ?? '') : '',
    } : {}),
    stem: blocks.stem,
    options: blocks.optionsText.split('\n').map((x) => x.trim()).filter(Boolean),
    answer: blocks.answer,
    solution: blocks.solution,
    type: main.querySelector('[data-meta="type"]').value,
    difficulty: main.querySelector('[data-meta="difficulty"]').value,
    score: Number(main.querySelector('[data-meta="score"]').value) || 5,
    grade: main.querySelector('[data-meta="grade"]')?.value ?? '',
    source: main.querySelector('[data-meta="source"]')?.value ?? '',
    // 真题三标签（2026-11-17）
    year: main.querySelector('[data-meta="year"]')?.value ?? '',
    examType: main.querySelector('[data-meta="examType"]')?.value ?? '',
    region: main.querySelector('[data-meta="region"]')?.value ?? '',
    chapterPath,
    chapterId: chapters.find((c) => c.path === chapterPath)?.id ?? '',
  };
}
