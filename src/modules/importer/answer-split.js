// 从 importer/index.js 拆出：答案段切割
/* ---------------- 参考答案 / 解析 ---------------- */

/**
 * 找答案区标题在文本里的起点，找不到返回 -1。
 * 抽出来给 docx 解析器共用：同一份卷里题干图和解析图常带同一个图注题号，
 * 必须先知道哪张落在答案区，才不会把解析补画的辅助点（如第27题的 G）挂进题干。
 */
export function answerHeadStart(text, { includeTaggedAnswerHead = false } = {}) {
  const src = String(text ?? '');
  // A1：强标记只认「独立成行的短标题」。
  // 旧写法是 src.search() 全文首匹配：卷头一句「本卷含参考答案」就能把整份卷子腰斩，
  // 实测 7650 字正文被砍成 55 字、整卷只切出 1 题。
  // 现在要求标记出现在行首（允许前面带《卷名》），且整行不超过 30 字。
  // 允许标题带短后缀，如「参考答案与试题解析」「参考答案（含解析）」；
  // 整行仍限制在 30 字内，卷头说明行（通常更长或不在行首）不会命中。
  // 2026-11-27：真题答案区常写成「2022年参考答案」，年份在标题前面。
  // 只允许 19xx/20xx 年紧贴在关键词前（可带空格），卷头「2027 年模拟卷（本卷含参考答案…）」
  // 的关键词前是「（本卷含」，不会被误判成标题。
  const MARK = /(^|\n)([ \t]*(?:《[^》]{0,40}》)?[ \t]*(?:(?:19|20)\d{2}\s*年\s*)?(?:参考答案|数学答案|试题答案|答案与解析|答案解析|答案速查|试题解析|答案及解析)[^\n]{0,24})(?=\n|$)/g;
  let at = -1;
  for (const m of src.matchAll(MARK)) {
    const line = String(m[2] ?? '').trim();
    if (line.length <= 30) { at = m.index + (m[1]?.length ?? 0); break; }
  }

  // 再找「【答案】」或「答案」单独成行（或后面只跟一串答案）。
  // 关键：题目里夹着的「答案：C」是这道题的答案，不是答案段标题——不能腰斩卷子。
  // 识别独立的「【答案】」标题，避免其后的「1.A 2.B」残留正文并被误切成伪题。
  if (at < 0) {
    const answerHeading = includeTaggedAnswerHead
      ? /(^|\n)[ \t]*(?:【答案】|答案)[ \t]*[:：]?[ \t]*([^\n]*)/g
      : /(^|\n)[ \t]*答案[ \t]*[:：]?[ \t]*([^\n]*)/g;
    for (const m of src.matchAll(answerHeading)) {
      const rest = (m[2] ?? '').trim();
      const pos = m.index + (m[1] ? m[1].length : 0);
      const looksLikeList = rest.length > 0 && /^[\dA-H][\dA-H\s,，.．、:：—\-~～]{1,80}$/.test(rest);
      if (!rest) { at = pos; break; }                       // 光秃秃一行"答案"
      if (looksLikeList) { at = pos; break; }  // "答案：1-5 BCDAB"：后面是一串答案才算
    }
  }
  return at;
}

/**
 * 把"《…》参考答案"之后的部分拆成答案表。
 * 支持两种常见写法：① 题号/答案 两行式表格 ② 逐题 "1．C 【难度】… 【知识点】… 【详解】…"
 * 返回 { body, answers }，body 是答案之前的部分（只切这部分）。
 */
/** 解析独立的「答案解析/【解析】」区：按题号收集解析。 */
function parseNumberedSolutions(text) {
  const src = String(text ?? '');
  const out = {};
  const re = /(?:^|\n)[ \t]*(\d{1,3})\s*[.．、)）]\s*([\s\S]*?)(?=(?:\n[ \t]*\d{1,3}\s*[.．、)）])|$)/g;
  for (const m of src.matchAll(re)) {
    const no = String(m[1]);
    const detail = String(m[2] ?? '').trim()
      .replace(/^【(?:解析|详解)】\s*/, '')
      .replace(/^(?:解析|详解)[:：]\s*/, '').trim();
    if (detail) out[no] = { ...(out[no] ?? {}), solution: detail };
  }
  return out;
}

