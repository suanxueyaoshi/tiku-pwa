// 文字覆盖：原文里有没有整行字没被任何题收进去
// ---------------------------------------------------------------------------
// 「缺号」能抓题号跳号，但抓不到两种情况：
//   · 漏的是最后一道题（后面没有更大的题号来暴露它）；
//   · 原卷本来就没有题号（讲义、练习题合集）。
// 这里换个角度：切题结果里每道题都记着自己占了原文哪几行（lineStart/lineEnd），
// 把 lines 全铺一遍，没被任何题盖住的正文行就是「读到了但没进题」。
//
// 只报**像正文**的行：卷头、分节标题、注意事项、答案区都不算——否则每份卷子都在误报。

/** 卷头 / 分节标题 / 说明文字：这些行本来就不该进题 */
const NOT_BODY = [
  /本试卷|试卷共|满分|考试时间|答题前|注意事项|考生|姓名|班级|考号|座位号/,
  /密封|装订|绝密|启用前|命题人|审题人|校对|页共|第\s*\d+\s*页/,
  /数学试题|语文试题|英语试题|试题卷|答题卡|参考答案|答案与解析|评分标准/,
  /普通高校招生|学业水平考试|招生（春季）|招生考试/,      // 「山东省2026年普通高校招生（春季）考试」
  /^[（(]?\s*第?\s*[ⅠⅡⅢⅣIVX]+\s*卷/,                 // 第Ⅱ卷（非选择题）
  /^[一二三四五六七八九十]+\s*[、.．].*题/,             // 一、选择题：本题共 8 小题
  /^[（(]\s*[一二三四五六七八九十]+\s*[)）]/,
  /^卷\s*[一二三四五六七八九十ⅠⅡⅢⅣ\d]/,                // 卷一（选择题，共50分）
  /^\d{4}\s*年/,                                        // 卷名：「2027年山东单招数学专项训练」
  /(专项训练|模拟卷|真题集|暑假作业|寒假作业|复习讲义|考点精讲)/,
];

// 解析区的开头（语文/英语解析版的标准格式）：从这里到下一个大题之前都不该进题
const ANSWER_START = /^【(详解|分析|解析|答案|点睛|点评|解答|小问|导语)】/;
// 只有「一、二、三」这种大题标题才算回到题目区。
// 不能用题号行来跳出：解析版里主观题答案是连着写的（"25. 排比句式…" "26. ①交代了…"），
// 每行都带题号，一遇到题号就跳出会把整段答案全报成「漏读的题干」。
const SECTION_START = /^\s*[一二三四五六七八九十]+\s*[、.．]/;

/**
 * 逐行标注哪些行属于「题目区」（相对解析区/卷头）。
 * uncoveredText 和 sourceQuestionNos 共用同一套判定，避免两处口径漂移——
 * 尤其不能用题号行当解析区的出口：解析版里主观题答案自带 "25." "26." 编号，
 * 一遇题号就跳出会把整段答案误当题干（实测 123 条假警报）。
 * @returns {{inAnswer:boolean[], hardFrom:number}} inAnswer[i]=true 表示这行是解析/答案区
 */
function answerRegion(lines = []) {
  const list = Array.isArray(lines) ? lines : [];
  const inAnswer = new Array(list.length).fill(false);
  let inAns = false;
  let hardFrom = -1;
  for (let i = 0; i < list.length; i += 1) {
    const text = String(list[i] ?? '').trim();
    if (/参考答案|评分要点|答案与解析|评分标准/.test(text) && hardFrom < 0) hardFrom = i;
    if (hardFrom >= 0) { inAnswer[i] = true; continue; }
    if (ANSWER_START.test(text)) inAns = true;
    else if (SECTION_START.test(text)) inAns = false;
    inAnswer[i] = inAns;
  }
  return { inAnswer, hardFrom };
}

/**
 * 原文「题目区」里真实出现的题号（按原卷顺序、去重）。
 * 和旧的 countSourceNos 不同：只数题目区，解析区的 "25." "26." 不算——
 * 这是题数差从「代理值」改成「真实缺题」的基础。拆分题 "12-2" 归到 12。
 * @param {string[]} lines 切题用的行数组（splitPaper 的 lines）
 * @returns {{numbers:number[], checked:boolean}} checked=false 表示没行数据
 */
export function sourceQuestionNos(lines = []) {
  const list = Array.isArray(lines) ? lines : [];
  if (!list.length) return { numbers: [], checked: false };
  const { inAnswer, hardFrom } = answerRegion(list);
  // 第一道题之前的卷头/前言不算（和 uncoveredText 的 firstCovered 同口径）
  const firstNo = list.findIndex((t, i) => !inAnswer[i] && /^\s*\d{1,3}\s*[.．、](?!\d)/.test(String(t ?? '')));
  const seen = new Set();
  const numbers = [];
  for (let i = 0; i < list.length; i += 1) {
    if (inAnswer[i] || i < firstNo) continue;
    const m = String(list[i] ?? '').match(/^\s*(\d{1,3})\s*[.．、](?!\d)/);
    if (!m) continue;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n < 1 || seen.has(n)) continue;
    seen.add(n);
    numbers.push(n);
  }
  return { numbers, checked: true, hardFrom };
}

