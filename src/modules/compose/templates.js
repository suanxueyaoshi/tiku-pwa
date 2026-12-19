// 组卷模板：几套现成的排版/分值方案
// 用法：applyTemplate(paperId, 'midterm')
// 设计：模板只管"分组标题 + 每题分值 + 顺序"，不替老师选题。
export const TEMPLATES = {
  quiz5: {
    name: '随堂小测（5 题）',
    desc: '一、选择题 3 道（每题 5 分）＋ 二、填空题 1 道（5 分）＋ 三、解答题 1 道（10 分）',
    header: { duration: 20 },
    plan: [
      { group: '一、选择题', type: 'choice', score: 5 },
      { group: '二、填空题', type: 'fill', score: 5 },
      { group: '三、解答题', type: 'solve', score: 10 },
    ],
  },
  midterm: {
    name: '标准期中卷（按题型分三段）',
    desc: '选择题 5 分 / 填空 5 分 / 解答 10 分；自动按题型排成三段',
    header: { duration: 120 },
    plan: [
      { group: '一、选择题', type: 'choice', score: 5 },
      { group: '一、选择题', type: 'multi', score: 5 },
      { group: '二、填空题', type: 'fill', score: 5 },
      { group: '三、解答题', type: 'solve', score: 10 },
    ],
  },
  homework: {
    name: '课后作业（不分段，统一 5 分）',
    desc: '全部题目一段到底，每题 5 分；适合当作业',
    header: { duration: 0 },
    plan: [{ group: '作业', type: '*', score: 5 }],
  },
  exam150: {
    name: '150 分整卷（8:5:6 结构）',
    desc: '选择题 8 道（5 分）＋ 填空 5 道（5 分）＋ 解答 6 道（约 10 分）',
    header: { duration: 120, totalScore: 150 },
    plan: [
      { group: '一、选择题', type: 'choice', score: 5 },
      { group: '二、填空题', type: 'fill', score: 5 },
      { group: '三、解答题', type: 'solve', score: 10 },
    ],
  },
  math_default: {
    name: '数学默认卷',
    subject: 'math',
    desc: '选择 12 + 填空 4 + 解答 6',
    header: { duration: 120 },
    plan: [
      { group: '一、选择题', type: 'choice', score: 5 },
      { group: '二、填空题', type: 'fill', score: 5 },
      { group: '三、解答题', type: 'solve', score: 10 },
    ],
  },
  chinese_default: {
    name: '语文默认卷',
    subject: 'chinese',
    desc: '现代文 + 文言文 + 古诗 + 默写 + 作文',
    header: { duration: 150 },
    plan: [
      { group: '一、现代文阅读', type: 'modern', score: 15 },
      { group: '二、文言文阅读', type: 'wenyan', score: 15 },
      { group: '三、古代诗歌', type: 'poem', score: 8 },
      { group: '四、默写', type: 'dictation', score: 6 },
      { group: '五、作文', type: 'essay', score: 50 },
    ],
  },
  english_default: {
    name: '英语默认卷',
    subject: 'english',
    desc: '听力 + 阅读 + 完形 + 语法 + 写作',
    header: { duration: 120 },
    plan: [
      { group: '一、听力', type: 'listening', score: 5 },
      { group: '二、阅读理解', type: 'reading', score: 10 },
      { group: '三、完形填空', type: 'cloze', score: 5 },
      { group: '四、语法填空', type: 'grammar', score: 5 },
      { group: '五、写作', type: 'writing', score: 25 },
    ],
  },
};

export function listTemplates() {
  return Object.entries(TEMPLATES).map(([key, t]) => ({
    key,
    name: t.name,
    desc: t.desc,
    groups: [...new Set(t.plan.map((p) => p.group))],
  }));
}

/**
 * 按模板重新排一张卷子：题型归段、给分值、按"选择→判断→填空→解答"排。
 * 返回新的 items（不改题目本身）。
 */
export function applyPlan(rows, templateKey) {
  const tpl = TEMPLATES[templateKey];
  if (!tpl) throw new Error('没有这个模板');

  const order = { choice: 0, multi: 1, judge: 2, fill: 3, solve: 4 };
  const ruleOf = (type) => tpl.plan.find((p) => p.type === type) ?? tpl.plan.find((p) => p.type === '*') ?? tpl.plan[0];

  const sorted = [...(rows ?? [])].sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));

  return {
    header: { ...tpl.header },
    items: sorted.map((q, i) => {
      const rule = ruleOf(q.type);
      return {
        questionId: q.id,
        order: i + 1,
        score: rule.score,
        group: rule.group,
        partNo: null,
      };
    }),
  };
}
