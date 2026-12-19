// 题型—学科一致性收口（P0-⑤）
// ---------------------------------------------------------------------------
// 起因：切题器会产出「字典里不存在」的题型——
//   · english.js sectionType 兜底返回 'fill'（英语字典原本没有 fill）
//   · chinese.js guessTypeChinese 返回 'short'（语文字典原本没有 short）
//   · english 字典声明了 correction，但切题器没有任何分支产出它
// 后果：校对页题型下拉（getSubject(subject).types）选不中当前题型，老师一点就改错；
//       组卷/检索按题型过滤时这些题永远筛不出来。
//
// 原则（沿用「物理题不能被静默改成数学」的 P0 规矩）：
//   **绝不静默改写题型**。越界时落到该科的 other，并把原值保真到
//   question.typeRaw，同时给一条 warning，让老师在校对页看得见。
// ---------------------------------------------------------------------------
import { SUBJECTS, UNCLASSIFIED_SUBJECT } from '../subject/index.js';

/** 某学科允许写入 question.type 的枚举 */
export function typesOf(subject) {
  return SUBJECTS[subject]?.types ?? SUBJECTS[UNCLASSIFIED_SUBJECT].types;
}

/** 单题校验：返回 { type, typeRaw, ok, subject } */
export function normalizeQuestionType(type, subject) {
  const dict = typesOf(subject);
  const raw = String(type ?? '').trim();
  if (!raw) return { type: 'other', typeRaw: '', ok: false, subject };
  if (Object.prototype.hasOwnProperty.call(dict, raw)) {
    return { type: raw, typeRaw: '', ok: true, subject };
  }
  return { type: 'other', typeRaw: raw, ok: false, subject };
}

/** 题型是否属于该学科（供校验/测试直接用） */
export function typeInSchema(type, subject) {
  return Object.prototype.hasOwnProperty.call(typesOf(subject), String(type ?? '').trim());
}

/**
 * 给一批题统一收口。就地写回 type / typeRaw，不改题数、不改学科、不删题。
 * @returns {{ checked:number, offSchema:number, samples:Array<{no,type,typeRaw,subject}> }}
 */
export function enforceTypeSchema(questions, subject) {
  const list = Array.isArray(questions) ? questions : [];
  const samples = [];
  for (const q of list) {
    const r = normalizeQuestionType(q.type, q.subject || subject);
    if (!r.ok) {
      samples.push({ no: q.no ?? '', type: q.type ?? '', typeRaw: r.typeRaw, subject: r.subject });
      q.type = r.type;
      q.typeRaw = r.typeRaw;
    }
  }
  return { checked: list.length, offSchema: samples.length, samples };
}

/** 生成一条人看得懂的体检提示；没问题返回 null */
export function typeSchemaWarning(report) {
  if (!report?.offSchema) return null;
  const brief = report.samples.slice(0, 6)
    .map((x) => `第 ${x.no} 题「${x.typeRaw}」`)
    .join('、');
  return `有 ${report.offSchema} 道题的题型不在本学科范围内（${brief}${report.offSchema > 6 ? '…' : ''}）；已暂标「其它」并保留原题型值，请到校对页确认`;
}
