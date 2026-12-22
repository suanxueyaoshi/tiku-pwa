// 学科切题配置：不建题库，只给切题器一个"这科该多严"的旋钮。
// 2026-11-09 P0：这里的 10 类是 **切题档位**，不是可入库的科目标签。
// 可入库枚举以 modules/subject/index.js 为准；打标签统一走 cutSubjectTag()。
import { SUBJECT_IDS, UNCLASSIFIED_SUBJECT, tagSubject } from '../subject/index.js';

/** 题库还没正式铺题型的科目，仍可以有自己的切题松紧度 */
const EXTRA_CUT_PROFILES = ['physics', 'chemistry', 'biology', 'history', 'geography', 'vocational', 'general'];
export const CUT_PROFILES = [...SUBJECT_IDS.filter((id) => id !== UNCLASSIFIED_SUBJECT), ...EXTRA_CUT_PROFILES];
/** 兼容旧引用：SUBJECTS 仍指切题档位 */
export const SUBJECTS = CUT_PROFILES;

// ---- 学科自动判定（2026-11-20 重写：首个命中 → 加权投票）----
// 旧算法把关键词按数组顺序扫，第一个命中就返回，且数学排在最末：
// 一张数学卷正文里只要出现"作文"两字，整卷就被判成语文（实测样本命中率仅 64.3%）。
// 新算法：学科名(+8) > 专属术语(+3/项，封顶+15) > 结构特征(英文占比/数学符号)；
// 两科分数接近一律 general —— 宁可标「未分类」让老师手动选，也不静默判错。

/** 最强特征：卷面学科名 */
const SUBJECT_NAME_RULES = [
  ['english', /english|英语|英文/i],
  ['chinese', /语文/],
  ['math', /数学/],
  ['physics', /物理/],
  ['chemistry', /化学/],
  ['biology', /生物/],
  ['history', /历史/],
  ['geography', /地理/],
];

/** 学科专属术语 / 题型：命中 +3，每科封顶 +15 */
const TERM_RULES = [
  ['english', [/listening/i, /reading/i, /grammar/i, /cloze/i, /七选五/, /完形填空/, /补全对话/, /书面表达/, /单项选择/, /语法填空/, /短文改错/, /听力/, /阅读理解/, /英语知识运用/]],
  ['chinese', [/文言文/, /现代文/, /古诗/, /默写/, /作文/, /赏析/, /翻译/, /记叙文/, /议论文/, /病句/, /成语/, /注音/, /断句/, /阅读下面的文字/, /古代诗歌/, /名篇名句/]],
  ['math', [/函数/, /集合/, /方程/, /几何/, /概率/, /数列/, /导数/, /积分/, /极限/, /向量/, /不等式/, /单调/, /等差/, /等比/, /三角函数/, /子集/, /充要条件/]],
  ['physics', [/力学/, /电磁/, /光学/, /加速度/, /电阻/, /电压/, /折射/]],
  ['chemistry', [/方程式/, /元素周期/, /化学键/, /摩尔/, /配平/]],
  ['biology', [/细胞/, /遗传/, /基因/, /光合作用/]],
  ['history', [/朝代/, /年代/, /鸦片战争/, /辛亥革命/]],
  ['geography', [/地图/, /气候/, /经纬度/, /地形/]],
];

/** 兼容旧引用与「多科提示」：返回命中了哪些学科关键词（语义不变） */
const HINT_RULES = [
  ['english', /english|listening|reading|grammar|英语/i],
  ['chinese', /语文|现代文|文言文|作文/],
  ['physics', /物理|力学|电磁|光学/],
  ['chemistry', /化学|方程式|元素周期/],
  ['biology', /生物|细胞|遗传/],
  ['history', /历史|朝代/],
  ['geography', /地理|地图|气候/],
  ['math', /数学|函数|方程|几何|概率|集合|数列/],
];

const MIN_SCORE = 3;   // 低于此分视为没抓到可靠特征
const LEAD_SCORE = 4;  // 第一名领先不足此分，视为混合卷 → general

/**
 * 学科自动判定。返回 id 字符串（兼容旧调用）。
 * 想要判定依据 / 置信度用 detectSubjectDetailed()。
 */
export function detectSubject(...parts) {
  return detectSubjectDetailed(...parts).id;
}

