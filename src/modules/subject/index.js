// 学科字典：题库、导入、组卷、知识树共用。
// 2026-11-09 P0：这里是 **唯一** 可以写进 question.subject 的枚举。
// 切题器（importer/profiles.js）仍保留 10 类「松紧度」档位，但打标签必须收口到这里；
// 未注册的判定值一律落到 unclassified，并把原值留在 subjectRaw，绝不静默改成数学。
export const SUBJECTS = {
  math: {
    id: 'math', name: '数学', stages: ['junior', 'senior'],
    types: { choice: '单选题', multi: '多选题', judge: '判断题', fill: '填空题', solve: '解答题', other: '其它' },
    answerModes: ['objective', 'short', 'subjective'],
    supportsLatex: true, supportsAudio: false, supportsMap: false,
  },
  chinese: {
    id: 'chinese', name: '语文', stages: ['junior', 'senior'],
    // short 是 guessTypeChinese 对 info/applied 材料与简答题的真实产出，别让它落在字典外。
    types: { choice: '选择题', fill: '填空题', short: '主观简答题', wenyan: '文言文阅读', modern: '现代文阅读', poem: '古诗鉴赏', dictation: '默写', essay: '作文', other: '其它' },
    answerModes: ['objective', 'short', 'subjective', 'essay'],
    supportsLatex: false, supportsAudio: false, supportsMap: false,
  },
  english: {
    id: 'english', name: '英语', stages: ['junior', 'senior'],
    // fill 是 sectionType 认不出大题时的兜底产出，字典必须认它，否则校对页下拉选不中。
    // dialogue 是补全对话管线的真实产出（每空一题），此前也漏登记。
    types: { listening: '听力', choice: '单项选择', cloze: '完形填空', reading: '阅读理解', seven: '七选五', grammar: '语法填空', dialogue: '补全对话', fill: '填空题', correction: '短文改错', writing: '书面表达', other: '其它' },
    answerModes: ['objective', 'short', 'subjective', 'essay', 'listening'],
    // P1-⑦：这不是空声明了。题目可挂音频链接（importer/audio.js 做 URL 白名单 + 播放器），
    // 校对页能挂/试听，听力题没挂音频会体检提示；上传大文件另需附件存储模块。
    // 其它两科 supportsAudio:false，别给它们也开入口。
    supportsLatex: false, supportsAudio: true, supportsMap: false,
  },
  // 不是「一门学科」，是一个诚实的占位：机器没认准 / 这门课还没铺题型。
  // 保留通用题型，让编辑抽屉、typeLabel、校对页都能正常显示。
  unclassified: {
    id: 'unclassified', name: '未分类', stages: ['junior', 'senior'],
    types: { choice: '选择题', multi: '多选题', judge: '判断题', fill: '填空题', solve: '解答题', other: '其它' },
    answerModes: ['objective', 'short', 'subjective'],
    supportsLatex: true, supportsAudio: false, supportsMap: false,
  },
};

/** 只用于「显示层兜底 / 新建题默认」，不用于写回数据库 */
export const DEFAULT_SUBJECT = 'math';
export const UNCLASSIFIED_SUBJECT = 'unclassified';
export const ALL_SUBJECTS = 'all';
export const SUBJECT_IDS = Object.keys(SUBJECTS);
export const STAGES = { junior: '初中', senior: '高中' };

/** 切题器可能给出的原判定值 → 中文显示名（只用来给人看，不写进题目） */
export const RAW_SUBJECT_LABELS = {
  physics: '物理', chemistry: '化学', biology: '生物', history: '历史', geography: '地理',
  vocational: '职教', general: '未识别', auto: '自动判定', '': '空',
};

export function isSubjectId(id) {
  return Object.prototype.hasOwnProperty.call(SUBJECTS, id);
}

/**
 * 严格归一化（写入前用）：合法 id 原样返回，非法/空一律「未分类」。
 * 以前的 `SUBJECTS[id] ? id : DEFAULT_SUBJECT` 会把物理题悄悄改成数学，
 * 且改写后原值不可恢复 —— 这是 P0 必须止血的硬伤。
 */
export function normalizeSubject(id) {
  return isSubjectId(id) ? id : UNCLASSIFIED_SUBJECT;
}

/** 显示层兜底：老数据没写 subject 时按数学展示，但不碰数据库 */
export function displaySubject(id) {
  if (isSubjectId(id)) return id;
  return id ? UNCLASSIFIED_SUBJECT : DEFAULT_SUBJECT;
}

/** 打标签：把任意判定值拆成「可入库 id + 保真原值」 */
export function tagSubject(raw) {
  const v = String(raw ?? '').trim();
  if (isSubjectId(v)) return { subject: v, subjectRaw: '' };
  return { subject: UNCLASSIFIED_SUBJECT, subjectRaw: v };
}

export function subjectName(id) {
  return SUBJECTS[id]?.name ?? RAW_SUBJECT_LABELS[id] ?? (id || '未知');
}

/** 带原值的显示名：未分类（物理） */
export function subjectLabel(id, raw = '') {
  const s = displaySubject(id);
  if (s !== UNCLASSIFIED_SUBJECT) return SUBJECTS[s].name;
  return raw ? `未分类（${subjectName(raw)}）` : '未分类';
}

export function getSubject(id) {
  return SUBJECTS[normalizeSubject(id)] ?? SUBJECTS[DEFAULT_SUBJECT];
}

export function typeLabel(subject, type) {
  return getSubject(subject).types[type] ?? type;
}

/**
 * 下拉/按钮用的科目表。默认仍是三科，保持知识树等旧调用不变；
 * 题库工具栏、编辑抽屉、校对页显式要 includeAll / includeUnclassified。
 */
export function subjectOptions({ includeUnclassified = false, includeAll = false } = {}) {
  const rows = Object.values(SUBJECTS)
    .filter((s) => includeUnclassified || s.id !== UNCLASSIFIED_SUBJECT)
    .map((s) => ({ id: s.id, name: s.name }));
  return includeAll ? [{ id: ALL_SUBJECTS, name: '全部科目' }, ...rows] : rows;
}

/** <option> 片段，统一处理 selected，避免「打开语文题显示数学、点一下就改错」 */
export function subjectOptionsHtml(current, { includeUnclassified = true, includeAll = false } = {}) {
  const cur = includeAll && current === ALL_SUBJECTS ? ALL_SUBJECTS : displaySubject(current);
  return subjectOptions({ includeUnclassified, includeAll })
    .map((x) => `<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${x.name}</option>`)
    .join('');
}
