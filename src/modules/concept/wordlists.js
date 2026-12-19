// P1 · 语文 / 英语各自的知识点词表
// ---------------------------------------------------------------------------
// 起因：原来只有一套数学话题词表，拿去跑英语卷时 `a_?n` 命中 "and"、
//   `sin|cos|tan` 命中 "using"/"cost"/"standard"，41 道英语题被挂上「数列」「三角函数」。
//   P0 用学科守卫把两科关掉止血；P1 补上各自的词表，让它们重新能被推荐。
//
// 三条硬规矩（沿用 P0 的教训）：
//   1. 分科隔离：数学词表绝不用于语文/英语，反之亦然；未分类/老数据仍按数学兜底。
//   2. 只做关键词召回 + 建议，不自动写入 conceptIds；仍要老师点确认。
//   3. 保守：英文关键词一律用「短语」或带词边界的长词，
//      绝不收 and / cost / using / sin / an 这类会嵌在普通英文单词里的短串。
//
// 结构跟数学 TOPICS 一致：{ topic, aliases, re }
//   - re：在题干里找信号；
//   - aliases：和已有知识点名字对得上才算推荐（topic 名本身也在 aliases 里，
//     这样 seed() 铺出来的一级知识点能被召回）。
// ---------------------------------------------------------------------------

/** 语文：按题型/考点分话题，关键词全用中文词组，不与数学符号冲突 */
export const CHINESE_TOPICS = [
  {
    topic: '现代文阅读',
    aliases: ['现代文阅读', '论述类文本', '文学类文本', '实用类文本', '内容理解', '赏析表达', '主旨概括'],
    re: /现代文阅读|论述类文本|文学类文本|实用类文本|阅读下面的文字|内容理解|赏析|主旨|概括|标题的含义/,
  },
  {
    topic: '文言文阅读',
    aliases: ['文言文阅读', '实词', '虚词', '句式', '翻译', '断句'],
    re: /文言文|阅读下面的文言文|加点词|实词|虚词|句式|翻译下列句子|断句|古今异义|词类活用/,
  },
  {
    topic: '古代诗歌',
    aliases: ['古代诗歌', '意象', '表达技巧', '思想感情', '鉴赏'],
    re: /古代诗歌|阅读下面这[首词]|古诗|诗词|意象|表达技巧|思想感情|赏析|鉴赏|炼字/,
  },
  {
    topic: '古诗文默写',
    aliases: ['古诗文默写', '名句名篇', '默写'],
    re: /默写|名句名篇|补写出下列|补写下列句子中的空缺部分/,
  },
  {
    topic: '写作',
    aliases: ['写作', '审题立意', '结构', '素材', '语言', '论证结构'],
    re: /作文|写作|请以.{0,12}为题目|立意|议论文|记叙文|不少于\s*8?\d{2}\s*字/,
  },
  {
    topic: '语言文字运用',
    aliases: ['语言文字运用', '成语', '病句', '衔接', '修辞', '仿写'],
    re: /语言文字运用|成语|病句|衔接|连贯|修辞|仿写|标点符号|不得体的/,
  },
];

/** 英语：中文卷面说明 + 明确的英文短语；不收裸短词 */
export const ENGLISH_TOPICS = [
  {
    topic: '语法',
    aliases: ['语法', '时态', '非谓语', '从句', '虚拟语气', '情态动词', '构词法'],
    re: /语法填空|虚拟语气|非谓语|定语从句|状语从句|时态|情态动词|构词法|word formation|present perfect|past perfect|subjunctive/i,
  },
  {
    topic: '词汇',
    aliases: ['词汇', '高频词', '词组', '词义辨析', '词汇语法'],
    re: /词义辨析|词组|短语动词|高频词|word formation|choose the proper word|用所给词的适当形式/,
  },
  {
    topic: '阅读理解',
    aliases: ['阅读理解', '细节题', '主旨题', '推断题', '七选五', '细节理解', '推理判断', '主旨大意'],
    re: /阅读理解|七选五|细节理解|推理判断|主旨大意|reading comprehension|main idea|infer from the passage|according to the passage/i,
  },
  {
    topic: '完形填空',
    aliases: ['完形填空', '语境', '逻辑', '固定搭配', '逻辑衔接', '词义复现'],
    re: /完形填空|逻辑衔接|固定搭配|词义复现|cloze test|fill in each blank with a proper word/i,
  },
  {
    topic: '听力',
    aliases: ['听力', '短对话', '长对话', '独白'],
    re: /听力|短对话|长对话|独白|listen to the conversation|you will hear|听力部分/i,
  },
  {
    topic: '短文改错',
    aliases: ['短文改错'],
    re: /短文改错|proofreading|correct the mistakes in the passage/i,
  },
  {
    topic: '写作',
    aliases: ['写作', '应用文', '读后续写', '书面表达'],
    re: /书面表达|应用文|读后续写|参考范文|one possible version|write an email|write a letter|write a passage/i,
  },
];

export const WORDLISTS = { chinese: CHINESE_TOPICS, english: ENGLISH_TOPICS };

/** 只给自检/界面用：某科用的是哪套词表（数学由 auto-tag.js 的 TOPICS 提供） */
export function wordlistFor(subject) {
  return WORDLISTS[String(subject ?? '').trim()] ?? null;
}

/** 有独立词表的学科 */
export function subjectsWithWordlists() {
  return Object.keys(WORDLISTS);
}