/** 带依据的判定：{ id, scores, hits, reason, confident }，供导入页显示与人工复核 */
export function detectSubjectDetailed(...parts) {
  const text = parts.filter(Boolean).join('\n');
  const scores = Object.create(null);
  const add = (id, n) => { scores[id] = (scores[id] || 0) + n; };

  for (const [id, re] of SUBJECT_NAME_RULES) if (re.test(text)) add(id, 8);
  for (const [id, rules] of TERM_RULES) {
    const hit = rules.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0);
    if (hit) add(id, Math.min(hit, 5) * 3);
  }

  // 结构特征：纯英文题干没有中文关键词，靠正文英文占比识别。
  // 先剔除 LaTeX/数学分隔符中的命令字母，避免 \frac / \sqrt / E=mc^2
  // 把公式题误判成英语卷（真实样本 S33、S46 暴露）。
  const languageText = text
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ')
    .replace(/\\\([\s\S]*?\\\)/g, ' ')
    .replace(/\\\[[\s\S]*?\\\]/g, ' ')
    .replace(/\\[A-Za-z]+/g, ' ');
  const letters = (languageText.match(/[A-Za-z]/g) || []).length;
  const nonSpace = languageText.replace(/\s/g, '').length;
  const hasCjkText = /[\u3400-\u9fff]/.test(languageText);
  // 单字母变量、A/B/C/D 选项和 PDF 里的数学符号不能算英文语料。
  // 至少出现多个英文功能词，才用字母占比判英语卷。
  const englishFunctionWords = (languageText.match(/\b(?:the|a|an|is|are|was|were|be|been|of|to|in|on|for|from|with|by|and|or|but|if|then|when|where|which|what|who|how|that|this|these|those|not|does|do|did|have|has|had|can|could|will|would|should|must|because|there|their|they|we|you|he|she|it|as|at|after|before|between|each|any|some|all|more|most|less|than|such|other|another)\b/gi) || []).length;
  // 数学公式里常出现 in/is/a 等短词，必须同时看到至少两个非功能英文词，
  // 才把「英文字符占比高」当作英语试卷信号。
  const englishContentWords = [...new Set((languageText.match(/\b[A-Za-z]{3,}\b/g) || [])
    .map((word) => word.toLowerCase())
    .filter((word) => !/^(?:the|and|for|with|from|that|this|these|those|what|when|where|which|who|how|you|your|they|their|there|was|were|are|is|has|have|had|does|did|can|could|will|would|should|must|not|but|all|any|some|more|most|less|than|then|after|before|between|each|other|another|because|over|under|into|onto|upon|about|also|only|very|such|both|each|every|one|two|three|four|five|six|seven|eight|nine|zero|sin|cos|tan|log|lim|max|min|mod|det|rank|arg|exp|sqrt|frac|int|sum|prod|times|left|right|begin|end|mathrm|mathbb|text|quad|cdot|pi|theta|alpha|beta|infty)$/.test(word)))].length;
  // 只凭 in/is/a + 数学图形标注仍会误判。要求出现明确英文题目表达，
  // 如 Choose the best answer / What is your name / Read the following passage。
  const englishPhraseHits = (languageText.match(/\b(?:choose the|best answer|what is your|is your name|my name is|read the following|according to the|which of the|fill in the|complete the|write a|true or false|the passage|the statement)\b/gi) || []).length;
  if (!hasCjkText && nonSpace >= 30 && letters / nonSpace >= 0.28 && englishFunctionWords >= 2 && englishContentWords >= 2 && englishPhraseHits >= 1) add('english', 6);
  const optionLines = (languageText.match(/^[A-D][.、．]\s/gm) || []).length;
  if (!hasCjkText && optionLines >= 2 && letters >= 20 && englishFunctionWords >= 2 && englishContentWords >= 2 && englishPhraseHits >= 1) add('english', 4);
  const mathSym = (text.match(/[∫∑√≈∈∩∪≤≥≠±×÷∞π²³∧∨]/g) || []).length;
  const latexCommands = (text.match(/\\(?:frac|sqrt|int|sum|lim|sin|cos|tan|log|ln|cdot|times|leq|geq|neq|infty|pi|alpha|beta|theta|forall|exists|begin|end)\b/g) || []).length;
  const inlineMath = (text.match(/\$[^$\n]+\$/g) || []).length;
  const blockMath = (text.match(/\$\$[\s\S]*?\$\$/g) || []).length;
  if (mathSym >= 3 || latexCommands >= 2 || inlineMath >= 3 || blockMath >= 1) add('math', 4);

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const top = ranked[0];
  const second = ranked[1];
  const hits = detectSubjectHits(text);
  if (!top || top[1] < MIN_SCORE) {
    return { id: 'general', scores, hits, reason: '没抓到明显的学科特征', confident: false };
  }
  if (second && second[1] >= MIN_SCORE && top[1] - second[1] < LEAD_SCORE) {
    return { id: 'general', scores, hits, reason: `多学科特征接近（${top[0]}/${second[0]}），请手动选学科`, confident: false };
  }
  return { id: top[0], scores, hits, reason: `${top[0]} 特征 ${top[1]} 分`, confident: true };
}

/** 命中了哪些学科关键词（给导入页提示「这份材料可能混了多科」） */
export function detectSubjectHits(...parts) {
  const text = parts.filter(Boolean).join('\n');
  return HINT_RULES.filter(([, re]) => re.test(text)).map(([id]) => id);
}

/** 切题结果打标签：注册 id 直通，其余落「未分类」并保真原值 */
export function cutSubjectTag(raw) {
  return tagSubject(raw === 'auto' ? '' : raw);
}

export function profileOf(subject = 'general', text = '') {
  const id = SUBJECTS.includes(subject) ? subject : 'general';
  if (id === 'english') return { id, minStem: 20, maxNumber: 120, splitSections: true };
  if (id === 'chinese') return { id, minStem: 12, maxNumber: 120, splitSections: true };
  if (id === 'math') return { id, minStem: 0, maxNumber: 200, splitSections: false };
  return { id, minStem: 0, maxNumber: 200, splitSections: false };
}

/** 非数学科目里常见的"不是题"的标题行 */
export function looksLikeHeading(line, profile) {
  if (!profile?.splitSections) return false;
  const s = String(line ?? '').trim();
  return /^(?:\u7b2c[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341]+\u7ae0|\u4e00\u3001|\u4e8c\u3001|\u4e09\u3001|part\s+[xvi0-9]|section\s+[a-z0-9]|unit\s+\d+)/.test(s);
}
