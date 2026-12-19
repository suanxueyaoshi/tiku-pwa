// 跨页题：上一页末尾没写完、下一页接着写 → 两条草稿其实是一道题。
//
// 判据刻意保守：宁可漏合并（老师自己点「合并」），也不要错合并。
// 错合并的代价是老师要把它拆回来，比多点一下贵得多。
//
// 靠什么判（全部是页内可见的证据，不猜模型）：
//   ① 两题都在 PDF 里读到了页码，且正好差 1 页；
//   ② 上一题没有答案（有答案说明这题在答案表里已经对上了，是完整的）；
//   ③ 上一题的选项不满 4 个（选择题的 C、D 排到了下一页）；
//   ④ 上一题末尾「悬空」——断在逗号/顿号/冒号/开括号/公式起点，或根本没有句末标点；
//   ⑤ 下一题开头「不像新题」——不是新题号（1. / 1、），也不是大题标题、解析标记。
//      注意「（1）」这种小问标记算继续，不算新题：跨页正好断在（1）（2）之间很常见。
//
// list 必须是原卷顺序（sortByPaperOrder）：按可信度排会把不相邻的两道题凑成一对。

// 新题号：1. / 1、 / 1)  —— 括号包着的（1）在这里不匹配，往 SUBQ 走
const QUESTION_START = /^\s*\d{1,3}\s*[.．、)）]/;
// 大题标题：一、选择题
const SECTION_START = /^\s*[一二三四五六七八九十]{1,3}\s*[、.．]/;
// 解析标记（有的卷子把解析混在正文里）
const ANSWER_TAG = /^【(?:详解|分析|解析|答案|点睛|点评|解答|小问|导语)】/;
// 小问标记：（1）（2）
const SUBQ_START = /^\s*[（(]\s*\d{1,2}\s*[)）]/;
// 选项标记：A. A、 A) （全角也认）
const OPTION_START = /^\s*[A-HＡ-Ｈ]\s*[.．、)）]/;

// 句末标点：以它收尾说明这话说完了
const END_PUNCT = /[。．.？?！!；;）)】」』”"]$/;
// 悬空：断在这些字符后面，下一页一定是接着写的
const HANGING = /[，、,：:＝=（(【\[\\/]$/;

const text = (v) => String(v ?? '').trim();
const pageOf = (d) => {
  const n = Number(d?.page);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const firstLine = (d) => text(d?.stem).split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? '';
// 同一份卷的标识：队列里可能同时躺着好几份卷，A 卷最后一题和 B 卷第一题不能配成跨页
const paperKey = (d) => String(d?.paper?.key ?? d?.batchId ?? d?.sourceDocId ?? '');

/**
 * 判断相邻两条草稿是不是同一道题被分页劈开。
 * @returns {{verdict:'merge'|'suggest', reason:string, score:number}|null}
 *   merge   = 证据充分，导入时自动合并（可撤销）
 *   suggest = 像但不够硬，只提示老师
 */
export function judgePair(a, b) {
  const pa = pageOf(a);
  const pb = pageOf(b);
  if (!pa || !pb || pb - pa !== 1) return null;          // 只看紧挨着的下一页
  if (paperKey(a) !== paperKey(b)) return null;          // 不同卷，不做跨页配对

  const stem = text(a.stem);
  if (!stem) return null;
  if (text(a.answer)) return null;                       // 有答案 = 这题读全了

  const opts = (a.options ?? []).filter((o) => text(o));
  if (opts.length >= 4) return null;                     // 四个选项齐了，选择题是完整的

  const head = firstLine(b);
  if (!head) return null;
  const looksNew = QUESTION_START.test(head) || SECTION_START.test(head) || ANSWER_TAG.test(head);
  if (looksNew) return null;                             // 下一页明确开了新题

  // 题号是最硬的证据：b 有自己的题号且与 a 不同 → 就是新题，不用再看文字。
  // （切题通常已把题号从 stem 里剥掉，所以不能只靠 head 里的“1.”判断）
  const na = text(a.no);
  const nb = text(b.no);
  if (nb && nb !== na) return null;

  // 选择题选项排到了下一页：上一题有选项但不满 4 个，下一页正好从 C/D 开始
  if (opts.length && OPTION_START.test(head) && !SUBQ_START.test(head)) {
    return { verdict: 'merge', reason: '选择题的选项排到了下一页', score: 3 };
  }

  const dangling = HANGING.test(stem);
  const ended = END_PUNCT.test(stem);

  if (dangling) return { verdict: 'merge', reason: '上一页末尾断在标点或括号中间', score: 3 };
  if (!ended) return { verdict: 'merge', reason: '下一页接着写、没有新题号', score: 2 };
  if (!nb) return { verdict: 'suggest', reason: '上一页已写完，但下一页没有新题号，可能还有小问', score: 1 };
  return null;
}

/**
 * 在整份待校对队列里找跨页对。list 必须是原卷顺序（sortByPaperOrder），
 * 否则「相邻」没有意义。
 */
export function findCrossPagePairs(list = []) {
  const out = [];
  for (let i = 0; i < list.length - 1; i += 1) {
    const r = judgePair(list[i], list[i + 1]);
    if (r) out.push({ indexA: i, indexB: i + 1, a: list[i], b: list[i + 1], ...r });
  }
  return out;
}

/** 拆成「该自动合并的」和「只提示的」 */
export function partitionPairs(pairs = []) {
  return {
    auto: pairs.filter((p) => p.verdict === 'merge'),
    suggest: pairs.filter((p) => p.verdict === 'suggest'),
  };
}

/** 一句话摘要，给提示条 / 导入结果页用 */
export function describePairs(pairs = []) {
  const { auto, suggest } = partitionPairs(pairs);
  if (!auto.length && !suggest.length) return '';
  const parts = [];
  if (auto.length) parts.push(`${auto.length} 处跨页题已自动合并（可撤销）`);
  if (suggest.length) parts.push(`${suggest.length} 处疑似跨页，请人工看一眼`);
  return parts.join('；');
}

/**
 * 这道题占哪几页：给它 page / pageEnd，返回要渲染的页码数组。
 * 一道跨页题只给第一页，老师看到的是半道题——真题里 16/30 道题跨页，
 * 所以「看原页」必须一次给足（最多 3 页：再长就是切题把几页揉成了一道题）。
 */
export function pageSpanOf(d = {}, { max = 3 } = {}) {
  const from = Number(d?.page) || 1;
  const rawEnd = Number(d?.pageEnd) || from;
  const to = Math.min(Math.max(from, rawEnd), from + Math.max(0, max - 1));
  const pages = [];
  for (let p = from; p <= to; p += 1) pages.push(p);
  return { from, to, pages };
}
