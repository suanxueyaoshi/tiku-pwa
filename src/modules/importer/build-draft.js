// 共用草稿构建：Word、PDF、粘贴、图片最终都走这里，避免每条路径各写一套字段。
import { autoWrapMath } from './mathify.js';
import { inferAll } from './meta.js';
import { confidenceOf } from './normalize.js';
import { buildProvenance } from './provenance.js';
import { withVariants } from './variants.js';
import { audioOf } from './audio.js';

export function buildDraft(q, {
  source = '',
  title = '',
  paperMeta = {},
  chapters = [],
  answerKey = null,
  extra = {},
  paper = null,     // 整卷导入时的卷提示 { key, title, size }：入库后据此归到试卷档案
} = {}) {
  const textForMeta = `${q.stem ?? ''} ${(q.options ?? []).join(' ')} ${q.group ?? ''} ${title ?? ''}`;
  const meta = inferAll(textForMeta, chapters);
  const grade = q.grade || meta.grade || paperMeta.grade || '';
  const examSource = q.source || meta.source || paperMeta.source || '';
  // P1-⑤：题卡若显式带了 answers[]/explanations[]，单值字段以「主答案」为准。
  // 没带变体的老草稿形状完全不变。
  const withVars = withVariants(q);
  // 原卷答案区夹过 Word 的 "##" 分隔（【答案】$\frac{1}{2}$##$0.5$ 是同一答案的两种写法），
  // 它只是排版噪声，留在题面上就是「答案：1/2 ##0.5」这种怪字符。
  // 连同 ## 后面那个重复公式一起去掉，只留主答案。
  const stripKeyNoise = (s) => String(s ?? '')
    .replace(/##\s*\$[^$]*\$/g, '')
    .replace(/#{2,}/g, '');
  const answer = stripKeyNoise(withVars.answer || answerKey?.answer || '');
  const solution = stripKeyNoise(withVars.solution || answerKey?.solution || answerKey?.analysis || '');
  // P1-④：溯源四字段（version / change_log / source_file / bbox），老数据给安全空值。
  const provenance = buildProvenance(q, { sourceFile: q.sourceFile ?? q.source_file ?? '' });
  const sourceRef = {
    sourceDocId: extra.sourceDocId || q.sourceDocId || q.source_file || '',
    page: q.page ?? null,
    pageEnd: q.pageEnd ?? q.page ?? null,
    bbox: Array.isArray(q.bbox) ? q.bbox.slice(0, 4) : null,
    sourceCrop: q.sourceCrop ?? '',
    present: Boolean(extra.sourceDocId || q.sourceDocId || q.sourceCrop),
  };
  // P1-⑦：听力音频链接，只在题卡真的带了才写，避免给所有草稿平添一个空字段
  const audio = audioOf(q);
  // R8（语文/英语禁数学化）：语文、英语题都不做 $ 包裹——英语学科字典也是
  // supportsLatex:false，且英语文本里常出现 $ 符号（美元价、变量占位），数学化包裹会破坏显示。
  // 数学及其它学科照旧。
  const zh = q.subject === 'chinese' || q.subject === 'english';
  const wrap = (s) => (zh ? String(s ?? '') : autoWrapMath(s));
  return {
    no: q.no ?? null,
    group: q.group ?? '',
    stem: wrap(q.stem ?? ''),
    options: (q.options ?? []).map(wrap),
    answer: wrap(answer),
    solution: wrap(solution),
    type: q.type ?? 'fill',
    difficulty: q.difficulty ?? 'medium',
    score: q.score ?? 5,
    confidence: q.confidence ?? confidenceOf(q),
    ...(Array.isArray(q.confidenceWhy) && q.confidenceWhy.length ? { confidenceWhy: [...q.confidenceWhy] } : {}),
    ...(q.formulaPending ? { formulaPending: true } : {}),
    ...(q.imagePending ? { imagePending: true } : {}),
    ...(q.figureConflict ? { figureConflict: true } : {}),
    ...(Array.isArray(q.figureConflictDetails) && q.figureConflictDetails.length ? { figureConflictDetails: q.figureConflictDetails.map((x) => ({ page: x.page ?? null, bbox: Array.isArray(x.bbox) ? x.bbox.slice(0, 4) : null, reason: String(x.reason ?? ''), candidateNos: [...(x.candidateNos ?? [])] })) } : {}),
    // 第 0 批：渲染回读失败数（0 不写，老草稿形状不变）；校对页据此标「公式渲染不出来」
    ...(q.mathFailed ? { mathFailed: q.mathFailed } : {}),
    tags: q.tags ?? (answerKey?.knowledge ? answerKey.knowledge.split(/[、,，]/).map((x) => x.trim()).filter(Boolean) : []),
    images: q.images ?? [],
    stemImages: q.stemImages ?? [],
    optionImages: q.optionImages ?? [],
    tables: q.tables ?? [],
    formulaImages: q.formulaImages ?? [],
    sourceText: q.sourceText ?? '',
    // 这道题实际拥有的全部文本（题干+选项+答案+解析+材料）。
    // 「文档原文」比对面板 2026-11-23 已下线，这个字段仍保留：双通道互校采用 B 时要同步写，
    // 切题不丢内容的回归（tools/lib/coverage-html.mjs）也靠它做判据。
    ownedText: q.ownedText ?? [q.stem, ...(q.options ?? [])].filter(Boolean).join('\n'),
    page: q.page ?? null,
    // 跨页题：一题的内容可能横跨两页（真题里三成以上是这样），
    // 只记首页会让「看原页」只给半道题——老师以为漏了，其实是没翻下一页。
    pageEnd: q.pageEnd ?? q.page ?? null,
    sourceRef,
    subject: q.subject ?? '',
    subjectRaw: q.subjectRaw ?? '',   // P0：未注册的原判定值（如 physics）保真留着，方便人工改科目
    // P1-④ 溯源 + P1-⑤ 答案变体（只在题卡显式带变体时才出现，不改变老草稿形状）
    ...provenance,
    ...(Array.isArray(withVars.answers) ? { answers: withVars.answers } : {}),
    ...(Array.isArray(withVars.explanations) ? { explanations: withVars.explanations } : {}),
    ...(audio ? { audio } : {}),
    // 整卷导入：把"这题属于哪份卷"带进草稿，入库时才落档案（草稿本身不建档）
    ...(paper && paper.key ? { paper } : {}),
    source: examSource || [source, title, q.group].filter(Boolean).join(' · '),
    grade,
    // 阶段 1：导入时从卷首推断真题三标签；老师/题干已显式给的优先，推断只兜底。
    // 打错不致命：校对页可改，且真题与否仍由 isRealExamQuestion 按 source 判定。
    year: q.year ?? meta.year ?? paperMeta.year ?? '',
    examType: q.examType ?? meta.examType ?? paperMeta.examType ?? '',
    region: q.region ?? meta.region ?? paperMeta.region ?? '',
    chapterId: q.chapterId || meta.chapterId || paperMeta.chapterId || '',
    chapterPath: q.chapterPath || meta.chapterPath || paperMeta.chapterPath || '',
    ...extra,
  };
}
