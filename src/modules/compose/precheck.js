// 组卷导出前体检（纯函数，不联网、不写库、不拦导出）。
//
// 用户定稿（2026-11-20）：体检只负责"把话说在前面"，绝不替老师做决定。
// 所以这里只算事实、只出提醒文字，导不导由老师点。
//
// 检查四件事，都是导出后才发现会很难受的：
//   1. 有题被删了 —— 印出来是「题目已删除」，当场才发现就晚了；
//   2. 要答案的版本里有题没答案 —— 教师卷中间空一段；
//   3. 分值合计跟卷头对不上 —— 满分 150 印成 148；
//   4. 同一道题在一张卷里出现两次 —— 学生当作弊。

const ansOf = (q) => q?.parts?.[0]?.answer ?? q?.answer ?? '';
const solOf = (q) => q?.parts?.[0]?.solution ?? q?.solution ?? '';

/** 把 [1,2,5] 说成「第 1、2、5 题」（超过 6 个就省略尾巴，别把面板撑爆） */
function listNos(nos, max = 6) {
  const head = nos.slice(0, max).join('、');
  return nos.length > max ? `第 ${head} 等 ${nos.length} 题` : `第 ${head} 题`;
}

/**
 * @param {object} paper      组卷对象（items / header.totalScore）
 * @param {object} questions  { questionId: question }
 * @param {object} o          { content: 'plain'|'student'|'teacher'|'key' }
 * @returns {{ problems: string[], stats: object }}
 */
export function precheck(paper, questions = {}, { content = 'plain' } = {}) {
  const items = paper?.items ?? [];
  const problems = [];
  const missing = [];
  const noAnswer = [];
  const seen = new Map();
  const dup = [];
  let scoreSum = 0;

  items.forEach((it, i) => {
    const no = i + 1;
    const q = questions[it.questionId];
    scoreSum += Number(it.score) || 0;
    if (!q) { missing.push(no); return; }

    const key = String(it.questionId);
    if (seen.has(key)) dup.push({ first: seen.get(key), again: no });
    else seen.set(key, no);

    if (content !== 'plain' && !ansOf(q) && !solOf(q)) noAnswer.push(no);
  });

  const stats = {
    total: items.length,
    missing: missing.length,
    noAnswer: noAnswer.length,
    duplicate: dup.length,
    scoreSum,
    declared: Number(paper?.header?.totalScore) || 0,
    answered: items.filter((it) => {
      const q = questions[it.questionId];
      return q && (ansOf(q) || solOf(q));
    }).length,
  };

  if (!items.length) problems.push('这张卷子还是空的，导出会印一张只有卷头的纸。');
  if (missing.length) problems.push(`${listNos(missing)}已被删除，导出会印成「题目已删除」。`);
  if (noAnswer.length) problems.push(`${listNos(noAnswer)}没有答案，选「学生卷 / 只要答案」时这几题会是空的。`);
  if (stats.declared > 0 && scoreSum !== stats.declared) {
    problems.push(`各题分值合计 ${scoreSum} 分，卷头写的是 ${stats.declared} 分，差 ${Math.abs(scoreSum - stats.declared)} 分。`);
  }
  if (dup.length) {
    problems.push(dup.slice(0, 3).map((d) => `第 ${d.first} 题和第 ${d.again} 题是同一道题`).join('；') + '。');
  }

  return { problems, stats };
}
