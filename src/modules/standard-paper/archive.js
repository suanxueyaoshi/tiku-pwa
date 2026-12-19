// 试卷档案的「纯」逻辑：判定是不是试卷、卷标识怎么算、老题怎么反推卷、重名怎么判。
// 不碰 DOM、不写库、不依赖浏览器，便于 Node 单测；读写库在 registry.js，界面在 screens/bank/paper-archive.js。
//
// 为什么不再按 q.group 聚合（2026-11-20 修正）：
//   group 是「一、选择题 / 二、解答题」这种**卷内分组**，不是卷名。
//   以前拿它当卷标识，会把所有卷的选择题糊成一份"卷"，卷名也变成"选择题（每小题5分）"。
//   现在卷身份一律走 paperId（档案 id）或 paperKey（导入时写下的卷标识）。

/** 归档版式恒为 A3：视图、档案记录、导出默认值都按它，导出可临时换纸但不回写档案。 */
export const ARCHIVE_SIZE = 'a3';

/** 卷标识上限，防止把整段题干当卷名 */
const MAX_KEY = 120;
/** 形如 xxx.pdf / xxx.docx 的文件名段（卷标识最可靠的来源） */
const FILE_EXT_RE = /\.[a-z0-9]{2,5}$/i;

function clean(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

/** 文件名 → 卷名：去掉扩展名、去掉路径、去掉常见后缀噪声 */
export function titleOfKey(key) {
  const raw = clean(key).split(/[\\/]/).pop() ?? '';
  return raw
    .replace(/\.(pdf|docx?|txt|png|jpe?g|webp|bmp)$/i, '')
    .replace(/^[-_\s]+|[-_\s]+$/g, '')
    .slice(0, 80) || '未命名试卷';
}

/** 分组标签：一、选择题 / 二、解答题 / 第三部分 阅读 —— 这些不是卷名 */
const SECTION_RE = /^([一二三四五六七八九十百]+[、.．]|第[一二三四五六七八九十]+(部分|卷|节)|[（(]?[一二三四五六七八九十]+[）)])/;
const SECTION_WORD_RE = /(选择题|填空题|解答题|判断题|多选题|单选题|完形填空|阅读理解|听力|作文|计算题|证明题|实验题|简答题)/;
/** 像卷名的词 */
const PAPER_WORD_RE = /(试卷|试题|考卷|真题|模拟|联考|月考|期中|期末|学年|统考|调研|一模|二模|三模|质检|适应性|学业水平|高考|中考)/;

function looksLikeSection(s) {
  const t = clean(s);
  if (!t) return false;
  if (SECTION_RE.test(t)) return true;
  // "选择题（每小题5分）"没有序号，但纯分组词且不含卷名特征
  return SECTION_WORD_RE.test(t) && !PAPER_WORD_RE.test(t);
}

/**
 * 一道题归属哪份卷（存量题反推用）。
 * 顺序：导入时写下的 paperKey > 来源文件 > 来源串里像卷名的那一段。
 * **绝不用 group**——它是卷内分组，不是卷名。
 */
export function paperKeyOf(q) {
  if (!q) return '';
  const explicit = clean(q.paperKey);
  if (explicit) return explicit.slice(0, MAX_KEY);
  const file = clean(q.source_file ?? q.sourceFile ?? '');
  if (file) return file.slice(0, MAX_KEY);
  // source 形如「粘贴导入 · 2024年北京市高考数学试卷 · 选择题（每小题5分）」
  // 也形如「Word 导入 · 高一期末数学试卷.docx」——带扩展名的那段就是卷标识
  const src = clean(q.source);
  if (!src) return '';
  const parts = src.split(/\s*[·|]\s*/).map(clean).filter(Boolean);
  const hit = parts.find((p) => FILE_EXT_RE.test(p))                 // 文件名段最可靠
    ?? parts.find((p) => PAPER_WORD_RE.test(p) && !looksLikeSection(p));
  return hit ? hit.slice(0, MAX_KEY) : '';
}

/**
 * 导入时的卷提示：够格进归档才返回对象，否则 null。
 * 卷标识优先用卷头标题（同一份卷重导才会并档），没有标题才退到文件名。
 */
export function paperHintOf({ title = '', source = '', count = 0 } = {}) {
  const t = clean(title);
  const src = clean(source);
  const filePart = src.split(/\s*[·|]\s*/).map(clean).find((p) => FILE_EXT_RE.test(p)) ?? '';
  const key = t || filePart;
  if (!isPaperBatch({ title: key, count })) return null;
  return { key: key.slice(0, MAX_KEY), title: titleOfKey(key), size: ARCHIVE_SIZE };
}

/** 这份卷能不能进归档：有卷名，且不是单题（≥2 题才算"整卷"） */
export function isPaperBatch({ title = '', count = 0 } = {}) {
  const t = clean(title);
  if (!t) return false;
  if (looksLikeSection(t)) return false;   // 把"一、选择题"当卷名的，不入档
  return Number(count) >= 2;
}

/** 题号排序：数字优先按数值，非数字按中文本地序 */
export function sortByNo(list = []) {
  return list.slice().sort((a, b) => String(a?.no ?? '').localeCompare(String(b?.no ?? ''), 'zh-CN', { numeric: true }));
}

/** 卷摘要：题数 + 年份（有就带） */
export function archiveMeta(questions = []) {
  const n = questions.length;
  const bits = [`${n} 题`];
  const year = questions.map((q) => clean(q?.year)).find(Boolean);
  if (year) bits.push(`${year} 年`);
  const subject = questions.map((q) => clean(q?.subject)).find(Boolean);
  if (subject && subject !== 'unclassified') bits.push(subjectName(subject));
  return bits.join(' · ');
}

function subjectName(s) {
  const map = { math: '数学', chinese: '语文', english: '英语', physics: '物理', chemistry: '化学', biology: '生物', history: '历史', geography: '地理', politics: '政治' };
  return map[String(s)] ?? String(s);
}

/** 卷名归一（判重名用）：全角空格、大小写、首尾空白都不算区别 */
export function normalizeTitle(t) {
  return clean(t).replace(/[\u3000\s]+/g, '').toLowerCase();
}

/**
 * 改名/新建时的重名检查。
 * @returns {Array<object>} 撞上的其它档案（不含自己）
 */
export function duplicateOf(archives = [], title = '', exceptId = '') {
  const key = normalizeTitle(title);
  if (!key) return [];
  return archives.filter((a) => a && a.id !== exceptId && !a.deleted && normalizeTitle(a.title) === key);
}

/** 题号列表去重合并（保持先后顺序） */
export function mergeIds(oldIds = [], addIds = []) {
  const out = [];
  const seen = new Set();
  for (const id of [...oldIds, ...addIds]) {
    const v = String(id ?? '');
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/**
 * 老题接管清单：还没挂档案的题，按反推出来的卷标识聚一聚。
 * 只在用户点确认后才真的建档——不静默改数据。
 * @returns {Array<{key,title,meta,questionIds}>}
 */
export function legacyPaperGroups(rows = []) {
  const map = new Map();
  for (const q of rows) {
    if (!q || q.deleted || q.paperId) continue;
    const key = paperKeyOf(q);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(q);
  }
  const out = [];
  for (const [key, list] of map) {
    if (list.length < 2) continue;                       // 单题不算整卷
    const questions = sortByNo(list);
    out.push({
      key,
      title: titleOfKey(key),
      meta: archiveMeta(questions),
      questionIds: questions.map((q) => q.id).filter(Boolean),
    });
  }
  out.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }));
  return out;
}

/**
 * 兼容老接口：把题按卷标识聚成卷清单（只读视图，不建档）。
 * 注意卷名取 key，分组标签不再参与。
 */
export function collectPapers(rows = []) {
  const map = new Map();
  for (const q of rows) {
    if (!q || q.deleted) continue;
    const key = paperKeyOf(q);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(q);
  }
  const papers = [];
  for (const [key, list] of map) {
    const questions = sortByNo(list);
    papers.push({ key, title: titleOfKey(key), meta: archiveMeta(questions), questions });
  }
  papers.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }));
  return papers;
}

/** 旧名保留（有外部引用），语义等同 paperKeyOf */
export const paperKey = paperKeyOf;
