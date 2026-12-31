// 规则切题（从 importer/index.js 拆出，2026-11-23）
// 纯规则切题：文本 → { title, questions }，不含 AI、不写库、不依赖 data/auth。
// importer/index.js 保留门面再导出，外部 importer.splitPaper / importer.shouldKeepDuplicateNos 路径不变。

import { detectSubject, profileOf, looksLikeHeading, cutSubjectTag } from './profiles.js';
import { finalizeSplit } from './coverage.js';
import { splitPaperChinese } from './chinese.js';
import { splitPaperEnglish } from './english.js';
import { parseInlineAnswerBlocks, splitAnswerKey } from './answer-split.js';
import { findNextPaperBoundary, cleanPaperTitle } from './paper-boundaries.js';

// 题号 = 数字 + 标点 + 后面不能紧跟数字。
// 不加 (?!\d) 的话，表格里的小数 "0.25" 会被当成"第 0 题、题干 25"，
// 一道分布列题会被切成四道垃圾题（真实卷子踩过这个坑）。
const NUM_LINE = /^\s*(\d{1,3})\s*[.、．)）]\s*(?!\d)(.*)$/;
const GROUP_LINE = /^\s*(?:[一二三四五六七八九十]+\s*[、.．]|第[一二三四五六七八九十]+部分)\s*(.*)$/;
const OPT_LETTER = /([A-H])\s*[.．、:：)）]\s*/g;
const ANS_LINE = /^\s*(?:【答案】|答案[:：]?)\s*(.*)$/;
const ANA_LINE = /^\s*(?:【解析】|解析[:：]?|【详解】|详解[:：]?)\s*(.*)$/;
const SCORE_RE = /[（(]\s*(\d{1,3})\s*分\s*[）)]/;

/** 这些行不是题目：卷头、注意事项、页脚、考生信息 */
const NOISE = [
  /^(注意事项|考生须知|密封线|绝密|机密)/,
  /考试时间|答题时间|满分\s*[:：]|共\s*\d+\s*页|第\s*\d+\s*页/,
  /考生务必将|用铅笔把|用黑色签字笔|写在答题卡|答案标号涂黑/,
  /^(姓名|班级|学号|考号|准考证号)\s*[:：_]/, 
  /考试科\s*目|座位号|监考|登分|核分/,          // 页眉页脚常混进正文（"考试科目： 班级： 姓名："）
  /本试卷分|本次考试|凡使用计算器|最后结果精确|考生清|请将本试卷|答题卡一并交回/,
  /^[\d\s]+$/,                                  // 纯数字（页码）
];

const isNoise = (line) => NOISE.some((re) => re.test(line));

/** 卷名：短、且像"某某考试/试卷" */
function looksLikeTitle(line) {
  return line.length <= 40 && /(试卷|考试|月考|期中|期末|模拟|调研|联考|测评|练习题)/.test(line);
}


/**
 * 找出"真选项"的位置。
 * 关键：只认行首/空白/括号后面的 A、B、C、D，而且必须从 A 开始、字母连续。
 * 这样 "角 A、B、C 的对边" 就不会被误当成选项。
 */
