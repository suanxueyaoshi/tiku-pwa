// 英语卷的答案 / 解析回填（P0-①）
// ---------------------------------------------------------------------------
// 背景（2026-11-14 实测）：英语合成卷尾部追加标准答案区后，
//   · 上层 splitAnswerKey() 不认「【答案】」这种独立标签 → 不剥离、answers 为 {}
//   · 下层 english.js 的 parseQuestionBlock 遇到 ANS_HEAD/ANA_HEAD 直接 continue 丢掉
//   · mkq 产出的 answer/solution 恒为 ''
// 于是答案彻底丢失。语文管线有完整的 ansMap/solMap + 【N题详解】回填，这里照着做一份
// 英语专用、**不改数学/语文共用切分逻辑**的实现。
//
// 支持的答案区写法（都在卷末，题目正文之后）：
//   【答案】
//   1. B  2. C  3. A          逐题紧凑（字母 / 单词 / 短语）
//   1-5 BCDAB  6-10 CDBAC    区间紧凑
//   41. Where  42. That      语法填空 / 补全对话的词答案
//   【解析】/【详解】
//   1. B。考查情景交际。      逐题解析（答案+解析同一行）
//   【3题详解】考查定语从句   指定题号的详解
//   One possible version: ... 书面表达范文（归到 writing 题的解析）
// ---------------------------------------------------------------------------

/** 答案区起始标签行：纯标签，或标签后直接跟一串紧凑答案 */
const KEY_HEAD = /^[ \t]*(?:【(?:参考)?答案】|【答案与解析】|【答案解析】|参考答案|答案与解析|答案解析|答案速查|答案)[ \t]*[:：]?[ \t]*(.*)$/;
const SOL_HEAD = /^[ \t]*(?:【(?:解析|详解|试题解析)】|解析|详解|试题解析)[ \t]*[:：]?[ \t]*(.*)$/;
const DETAIL_N = /^【\s*(\d{1,3})\s*题详解】\s*(.*)$/;
const WRITING_SAMPLE = /^(?:One possible version|范文|参考范文)\s*[:：]?\s*(.*)$/i;
/** 区间答案：1-5 BCDAB / 6～10：CDBAC */
const RANGE_ANS = /^(\d{1,3})\s*[-—~～至]\s*(\d{1,3})\s*[:：]?\s*([A-Ha-h]{2,})\s*$/;
/** 逐题答案行里的锚点： "1. B  2. C" / "41. Where" */
const NO_ANCHOR = /(\d{1,3})\s*[.．、)）]\s*/g;