export function splitAnswerKey(text, { includeTaggedAnswerHead = false } = {}) {
  const src = String(text ?? '');
  // 多卷答案区若分别写明《卷名》参考答案，必须按标题拆成独立答案表，
  // 不能把后一个卷的同号答案覆盖前一个卷。
  const namedHeads = [...src.matchAll(/(^|\n)[ \t]*(《[^》]{1,60}》)[ \t]*(?:(?:19|20)\d{2}\s*年\s*)?(?:参考答案|数学答案|试题答案|答案与解析|答案解析|答案速查|试题解析)[^\n]*/g)];
  if (namedHeads.length) {
    const first = namedHeads[0];
    const body = src.slice(0, first.index + (first[1]?.length ?? 0)).trim();
    const answerKeys = namedHeads.map((head, index) => {
      const contentStart = head.index + head[0].length;
      const next = namedHeads[index + 1];
      const end = next ? next.index + (next[1]?.length ?? 0) : src.length;
      // 去掉原卷名标题，再用统一的【答案】入口解析本段，避免长卷名超过普通标题长度限制。
      const sectionText = src.slice(contentStart, end).trim();
      const isSolutionSection = /(?:答案解析|试题解析)/.test(String(head[0] ?? ''));
      const parsed = isSolutionSection
        ? { answers: parseNumberedSolutions(sectionText) }
        : splitAnswerKey('答案' + String.fromCharCode(10) + sectionText);
      return { title: String(head[2] ?? '').replace(/^《|》$/g, '').trim(), answers: parsed.answers ?? {} };
    });
    return { body, answers: answerKeys.length === 1 ? answerKeys[0].answers : {}, answerKeys };
  }
  let at = answerHeadStart(src, { includeTaggedAnswerHead });
  // P0-A 兜底：整份文档就是答案（开头是「（卷 A）」这类卷别，没有「参考答案」标题）。
  // 判据：≥2 行紧凑区间答案（"1-5：ACBAC"），且几乎没有选项行——真卷子每题都有 A./B./C./D.
  // 实测《24级期末数学试卷A参考答案.docx》正是这种：不兜底则一条答案都取不到。
  let wholeDocKey = false;
  if (at < 0) {
    const rangeHits = (src.match(/\d{1,3}[ \t]*[-—~～至][ \t]*\d{1,3}[ \t]*[:：]?[ \t]*[A-H]{2,}/g) ?? []).length;
    const optionLines = (src.match(/^[ \t]*[A-D][ \t]*[.．、:：)）]/gm) ?? []).length;
    if (rangeHits >= 2 && optionLines <= 1) { at = 0; wholeDocKey = true; }
  }
  if (at < 0) return { body: src, answers: {} };

  const body = src.slice(0, at).trim();
  const key = src.slice(at);

  // A1 通用兜底：切完后正文题号不到原文一半，且被切掉的那段仍像题目正文 → 判定误切，放弃切割。
  // 只对「原文有 ≥3 个题号」动手，短材料不碰；
  // 「参考答案与知识点总结」这类答案专用文档没有独立选项行、且带大量【详解】，不会被误伤。
  const countNos = (s) => (String(s).match(/^\s*\d{1,3}\s*[.．、]/gm) ?? []).length;
  const srcNos = countNos(src);
  const bodyNos = countNos(body);
  const optionLines = (key.match(/^\s*[A-D]\s*[.．、:：)）]/gm) ?? []).length;
  const solutionMarks = (key.match(/【(?:答案|详解|解析|分析|点睛)】/g) ?? []).length;
  if (!wholeDocKey && srcNos >= 3 && bodyNos < srcNos * 0.5 && optionLines >= 2 && solutionMarks < 2) {
    return { body: src, answers: {} };
  }

  const answers = {};

  // ① 题号 / 答案 成对表格
  for (const m of key.matchAll(/题号\s*([\d\s]{1,400}?)答案\s*([A-D\s]{1,200})/g)) {
    const nos = m[1].trim().split(/\s+/).filter(Boolean);
    const ans = m[2].trim().split(/\s+/).filter(Boolean);
    nos.forEach((n, i) => {
      if (ans[i]) answers[n] = { ...(answers[n] ?? {}), answer: ans[i] };
    });
  }

  // ①.5 紧凑 / 区间 / 填空 三种写法
  for (const line of key.split(/\r?\n/)) {
    // 区间写法（"6-10：ABCD" / "1-5 BCDAB"）优先，逐字母铺到区间各题——
    // 必须排在 compactPairs 之前，否则「6-10：ABCD」会被当成"第 10 题答案 ABCD"抢走，
    // 导致 6-9、16-19 整段答案丢失。
    let tookRange = false;
    for (const range of line.matchAll(/(\d{1,3})\s*[-—~～至]\s*(\d{1,3})\s*[:：]?\s*([A-H][A-H\s,，]{1,60})/g)) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      const letters = range[3].replace(/[\s,，]/g, '').split('');
      if (to < from || to - from >= 60) continue;
      letters.forEach((ch, i) => {
        if (from + i <= to) answers[String(from + i)] = { ...(answers[String(from + i)] ?? {}), answer: ch };
      });
      tookRange = true;
    }
    if (tookRange) continue;

    // 紧凑写法：「1.B 2.A」一行多个；多选答案「1. AB 2. CD」也是多字母，一并捕获。
    // 单字母对需 ≥2 个才记录（沿用旧阈值，避免孤立误匹配）；单独的"1. AB"这类多字母
    // 对（多选强信号）即使只有一个也记录。
    const compactPairs = [...line.matchAll(/(\d{1,3})\s*[.．、:：)）]?\s*([A-H]{1,6})/g)];
    if (compactPairs.length >= 2 || (compactPairs.length === 1 && compactPairs[0][2].length >= 2)) {
      for (const m of compactPairs) answers[m[1]] = { ...(answers[m[1]] ?? {}), answer: m[2] };
      continue;
    }

    // 同一行紧凑填空题：21. 2 22. 2π 23. 24. 25. 0（空答案保留空位）
    const seq = [...line.matchAll(/(\d{1,3})\s*[.．、]\s*/g)];
    if (seq.length >= 2 && !/[A-H]\s*[.．、]/.test(line)) {
      for (let i = 0; i < seq.length; i++) {
        const no = seq[i][1];
        const from = seq[i].index + seq[i][0].length;
        const to = i + 1 < seq.length ? seq[i + 1].index : line.length;
        const val = line.slice(from, to).trim();
        if (val && !answers[no]?.answer) answers[no] = { ...(answers[no] ?? {}), answer: val };
      }
      continue;
    }

    // 填空/解答：题号后面直接跟答案（不是单个字母）
    const fill = /^\s*(\d{1,3})\s*[.．、:：)）]\s*(.{1,60})$/.exec(line);
    if (fill && !/^[A-H]$/.test(fill[2].trim()) && !/[（(]\s*\d+\s*分[）)]/.test(fill[2]) && !/【(?:解析|详解)】/.test(fill[2])) {
      const val = fill[2].trim();
      // 「26:解：…」是解答过程不是答案；「23：[[IMG:0]]」是图片占位，都不写进答案
      if (/^(解|证明)\s*[(（:：]/.test(val) || /^\[\[(?:IMG|TBL):\d+\]\]$/.test(val)) continue;
      const no = fill[1];
      if (!answers[no]?.answer) answers[no] = { ...(answers[no] ?? {}), answer: val };
    }
  }

  // ② 逐题解析块：兼容「1.A【解析】…」「21. 2【解析】…」「26. 解：…」和标准【详解】。
  const blocks = key.split(/(?=\n\s*\d{1,3}\s*[.．、])/);
  for (const b of blocks) {
    const head = /^\s*(\d{1,3})\s*[.．、]\s*([\s\S]*)$/.exec(b);
    if (!head) continue;
    const no = head[1];
    const rec = answers[no] ?? {};
    const rest = head[2].trim();

    // 选择题：A【解析】…
    const choice = /^([A-H])(?=\s|【|$|．)/.exec(rest);
    if (choice) rec.answer = choice[1];

    // 填空：2【解析】…；解答题从「解/证明」开始，不算答案
    const markAt = rest.search(/【(?:解析|详解|分析|答案)】/);
    const before = (markAt >= 0 ? rest.slice(0, markAt) : rest).trim();
    if (!rec.answer && before && !/^(?:解|证明)\s*[：:]/.test(before) && before.length <= 40) rec.answer = before;

    const detail = /【(?:解析|详解)】([\s\S]*?)(?=【(?:点睛|难度|知识点)】|$)/.exec(rest);
    if (detail) rec.solution = detail[1].trim();
    else if (/^(?:解|证明)\s*[：:]/.test(rest)) rec.solution = rest;

    const analysis = /【分析】([\s\S]*?)(?=【详解】|【点睛】|$)/.exec(rest);
    if (analysis) rec.analysis = analysis[1].trim();
    const diff = /【难度】\s*([\d.]+)/.exec(rest);
    if (diff) rec.rate = Number(diff[1]);
    const know = /【知识点】\s*([^\n]+)/.exec(rest);
    if (know) rec.knowledge = know[1].trim();

    if (rec.answer || rec.knowledge || rec.solution || rec.analysis) answers[no] = rec;
  }

  // 解析标记被误并进答案时拆开：21. 2【解析】… → answer=2, solution=…
  for (const rec of Object.values(answers)) {
    if (!rec.answer || !/【(?:解析|详解)】/.test(rec.answer)) continue;
    const [ans, ...rest] = rec.answer.split(/【(?:解析|详解)】/);
    rec.answer = ans.trim();
    if (!rec.solution) rec.solution = rest.join('').trim();
  }

  // 独立【解析】区按题号排列时，与前面的答案表按题号合并。
  const standaloneAnalysis = /(?:^|\n)[ \t]*(?:【解析】|【详解】|答案解析|试题解析)[ \t]*(?:\n|$)/.exec(key);
  if (standaloneAnalysis) {
    const section = key.slice(standaloneAnalysis.index + standaloneAnalysis[0].length);
    const solutions = parseNumberedSolutions(section);
    for (const [no, value] of Object.entries(solutions)) {
      answers[no] = { ...(answers[no] ?? {}), ...value };
    }
  }

  return { body, answers, answerKeys: [] };
}