function optionHits(line) {
  const hits = [];
  for (const m of line.matchAll(OPT_LETTER)) {
    const idx = m.index;
    const prev = idx > 0 ? line[idx - 1] : '';
    // 允许：行首、空白、括号、中文（很多卷子写成"锐角三角形B．直角…"没有空格）
    // 不允许：顿号/逗号/句号后面（否则"角 A、B、C"会被误当成选项）
    // 允许的前一个字符：行首、空白、各种括号（含全角〕］】）、中文（顿号逗号除外）
    // 允许的前一个字符：空白、括号、引号、数字、}、$，以及数学符号（° π √ 等）
    const okPrev = idx === 0
      || /[\s（(【〔［「『"'〕］】）)」』$}0-9°π√±×÷·,、;；\]]/.test(prev)
      || (/[\u4e00-\u9fa5]/.test(prev) && !/[、，。：；]/.test(prev));
    if (!okPrev) continue;
    hits.push({ letter: m[1], index: idx });
  }
  if (hits.length < 4) {
    // 紧凑选项：A.A⊆BB.A⊇BC.A∈BD.A∉B（选项正文末尾直接贴下一个选项）
    const loose = [...line.matchAll(OPT_LETTER)];
    if (loose.length >= 2 && loose.length > hits.length) {
      let seq = true;
      for (let i = 1; i < loose.length; i += 1) {
        if (loose[i][1].charCodeAt(0) !== loose[i - 1][1].charCodeAt(0) + 1) { seq = false; break; }
      }
      if (seq) return loose.map((m) => ({ letter: m[1], index: m.index }));
    }
  }
  // 不要求从 A 开始：选项可能被拆成两行（上一行 A、B，这一行 C、D）
  for (let i = 1; i < hits.length; i++) {
    if (hits[i].letter.charCodeAt(0) !== hits[i - 1].letter.charCodeAt(0) + 1) return null;
  }
  return hits;
}

/** 一行里塞了多个选项 → 拆开 */
function splitInlineOptions(line) {
  const hits = optionHits(line);
  if (!hits) return null;
  const out = [];
  for (let i = 0; i < hits.length; i++) {
    const start = hits[i].index;
    const end = i + 1 < hits.length ? hits[i + 1].index : line.length;
    const seg = line.slice(start, end).trim();
    if (seg.replace(/^[A-H]\s*[.．、:：)）]\s*/, '').trim()) out.push(seg);
  }
  return out.length >= 2 ? out : null;
}

/** 从题干到下一题之前的整段里，重新捞 A-D 选项（PDF 跨行/跨栏兜底） */
function looseOptions(seg) {
  const s = String(seg ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const re = /([A-D])\s*[.．、:：)）]\s*([\s\S]*?)(?=(?:[A-D]\s*[.．、:：)）])|$)/g;
  const out = [];
  for (const m of s.matchAll(re)) {
    const body = m[2].trim();
    out.push(body ? `${m[1]}. ${body}` : `${m[1]}. （原卷公式/图形）`);
  }
  if (out.length >= 3) {
    const map = new Map(out.map((o) => [o[0], o]));
    const fixed = ['A', 'B', 'C', 'D'].map((l) => map.get(l) ?? `${l}. （原卷公式/图形）`);
    if (fixed.filter((o) => !/（原卷公式\/图形）/.test(o)).length >= 3) out.splice(0, out.length, ...fixed);
  }
  if (out.length < 4) return null;
  const tail = out.slice(-4);
  const letters = tail.map((o) => o[0]).join('');
  return letters === 'ABCD' ? tail : null;
}

function cleanGroup(text) {  // "选择题：本题共 8 小题，每小题 5 分，共 40 分" → "选择题"
  const cut = text.split(/[：:]/)[0].trim();
  return cut || text.trim();
}