function clean(s) {
  return String(s ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

/** 这一行是不是「答案区标题」而不是题目里夹着的「答案：C」 */
function isKeyHead(line) {
  const m = KEY_HEAD.exec(line);
  if (!m) return false;
  const rest = clean(m[1]);
  if (!rest) return true;
  // 后面跟的是一串紧凑答案（含多个题号或连续字母）才算标题；区间型单独放行
  const compact = /^[\dA-Ha-h][\dA-Ha-h\s,，.．、:：;；—\-~～]{2,}$/.test(rest)
    && /(?:^|\s)\d{1,3}\s*[.．、)）]/.test(rest);
  const ranged = /^\d{1,3}\s*[-—~～至]\s*\d{1,3}/.test(rest);
  return compact || ranged;
}

/**
 * 把原文行切成「正文」与「卷末答案区」。
 * 只认位于全文后 1/3 的答案标题，避免把卷头说明或题目里的「答案：C」误判成答案区。
 * @returns {{ bodyLines: string[], keyLines: string[], found: boolean }}
 */
export function splitEnglishAnswerSection(lines) {
  const arr = Array.isArray(lines) ? lines.map(clean) : [];
  let at = -1;
  const from = Math.floor(arr.length * 0.6);
  for (let i = from; i < arr.length; i += 1) {
    if (isKeyHead(arr[i]) || SOL_HEAD.test(arr[i])) { at = i; break; }
  }
  if (at < 0) return { bodyLines: arr, keyLines: [], found: false };
  return { bodyLines: arr.slice(0, at), keyLines: arr.slice(at), found: true };
}

/** 从 "1. B。考查…" 这类段里取出答案 token（字母 / 单词 / 短语） */
function answerToken(text) {
  const s = clean(text);
  // 单选字母（后面常跟句号或中文说明）
  const letter = /^([A-Ha-h])\s*(?:[.。、,，;；:：]|\s|$)/.exec(s);
  if (letter) return letter[1].toUpperCase();
  // 词/短语：取到第一个中文标点、句号或连续空格前
  const m = /^([^\s.。、,，;；:：!！?？]+(?:\s+[^\s.。、,，;；:：!！?？]+){0,3})/.exec(s);
  return m ? clean(m[1]) : '';
}

/**
 * 解析答案区，产出 { ansMap, solMap }（key 是题号字符串）。
 * 保守原则：拿不准的不猜；解析文字不带答案时只进 solMap。
 */
export function parseEnglishAnswerLines(keyLines) {
  const ansMap = new Map();
  const solMap = new Map();
  const putAns = (no, v) => { if (v) ansMap.set(String(no), String(v)); };
  const putSol = (no, v) => {
    const t = clean(v);
    if (!t) return;
    const k = String(no);
    solMap.set(k, solMap.has(k) ? `${solMap.get(k)}\n${t}` : t);
  };
  let mode = '';
  let writingSample = [];

  for (const raw of Array.isArray(keyLines) ? keyLines : []) {
    const line = clean(raw);
    if (!line) continue;

    const kh = KEY_HEAD.exec(line);
    if (kh && isKeyHead(line)) {
      mode = 'answer';
      if (clean(kh[1])) parseAnswerBody(kh[1], putAns);
      continue;
    }
    const sh = SOL_HEAD.exec(line);
    if (sh && !/^【\s*\d+\s*题详解】/.test(line)) {
      mode = 'solution';
      if (clean(sh[1])) parseSolutionBody(sh[1], putSol, putAns);
      continue;
    }
    const dn = DETAIL_N.exec(line);
    if (dn) { mode = 'solution'; putSol(Number(dn[1]), dn[2]); continue; }
    const ws = WRITING_SAMPLE.exec(line);
    if (ws) { mode = 'writing'; if (clean(ws[1])) writingSample.push(ws[1]); continue; }

    if (mode === 'writing') { writingSample.push(line); continue; }
    if (mode === 'answer') parseAnswerBody(line, putAns);
    else if (mode === 'solution') parseSolutionBody(line, putSol, putAns);
  }
  return { ansMap, solMap, writingSample: writingSample.join('\n').trim() };
}

/** 一行紧凑答案：区间型、逐题型、或纯字母串 */
function parseAnswerBody(line, putAns) {
  const s = clean(line);
  if (!s) return;
  const range = RANGE_ANS.exec(s);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    const letters = range[3].toUpperCase();
    if (b >= a && b - a + 1 === letters.length) {
      for (let i = 0; i < letters.length; i += 1) putAns(a + i, letters[i]);
      return;
    }
  }
  // 逐题锚点："1. B  2. C  3. A" / "41. Where  42. That"
  const hits = [...s.matchAll(NO_ANCHOR)];
  if (hits.length >= 2 || (hits.length === 1 && hits[0].index === 0)) {
    for (let i = 0; i < hits.length; i += 1) {
      const no = Number(hits[i][1]);
      const start = hits[i].index + hits[i][0].length;
      const end = i + 1 < hits.length ? hits[i + 1].index : s.length;
      putAns(no, answerToken(s.slice(start, end)));
    }
    return;
  }
  // 单个锚点："1. B" 或区间后的余料
  const one = /^(\d{1,3})\s*[.．、)）]\s*(.+)$/.exec(s);
  if (one) putAns(Number(one[1]), answerToken(one[2]));
}

/** 一行解析："1. B。考查…" → 顺便补答案 + 解析；"【3题详解】…" 由调用方分派 */
function parseSolutionBody(line, putSol, putAns) {
  const s = clean(line);
  if (!s) return;
  const one = /^(\d{1,3})\s*[.．、)）]\s*(.+)$/.exec(s);
  if (one) {
    const no = Number(one[1]);
    putSol(no, one[2]);
    // 解析行常常自带答案（"1. B。考查…"），答案区没给时顺手补上；
    // 只认开头单个字母，避免把 "1. B 与 C 都对" 误当成答案。
    const lead = /^([A-Ha-h])\s*[.。、,，;；:：]/.exec(one[2]);
    if (lead && putAns) putAns(no, lead[1].toUpperCase());
  }
  // 没有题号的散行解析：归到上一个题号由调用方处理，这里不猜
}

/**
 * 把解析结果回填到题目数组（就地写回，不改题数）。
 * @param {Array} questions splitPaperEnglish 的产出
 * @param {{ansMap:Map, solMap:Map, writingSample:string}} parsed
 */
export function backfillEnglishAnswers(questions, parsed) {
  const list = Array.isArray(questions) ? questions : [];
  const { ansMap, solMap, writingSample } = parsed ?? {};
  let filledAnswers = 0;
  let filledSolutions = 0;
  for (const q of list) {
    const no = String(q.no ?? '').trim();
    if (!q.answer && ansMap?.has(no)) { q.answer = String(ansMap.get(no)); filledAnswers += 1; }
    if (!q.solution && solMap?.has(no)) { q.solution = String(solMap.get(no)); filledSolutions += 1; }
    // 书面表达：范文进解析，答案可留空（行业质检规范允许答案写「略」但解析必填）
    if (q.type === 'writing' && writingSample && !q.solution) {
      q.solution = `【范文】\n${writingSample}`;
      filledSolutions += 1;
    }
  }
  return { filledAnswers, filledSolutions };
}
