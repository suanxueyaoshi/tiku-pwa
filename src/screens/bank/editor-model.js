// 题库编辑抽屉 → 入库对象的组装（从 bank.js 抽出来，控制主文件行数）
import { chapterFields } from './chapter-wire.js';
import { UNCLASSIFIED_SUBJECT } from '../../modules/subject/index.js';
import { scoringRuleFor } from '../../modules/practice/scoring-rules.js';

/**
 * 答案框里的「一空多答案」：一行一个空，同一空的多种写法用 | 分隔。
 * 和 variants.js / scoring-rules.js 的约定一致：answer 单值字段恒等于主答案，
 * 多写法写进 answers[] 变体，判分和导出都不用改。
 */
export function answersFromEditor(answerText = '') {
  const lines = String(answerText ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (!lines.length) return { answer: '', answers: [], blanks: 0 };
  const entries = lines.map((line, i) => {
    const values = line.split(/[|｜]/).map((x) => x.trim()).filter(Boolean);
    return { value: values[0] ?? '', alts: values.slice(1), primary: i === 0 };
  });
  const answers = [];
  for (const ent of entries) {
    // answers[].value 用「或」拼全，和 practice.acceptedAnswers 的分隔约定一致，
    // 判分引擎（gradeFill 读 parts[0].answer）能直接拆出所有可接受写法。
    const full = [ent.value, ...ent.alts].filter(Boolean).join('或');
    if (ent.value) answers.push({ value: full, primary: ent.primary, source: 'manual', note: '' });
  }
  return { answer: entries[0]?.value ?? '', answerFull: entries.map((ent) => [ent.value, ...ent.alts].filter(Boolean).join('或')).join('\n'), answers, blanks: lines.length };
}

export function collectQuestion(editing, chapters) {
  const e = editing ?? {};
  const variant = answersFromEditor(e.answer ?? '');
  // 空数：老师显式填的优先；否则用答案行数（>1 即多空）。单空不写 blanks，保持老题形状。
  const explicitBlanks = Number(e.blanks);
  const blankCount = Number.isFinite(explicitBlanks) && explicitBlanks > 0
    ? Math.min(12, Math.floor(explicitBlanks))
    : (variant.blanks > 1 ? variant.blanks : 0);
  const draft = {
    ...chapterFields(e, chapters),
    id: e.id,
    type: e.type,
    stem: e.stem,
    answer: variant.answer,
    answers: variant.answers,
    // parts[0].answer 供 gradeFill 读：同一空的多种写法用「或」拼全，多空仍一行一个空
    parts: [{ no: '', stem: '', answer: variant.answerFull || variant.answer, solution: e.solution ?? '', score: Number(e.score) || 5 }],
    options: String(e.optionsText ?? '').split('\n').map((x) => x.trim()).filter(Boolean),
    images: e.images ?? [],
    difficulty: e.difficulty,
    tags: String(e.tags ?? '').split(/[,，]/).map((x) => x.trim()).filter(Boolean),
    // P0：没选科目就诚实标未分类，别悄悄塞数学（写入路径）
    subject: e.subject ?? UNCLASSIFIED_SUBJECT,
    grade: e.grade ?? '',
    conceptIds: e.conceptIds ?? [],
    source: e.source ?? '',
    // 真题三标签（2026-11-17）
    year: String(e.year ?? '').trim(),
    examType: e.examType ?? '',
    region: String(e.region ?? '').trim(),
    visibility: e.visibility ?? 'private',
  };
  if (blankCount > 0) draft.blanks = blankCount;
  // 判分规则随题入库（组卷/练习/讲评直接读，不再各自猜口径）
  draft.scoring = scoringRuleFor(draft, { score: Number(e.score) || 5 });
  return draft;
}