function guessType(stem, options, group = '', subject = 'math') {
  const t = String(stem ?? '');
  if (subject === 'chinese') {
    if (/作文/.test(t)) return 'essay';
    if (/文言文|文言实词|文言虚词|翻译|断句/.test(t + group)) return 'wenyan';
    if (/现代文|论述类|文学类|实用类/.test(t + group)) return 'modern';
    if (/共5个小题/.test(group) && (options ?? []).length < 2) return 'modern';
    if (/古诗|诗歌|意象|鉴赏/.test(t + group)) return 'poem';
    if (/默写|补写出/.test(t)) return 'dictation';
    if ((options ?? []).length >= 2) return 'choice';
    return 'fill';
  }
  if (subject === 'english') {
    if (/听力|listening/i.test(t + group)) return 'listening';
    if (/作文|书面表达|writing/i.test(t)) return 'writing';
    if (/完形|cloze/i.test(t + group)) return 'cloze';
    if (/七选五|seven/i.test(t + group)) return 'seven';
    if (/语法填空|grammar/i.test(t + group)) return 'grammar';
    if (/改错|correction/i.test(t + group)) return 'correction';
    if (/阅读|reading/i.test(t + group)) return 'reading';
    if ((options ?? []).length >= 2) return 'choice';
    return 'fill';
  }
  // ---- 数学分支 ----
  // 1) 选项优先：有 2+ 个选项一定是选择题 / 多选题（图缺失时也按分组判断是否多选）
  //    分组标签（章节标题）含"多选/多项"即判 multi——很多卷子只在"二、多项选择题"
  //    这个大标题里写"多选"，每道题题干并不写，旧逻辑只看题干会漏判成 choice。
  if (options.length >= 2) {
    if (/多选|多项符合|至少有两项|不唯一/.test(stem) || /多选|多项/.test(group)) return 'multi';
    return 'choice';
  }
  // 2) 内容强信号：多小问 (1)(2) / 证明——压过错位的分组标签。
  //    实测：简答题头排在题前时，题会继承到错误的"填空题"分组，但带 (1)(2)
  //    小问的必为解答题，含"证明/求证"的绝不可能是填空或判断，故先于分组判定。
  if (/[（(]\s*1\s*[）)][\s\S]*[（(]\s*2\s*[）)]/.test(stem)) return 'solve';
  if (/(证明|求证)/.test(stem)) return 'solve';
  // 3) 分组标签（内容无强信号时采用，仍是主要依据）
  if (/选择/.test(group)) {
    if (/多选|多项符合|至少有两项|不唯一/.test(stem) || /多选|多项/.test(group)) return 'multi';
    return 'choice';
  }
  if (/填空/.test(group)) return 'fill';
  if (/判断/.test(group)) return 'judge';
  if (/简答|解答|综合|计算|证明|应用/.test(group)) return 'solve';
  // 4) 弱内容信号：填空空位
  if (/(____|＿{2,}|（\s*）|\(\s*\))/.test(stem)) return 'fill';
  // 5) 兜底
  if (/(证明|解答|计算|求.{0,8}(值|范围|方程|解析式))/.test(stem)) return 'solve';
  if (/(判断|说法是否正确)/.test(stem)) return 'judge';
  return 'fill';
}

/**
 * 答案驱动的题型纠正：很多多选卷子既不写"多选"字样、分组标题也不标，
 * 唯一可靠信号是答案本身是 2+ 个字母（"AB"/"ACD"）。切题时还拿不到答案，
 * 所以在答案回填后调用本函数——choice 且答案为多字母则升级成 multi。
 * 只在 choice→multi 方向升级，绝不把其他题型降级。
 */
export function upgradeTypeByAnswer(type, answer) {
  if (type === 'choice' && /^[A-Ha-h]{2,}$/.test(String(answer ?? '').trim())) return 'multi';
  return type;
}

/* ---------------- 主函数 ---------------- */

/**
 * A2：这段文字是不是「章节 / 多套卷」——题号会反复从 1 重启。
 * 是的话必须保留重号，否则默认去重会把后面每个章节的同号题全吞掉。
 * 规整整卷题号单调不回退，保持去重，避免把重复题放进来。
 */
export function shouldKeepDuplicateNos(rawText) {
  const nos = [...String(rawText ?? '').matchAll(/^\s*(\d{1,3})\s*[.．、]/gm)]
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 200);
  let restarts = 0;
  for (let i = 1; i < nos.length; i += 1) {
    if (nos[i] <= 2 && nos[i] < nos[i - 1]) restarts += 1;
  }
  return restarts >= 1;
}

/**
 * 把一段"试卷文本"切成题目。
 * 返回 { title, questions: [{ no, group, stem, options[], answer, solution, type, score, warn? }] }
 */