/**
 * 被切题结果漏掉的正文行。
 * @param {string[]} lines     切题用的行数组（splitPaper 的 lines）
 * @param {Array}    questions 切出来的题（要带 lineStart / lineEnd，含端点）
 * @returns {{total:number, covered:number, uncovered:{index:number,text:string}[], checked:boolean}}
 */
export function uncoveredText(lines = [], questions = []) {
  const list = Array.isArray(lines) ? lines : [];
  const out = { total: list.length, covered: 0, uncovered: [], checked: list.length > 0 };
  if (!list.length) return out;

  const hit = new Uint8Array(list.length);
  for (const q of questions ?? []) {
    const s = Number(q?.lineStart);
    const e = Number(q?.lineEnd);
    if (!Number.isFinite(s)) continue;
    // lineEnd 是含端点的；老数据可能缺，至少盖住起始行
    const from = Math.max(0, Math.min(list.length - 1, s));
    const to = Math.max(from, Math.min(list.length - 1, Number.isFinite(e) ? e : s));
    for (let i = from; i <= to; i += 1) hit[i] = 1;
  }
  out.covered = hit.reduce((n, v) => n + v, 0);

  const { inAnswer } = answerRegion(list);
  const firstCovered = hit.indexOf(1);
  for (let i = 0; i < list.length; i += 1) {
    const text = String(list[i] ?? '').trim();
    if (inAnswer[i]) continue;              // 解析区本来就不进题，不算漏
    if (hit[i]) continue;
    if (firstCovered < 0 || i < firstCovered) continue;
    if (!looksLikeBody(text)) continue;
    out.uncovered.push({ index: i, text: text.length > 60 ? `${text.slice(0, 60)}…` : text });
  }
  return out;
}

/** 这行像不像题干正文（宁可漏报，不要刷屏） */
export function looksLikeBody(text = '') {
  // 行首常挂着 [[IMG:0]][[IMG:1]]（四图题一行四张），判定前先剥掉
  const s = String(text ?? '').replace(/\[\[(?:IMG|TBL):\d+\]\]/g, '').trim();
  if (s.length < 12) return false;
  // 剥完占位符什么都不剩的行不是文字
  if (!s) return false;
  // 必须真有中文，纯公式、纯符号、纯选项字母都不是「漏读的正文」
  if (!/[\u4e00-\u9fa5]/.test(s)) return false;
  if (NOT_BODY.some((re) => re.test(s))) return false;
  // 整行只有「A．B．C．D．」这种选项骨架
  if (/^([A-H]\s*[.．、:：)）]\s*){2,}$/.test(s)) return false;
  return true;
}

/** 一句话，给 warnings 用 */
export function coverageLine(cov) {
  if (!cov?.checked || !cov.uncovered?.length) return '';
  const first = cov.uncovered[0];
  const rest = cov.uncovered.length > 1 ? `，另有 ${cov.uncovered.length - 1} 行` : '';
  return `有 ${cov.uncovered.length} 行原文没进任何题，像是「${first.text}」${rest}`;
}