/** 从解析文字里找"故答案为：X / 故填 X / 答案为 X"这类结论（填空题答案常藏在这里） */
export function guessAnswerFromSolution(text) {
  const s = String(text ?? '');
  const re = /(?:故答案为|故填|答案(?:为)?|应填)\s*[:：]?\s*([^\n。；;]{1,40})/g;
  let last = '';
  for (const m of s.matchAll(re)) {
    const v = m[1].trim().replace(/[，,、\s]+$/, '');
    if (v && v.length <= 30) last = v;
  }
  return last;
}

/** 难度：Word 里给的是"得分率"(0~1)，越大越简单 */
export function rateToLevel(rate) {
  if (typeof rate !== 'number') return 'medium';
  if (rate >= 0.8) return 'easy';
  if (rate >= 0.5) return 'medium';
  return 'hard';
}

/** 从「【答案】24. … 25. …」这种连续答案块中按题号拆答案。 */
export function parseInlineAnswerBlocks(text) {
  const src = String(text ?? '');
  const out = {};
  for (const m of src.matchAll(/【答案】([\s\S]*?)(?=【解析】|【详解】|$)/g)) {
    const block = m[1]
      .replace(/([A-D])(?=\d{1,3}\s*[.．、]\s*[A-D])/g, '$1\n')
      .replace(/\s+(?=\d{1,3}\s*[.．、]\s*[A-D])/g, '\n')
      .replace(/\s{2,}(?=\d{1,3}\s*[.．、])/g, '\n');
    const parts = block.split(/(?=^\s*\d{1,3}\s*[.．、])/m);
    for (const part of parts) {
      const hit = /^\s*(\d{1,3})\s*[.．、]\s*([\s\S]*)$/.exec(part);
      if (!hit) continue;
      const no = hit[1]; const val = hit[2].trim();
      if (val) out[no] = val;
    }
  }
  return out;
}