export function splitPaper(rawText, { subject = 'auto', dedupeByNo } = {}) {
  // 学科路由（防窜用）：语文卷走专用管线（材料组/集中答案/详解回填，见 chinese.js），
  // 数学、英语及其它科目完全走下面的原逻辑，一行不改。
  const resolvedSubject = subject === 'auto' ? detectSubject(rawText) : subject;
  if (resolvedSubject === 'chinese') {
    return finalizeSplit(splitPaperChinese(rawText), 'chinese');
  }
  // 英语卷走专用管线（材料组/多篇章/行内填空，见 english.js）；数学及其它科目走下面的原逻辑，一行不改。
  if (resolvedSubject === 'english') {
    return finalizeSplit(splitPaperEnglish(rawText), 'english');
  }
  // 输入契约：切题器入口自己先摘卷末答案区，不再指望每个调用方都记得。
  // 实测同一份卷：喂全文切 58 题（后 29 条是答案题号碎片），先摘答案区切 29 题。
  // 语文/英语在上面已走各自的专用管线（自带答案回填），这里只管数学及其它。
  // 外层 importDocx/createDrafts 仍会摘一次拿 answers，这里幂等，不会重复切。
  const srcText = String(rawText ?? '');
  const { body: cutBody, answers: answerKey } = splitAnswerKey(srcText, { includeTaggedAnswerHead: true });
  const answerBlockRemoved = cutBody !== srcText;
  const profile = profileOf(resolvedSubject, cutBody);
  // P0：切题档位（可能物理/化学/通用）不等于可入库科目，打标签统一收口
  const tag = cutSubjectTag(profile.id);
  // Word 里常见：两道题挤在同一段（"33.…   34.…"），先按"连续空格 + 题号"拆行
  const lines = String(cutBody ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .flatMap((l) => l.split(/(?=\s{3,}\d{1,3}\s*[.．、])/))
    .map((l) => l.trim())
    .filter((l) => l !== '');

  // A8：即使每套卷只有一道题，题号也可能始终是 1、1、1，没有「题号下降重启」。
  // 先依据真实卷头扫描已确认的跨卷边界；只要题目之后出现有效新卷边界，就必须保留重号。
  // 不能仅靠题号是否下降判断，否则会把后续卷头吞进上一题并把同号题去重。
  let hasPaperBoundaryAfterQuestion = false;
  let sawQuestionBeforeBoundary = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (sawQuestionBeforeBoundary && findNextPaperBoundary(lines, i)) {
      hasPaperBoundaryAfterQuestion = true;
      break;
    }
    if (NUM_LINE.test(lines[i])) sawQuestionBeforeBoundary = true;
  }

  // A2：调用方没显式指定时，按题号重启或已确认的多卷边界决定是否保留重号。
  // 显式传 true/false 的旧调用（如「章节模式」）行为完全不变。
  const keepDuplicateNos = dedupeByNo === undefined
    ? (shouldKeepDuplicateNos(cutBody) || hasPaperBoundaryAfterQuestion)
    : !dedupeByNo;
  const questions = [];
  let title = '';
  let cur = null;
  let group = '';
  let groupScore = null;   // 分组说明里的「每小题 N 分」
  let mode = 'stem';      // stem | options | answer | analysis
  let sawNumber = false;
  let awaitingPaperQuestion = false; // 识别新卷后，卷头说明只跳过，不得生成无题号草稿
  // 来源页码：createDrafts 依 pageStarts 在每页首行注入 [[PAGE:n]]。
  // 用「最近一个标记」给其后切出的题打页码，避免拿正文行号去套全文行号而错位。
  let pageMark = null;
  const preamble = [];        // 题号出现之前的卷头文字
  const pendingImages = [];   // 整行只有图时，先攒着，挂到下一道题
  const paperBoundaries = []; // 汇编中检测到的下一套试卷边界（保留全部题目，不静默删卷）

  const push = () => {
    if (!cur) return;
    let stem = cur.stemLines.join('\n').trim();
    // 归一空白：Word 复制常把填空空位变成大段空格（"f(x) =     ，   ，则…"），
    // 折叠成单空格，避免题干显示破碎（#4）
    stem = stem.replace(/[ \t]{2,}/g, ' ').replace(/\n{2,}/g, '\n');
    // 没题号、只有一两个符号的残片，不要当题
    if (!cur.no && stem.replace(/\[\[IMG:\d+\]\]/g, '').trim().length <= 4) return;
    let score = null;
    const m = SCORE_RE.exec(stem);
    if (m) { score = Number(m[1]); stem = stem.replace(SCORE_RE, '').trim(); }

    // 兜底：答案/解析区的残留不要当成题目
    const isAnswerWaste = /^\s*【(分析|详解|点睛|难度|知识点)】/.test(stem) || /^\s*故选/.test(stem);
    if ((stem || cur.options.length) && !isAnswerWaste && stem.replace(/\[\[IMG:\d+\]\]/g, '').length >= (profile.minStem ?? 0)) {
      // 选项文字为空（原文里选项是公式图片）→ 给个占位，别让老师以为丢了
      if (cur.options.length > 0 && cur.options.length < 4) {
        const fix = looseOptions(lines.slice(cur.lineStart, cur.lineEnd + 1).join('\n'));
        if (fix) cur.options = fix;
      }
      if (cur.options.length > 4 && !cur.options.some((o) => /\[\[IMG:\d+\]\]/.test(o))) {
        const tail = cur.options.slice(-4).map((o) => String(o).match(/^([A-H])/)?.[1]);
        if (tail.join('') === 'ABCD') cur.options = cur.options.slice(-4);
      }
      const hasImg = /\[\[IMG:\d+\]\]/.test(stem) || cur.options.some((o) => /\[\[IMG:\d+\]\]/.test(o));
      const opts = cur.options.map((o) => {
        const body = String(o).replace(/^[A-H]\s*[.．、:：)）]\s*/, '').trim();
        if (body) return o;
        const mark = hasImg ? '（见图）' : '（空）';
        return String(o).replace(/^([A-H])\s*[.．、:：)）]/, (m, letter) => `${letter}. ${mark}`);
      });

      questions.push({
        lineStart: cur.lineStart,
        lineEnd: cur.lineEnd,
        no: cur.no, group, stem, options: opts,
        subject: tag.subject, subjectRaw: tag.subjectRaw,
        answer: cur.answer.join('\n').trim(),
        solution: cur.analysis.join('\n').trim(),
        type: guessType(stem, cur.options, group, profile.id),
        score: cur.score ?? score ?? groupScore,
        // 页码由紧邻题号前的 [[PAGE:n]] 标记给出（createDrafts 注入）。
        // 没有标记时留 null，交给 createDrafts 的 pageAt 兜底，不用假页码。
        page: cur.page ?? null,
      });
    }
    cur = null;
  };

  let lastNo = 0;   // 上一题题号：用来认出"16.361°"这种题号后紧跟数字
  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const raw = lines[lineNo];
    const line = raw.trim();
    if (!line) { if (cur && mode === 'stem') cur.stemLines.push(''); continue; }

    // 图片占位符 [[IMG:n]] 不参与"是不是题号"的判断，但要跟着题走
    const marks = line.match(/\[\[IMG:\d+\]\]/g) ?? [];
    const bare = marks.length ? line.replace(/\[\[IMG:\d+\]\]/g, '').trim() : line;
    // 整行只有图：如果已经在某道题里（图在题干和选项之间），就挂当前题；否则挂下一题
    if (!bare) {
      if (cur) cur.stemLines.push(marks.join(''));
      else pendingImages.push(...marks);
      continue;
    }

    // [[PAGE:n]] 是 createDrafts 注入的来源页码标记，不是题干内容。
    // 记成「最近页码」，后面切出的题用它标注来源页；不进 stem、不新建题。
    const pm = /^\[\[PAGE:(\d+)\]\]$/.exec(bare);
    if (pm) { pageMark = Number(pm[1]); continue; }

    // 汇编分界必须在普通噪声/题干兜底之前识别，否则新卷标题会挂到上一题末尾。
    // 仅在已有题目、且后续首个题号确认为 1 时触发；不删除新卷题目。
    if (sawNumber && cur) {
      const boundary = findNextPaperBoundary(lines, lineNo);
      if (boundary) {
        const previousNo = String(cur.no ?? '');
        push();
        paperBoundaries.push({ ...boundary, previousQuestionNo: previousNo });
        lineNo = boundary.titleEndLine;
        awaitingPaperQuestion = true;
        group = '';
        groupScore = null;
        lastNo = 0;
        mode = 'stem';
        continue;
      }
    }

    if (isNoise(bare)) continue;
    if (awaitingPaperQuestion) {
      const section = GROUP_LINE.exec(bare);
      if (section && !NUM_LINE.test(bare)) {
        group = cleanGroup(section[1]);
        const gs = /每小题\s*(\d{1,3})\s*分/.exec(section[1]);
        groupScore = gs ? Number(gs[1]) : null;
        continue;
      }
      if (!NUM_LINE.test(bare)) continue; // 新卷卷头说明不属于上一题，也不是一道无题号题
      awaitingPaperQuestion = false;
    }
    if (!cur && looksLikeHeading(bare, profile)) { group = bare; continue; }
    if (!title && !cur && looksLikeTitle(bare)) { title = bare; continue; }

    const g = GROUP_LINE.exec(bare);
    if (g && !NUM_LINE.test(bare)) {
      push();
      group = cleanGroup(g[1]);
      const gs = /每小题\s*(\d{1,3})\s*分/.exec(g[1]);
      groupScore = gs ? Number(gs[1]) : null;
      continue;
    }

    // 行首正好是"下一题的号" → 一定是新题（哪怕写成 16.361°，别当小数）
    const seq = /^(\d{1,3})\s*[.．、]/.exec(bare);
    const isNext = seq && lastNo && Number(seq[1]) === lastNo + 1;
    const n = isNext ? [seq[0], seq[1], bare.slice(seq[0].length)] : NUM_LINE.exec(bare);
    if (n && !/^\s*[A-H]\s*[.．、]/.test(bare)) {
      // 2026-11-27：Word 常把上一题的图贴到下一题题号前（原文「[[IMG:8]]12、已知角…」）。
      // marks 里混着两题的图，行首那几张必须先还给上一题，否则第 11 题没图、第 12 题多一张。
      const head = /^((?:\[\[IMG:\d+\]\])+)/.exec(line)?.[1] ?? '';
      const headCount = head ? (head.match(/\[\[IMG:\d+\]\]/g) ?? []).length : 0;
      const ownMarks = headCount ? marks.slice(headCount) : marks;
      if (head && cur) cur.stemLines.push(head);
      push();
      sawNumber = true;
      const lead = pendingImages.splice(0).join('');
      cur = { no: n[1], stemLines: [lead + n[2] + ownMarks.join('')], options: [], answer: [], analysis: [], score: null, lineStart: lineNo, lineEnd: lineNo, page: pageMark };
      lastNo = Number(n[1]) || lastNo;
      mode = 'stem';
      const inline = splitInlineOptions(n[2]);
      if (inline) {
        cur.stemLines = [lead + ownMarks.join('') + n[2].split(/[A-H]\s*[.．、]/)[0].trim()];
        cur.options = inline;
        mode = 'options';
      }
      continue;
    }

    // 还没遇到任何题号之前的段落 = 卷头（标题、专题名、说明），不是题目
    if (!cur && !sawNumber) { preamble.push(bare); continue; }

    if (!cur) { cur = { no: '', stemLines: [], options: [], answer: [], analysis: [], score: null, page: pageMark }; }
    // 行尾延伸放到这里：识别到新题号时不会把下一题那一行也并进上一题区间，
    // 否则 looseOptions 会把下一题整行误并进上一题的末选项（实测 #10/#14/#19 的 D 选项污染）。
    if (cur) cur.lineEnd = lineNo;

    const a = ANS_LINE.exec(bare);
    if (a) { mode = 'answer'; cur.answer.push(a[1]); continue; }
    const an = ANA_LINE.exec(bare);
    if (an) { mode = 'analysis'; cur.analysis.push(an[1]); continue; }

    if (mode !== 'answer' && mode !== 'analysis') {
      const inline = splitInlineOptions(line);
      if (inline) { mode = 'options'; cur.options.push(...inline); continue; }
      if (/^\s*[A-H]\s*[.．、:：)）]/.test(line)) { mode = 'options'; cur.options.push(line); continue; }
      // P0-2 图形选项：OCR 常把「三视图 / 函数图象」这类图形选项读成孤立字母行
      // （A / B / C / D 独占一行，后面没有任何标点或文字）。旧逻辑会把它们塞进
      // 题干，最终 options=[]、四个图形选项静默丢失。严格按 A→B→C→D 连续出现
      // 才认，且只在尚无文字选项（或已有选项全是本规则产生的占位）时认，
      // 避免把题干里单独的字母（如「如图所示，点 A」）误判成选项。
      const solo = /^\s*([A-H])\s*$/.exec(line);
      if (solo && cur.options.length < 4) {
        const want = 'ABCD'[cur.options.length];
        const allPending = cur.options.every((o) => /（图形选项，待人工核对）/.test(String(o)));
        if (solo[1] === want && (cur.options.length === 0 || allPending)) {
          mode = 'options';
          cur.figureOptionsPending = true;
          cur.options.push(`${solo[1]}. （图形选项，待人工核对）`);
          continue;
        }
      }
    }

    if (mode === 'stem') cur.stemLines.push(line + marks.join(''));
    else if (mode === 'options') {
      if (cur.options.length) cur.options[cur.options.length - 1] += line;
      else { mode = 'stem'; cur.stemLines.push(line); }
    } else if (mode === 'answer') cur.answer.push(line);
    else cur.analysis.push(line);
  }
  push();

  // 整篇没有题号：把卷头整段当成一条草稿（不丢内容），并打标记
  if (questions.length) questions[questions.length - 1].lineEnd = Math.max(0, lines.length - 1);

  if (!sawNumber) {
    if (!questions.length && preamble.length) {
      questions.push({
        no: '', group: '', stem: preamble.join('\n'), options: [], answer: '', solution: '',
        type: 'fill', score: null, warn: 'no-number',
      });
    } else {
      questions.forEach((q) => { q.warn = 'no-number'; });
    }
  }

  // 卷头第一行当卷名；跳过内部页码/图片/表格标记，不能把标记显示成卷名。
  if (preamble.length) {
    const first = preamble.find((line) => cleanPaperTitle(line));
    if (first && cleanPaperTitle(first).length <= 40) title = cleanPaperTitle(first);
  }
  title = cleanPaperTitle(title);
  // 首套卷也可能把年份/地区与学科标题拆成多行；按第一道题的位置回找完整卷头。
  const firstQuestionLine = Number(questions[0]?.lineStart);
  if (Number.isFinite(firstQuestionLine)) {
    for (let i = 0; i < firstQuestionLine; i += 1) {
      const firstHeader = findNextPaperBoundary(lines, i);
      if (firstHeader?.firstQuestionLine === firstQuestionLine) {
        title = cleanPaperTitle(firstHeader.title, title);
        break;
      }
    }
  }

  // ---------- 体检报告：缺号 / 顺序乱 / 没答案 ----------
  const warnings = [];
  // 输入契约提示：答案区被切题器自己摘掉了，走现有 warnings 通道呈现，不新增界面。
  if (answerBlockRemoved) warnings.push('卷末参考答案区已摘出，不参与切题（避免答案题号被当成题目）');

  // 兜底：原卷没写「参考答案」标题时，答案区仍可能被切成题。
  // 判据要严，绝不误伤章节模式：题号从大号回退到 1/2，且后续连续 ≥3 条
  // 「题干只有答案符号、没有中文、没有选项」的题，才判为答案区碎片并剔除。
  const answerStub = (q) => {
    const t = String(q?.stem ?? '').replace(/\[\[[A-Z]+:\d+\]\]/g, '').trim();
    return !t || (t.length <= 80 && !/[一-龥]/.test(t) && !(q?.options ?? []).length);
  };
  let leakAt = -1;
  for (let i = 1; i < questions.length; i += 1) {
    const prev = Number(questions[i - 1]?.no);
    const now = Number(questions[i]?.no);
    if (Number.isFinite(prev) && prev >= 3 && Number.isFinite(now) && now <= 2 && answerStub(questions[i])) {
      leakAt = i;
      break;
    }
  }
  if (leakAt >= 0) {
    let end = leakAt;
    while (end < questions.length && answerStub(questions[end])) end += 1;
    if (end - leakAt >= 3) {
      questions.splice(leakAt, end - leakAt);
      warnings.push(`已剔除 ${end - leakAt} 条答案区伪题（题号回退且题干只有答案符号）`);
    }
  }

  const nos = questions.map((q) => Number(q.no)).filter((n) => Number.isFinite(n) && n > 0);
  if (nos.length) {
    const max = Math.max(...nos);
    const missing = [];
    for (let i = 1; i <= max; i++) if (!nos.includes(i)) missing.push(i);
    if (missing.length) warnings.push(`缺题号 ${missing.join('、')}：可能有一题没切开，或被并进上一题`);

    const disorder = [];
    for (let i = 1; i < nos.length; i++) if (nos[i] < nos[i - 1]) disorder.push(nos[i]);
    // 仅"缺号 + 顺序乱"同时出现才报：多数是多行题干导致解析错位（纯重排、号全），
    // 这种误报只会干扰老师，故只在确有缺号时才提示（#4）。
    if (disorder.length && missing.length) warnings.push(`题号顺序乱了（${disorder.slice(0, 6).join('、')} 跑到更小的号后面）——原文档就这样，校对时留意`);
  }
  if (!questions.some((q) => q.answer) && !Object.keys(answerKey).length) {
    warnings.push('没读到参考答案：原文可能没有答案段，需要手动补');
  }
  if (paperBoundaries.length) {
    warnings.push(`检测到 ${paperBoundaries.length} 处疑似多套试卷分界；已保留全部试题，导入时会按卷册拆成独立待校对批次；答案若无法确认所属卷册，会暂停自动回填`);
  }

  // 整卷模式：同题号只留第一次；章节 / 多套卷（题号重启）保留重号
  const out = [];
  const seenNo = new Set();
  for (const q of questions) {
    if (q.no !== null && q.no !== '' && Number(q.no) === 0) continue;
    if (!q.no) { out.push(q); continue; }
    if (!keepDuplicateNos && seenNo.has(String(q.no))) continue;
    if (q.no) seenNo.add(String(q.no));
    out.push(q);
  }
  const cleaned = out.filter((q) => q.no || !/完成下面小题|完成下列小题/.test(q.stem));
  // 多套卷可能各自从第 1 题重新编号。跨整份汇编按题号建立的答案表无法判断卷册，
  // 把它应用到每一道同号题会造成串卷。多卷场景只保留切题时明确挂在该题上的答案。
  const inlineAnswers = paperBoundaries.length ? {} : parseInlineAnswerBlocks(cutBody);
  for (const q of cleaned) {
    if (inlineAnswers[String(q.no)]) q.answer = inlineAnswers[String(q.no)];
  }
  // answerKey 随结果带出去：裸调切题器也能拿到卷末答案，不必再自己摘一次。
  return finalizeSplit({ title, questions: cleaned, lines, warnings, answerKey, paperBoundaries }, resolvedSubject);
}

/** 老接口：只要题目数组 */
export function splitByStructure(rawText) {
  return splitPaper(rawText).questions;
}
