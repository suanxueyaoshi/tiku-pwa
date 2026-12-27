// 语文专用切题器 · 2026-11-09《语文卷题目级分类呈现标准》
// ---------------------------------------------------------------------------
// 为什么单独一个文件：语文卷和数学卷的结构根本不同——
//   数学：题号 → 题干 → 选项 → 解答，一层一层往下走；
//   语文：卷一/卷二 → 大题 → 【材料组（一篇文章 + 挂靠 N 道题）】 → 题 → 【答案】【详解】集中块。
// 把语文硬塞进数学切题器，实测会：材料被当幽灵题丢掉、集中答案被切成假题、
// 【N题详解】解析全部丢失（证据见 tools/tmp-chinese-eval/）。
//
// 路由规则（防窜用）：只有学科解析为 chinese 时才进本模块
// （importer/index.js splitPaper 顶部判断）。数学、英语路径一行不改。
//
// 产出结构（对齐标准 A/C/D）：
//   questions: 带 materialId(G#)/materialRole/blankNo/part/group/score/type
//   materialGroups: [{ id, type, title, author, source, lead, translation, text,
//                      tableIdxs, imageIdxs, questionNos, lineStart }]
// ---------------------------------------------------------------------------

/* ---------------- 行级正则 ---------------- */

const NUM_LINE = /^(\d{1,3})\s*[.、．)）]\s*(?!\d)(.*)$/;
const PART_LINE = /^卷([一二三四])\s*[（(]?\s*(选择题|非选择题)?[，,]?\s*(?:共\s*(\d{1,3})\s*分)?\s*[）)]?$/;
const GROUP_LINE = /^([一二三四五六七八九十]{1,2})\s*[、.．]\s*(.{0,60})$/;
const SUBGROUP_LINE = /^([^，。；：0-9\s（(]{2,12})\s*[（(]\s*(\d{1,3})\s*分\s*[）)]\s*$/;   // 「应用文修改（4分）」
const MAT_INTRO = /^阅读下面的(.{0,12}?)[，,]完成(?:下面|下列)?小题/;
const MAT_INTRO_POEM = /^阅读下面这[首阕](.{0,10}?)[，,]完成(?:下面|下列)?题目/;
const SOURCE_LINE = /^[—－\-]+\s*选自|^（\s*选自|^\(?选自/;
const ESSAY_PROMPT = /^(?:阅读材料后[，,]?)?(?:请)?以.{1,20}为题写一篇文章/;
const REQ_LINE = /^要求[:：]/;
const BLANK_TAIL = /[（(]\s*[）)]\s*$/;             // 行尾的（ ）空括号
const ANS_HEAD = /^【答案】\s*(.*)$/;
const ANA_HEAD = /^【解析】\s*(.*)$/;
const DETAIL_HEAD_N = /^【\s*(\d{1,3})\s*题详解】\s*(.*)$/;
const DETAIL_HEAD = /^【详解】\s*(.*)$/;
const LEAD_HEAD = /^【导语】\s*(.*)$/;
const TRANS_HEAD = /^参考译文[:：]\s*(.*)$/;

const NOISE = [
  /^(注意事项|考生须知|密封线|绝密|机密)/,
  /考试时间|答题时间|满分\s*[:：]|共\s*\d+\s*页|第\s*\d+\s*页/,
  /考生务必将|用铅笔把|用黑色签字笔|写在答题卡|答案标号涂黑/,
  /^(姓名|班级|学号|考号|准考证号)\s*[:：_]/,
  /^[\d\s]+$/,
];

function nextPaperStartLineCn(lines, titleIndex) {
  const title = String(lines[titleIndex] ?? '').trim();
  if (!/^(?:19|20)\d{2}年.{0,30}(?:试卷|试题)$/.test(title) || title.length > 40) return -1;
  for (let i = titleIndex + 1; i < Math.min(lines.length, titleIndex + 17); i += 1) {
    const line = String(lines[i] ?? '').trim();
    if (!line || /^\[\[PAGE:\d+\]\]$/.test(line) || NOISE.some((re) => re.test(line))) continue;
    if (PART_LINE.test(line) || GROUP_LINE.test(line)) continue;
    const n = NUM_LINE.exec(line);
    if (n) return Number(n[1]) === 1 ? i : -1;
  }
  return -1;
}

/** 后置材料题：题干说"概括下面这则材料 / 下面是…总结"，材料跟在题后面 */
const REAR_MAT = /下面这[则段篇个]?\s*的?(材料|文字|总结|图表|表格|语段|邮件|书信|通知|启事)|下面是.{0,24}?(总结|材料|信件|邮件|通知|启事|广告)/;

/* ---------------- 小工具 ---------------- */

function cleanInvisibleCn(s) {
  return String(s ?? '')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r/g, '')
    .trim();
}

/** 一行里找选项字母（A. B. C. D.）。只认行首/空白/括号/中文后面的，字母须连续。 */
function optionHitsCn(line) {
  const re = /([A-H])\s*[.．、:：)）]\s*/g;
  const hits = [];
  for (const m of line.matchAll(re)) {
    const idx = m.index;
    const prev = idx > 0 ? line[idx - 1] : '';
    const ok = idx === 0
      || /[\s（(【〔［「『"'〕］】）)」』$}0-9°π√±×÷·,、;；\]]/.test(prev)
      || (/[\u4e00-\u9fa5]/.test(prev) && !/[、，。：；]/.test(prev));
    if (ok) hits.push({ letter: m[1], index: idx, after: idx + m[0].length });
  }
  for (let i = 1; i < hits.length; i += 1) {
    if (hits[i].letter.charCodeAt(0) !== hits[i - 1].letter.charCodeAt(0) + 1) return [];
  }
  return hits;
}

/** 一行挤了多个选项（"A. x    B. y" 两栏排版）→ 拆开 */
function splitInlineOptionsCn(line) {
  const hits = optionHitsCn(line);
  if (hits.length < 2) return null;
  const out = [];
  for (let i = 0; i < hits.length; i++) {
    const end = i + 1 < hits.length ? hits[i + 1].index : line.length;
    const seg = line.slice(hits[i].index, end).replace(/[ \t]+$/, '').trim();
    if (seg.replace(/^[A-H]\s*[.．、:：)）]\s*/, '').trim()) out.push(seg);
  }
  return out.length >= 2 ? out : null;
}

/** 集中答案行里抠出 "N. 答案" 锚点（R2）：全部 N 都必须是已见过的题号，否则不当锚点 */
function answerAnchors(line, lastNo) {
  const re = /(?:^|\s|[）)】\]])(\d{1,3})\s*[.、．]\s*(?!\d)/g;
  const anchors = [];
  for (const m of line.matchAll(re)) anchors.push({ no: Number(m[1]), start: m.index, after: m.index + m[0].length });
  if (!anchors.length) return null;
  if (anchors.some((a) => a.no < 1 || a.no > lastNo)) return null;
  return anchors.map((a, i) => ({
    no: a.no,
    text: line.slice(a.after, i + 1 < anchors.length ? anchors[i + 1].start : line.length).replace(/[ \t]+$/, '').trim(),
  }));
}

/** 答案分条：①②③ 各成一行（标准 D2/D3） */
function normalizeAnswerCn(raw) {
  const s = String(raw ?? '').replace(/[ \t]{2,}/g, ' ').trim();
  if (!s) return '';
  const marks = [...s.matchAll(/[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]\s*[.．、:：]?\s*/g)];
  if (marks.length >= 2) {
    const parts = [];
    const head = s.slice(0, marks[0].index).trim();
    if (head) parts.push(head);
    for (let i = 0; i < marks.length; i++) {
      const start = marks[i].index;
      const end = i + 1 < marks.length ? marks[i + 1].index : s.length;
      const seg = s.slice(start, end).replace(/^[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]\s*[.．、:：]?\s*/, '').trim();
      if (seg) parts.push(seg);
    }
    return parts.join('\n');
  }
  return s;
}

/** 语文题型判定（标准 B）：材料类型 > 题干关键词 > 选项形态 */
function guessTypeChinese(stem, options, matType, group) {
  const t = `${String(stem ?? '')} ${group ?? ''}`;
  if (matType === 'essay-material') return 'essay';
  if (/默写|补写出/.test(t)) return 'dictation';            // R9：默写排在古诗之前
  if (/以.{1,20}为题写一篇文章|不少于\s*\d+\s*字|按要求完成作文/.test(t)) return 'essay';
  if (matType === 'classical') return 'wenyan';
  if (matType === 'poem') return 'poem';
  if (matType === 'modern' || matType === 'literary') return 'modern';
  if (matType === 'info' || matType === 'applied') return 'short';
  if (/文言实词|文言虚词|断句|句式|翻译/.test(t)) return 'wenyan';
  if (/赏析|意象/.test(t) && (options ?? []).length >= 2) return 'poem';
  if ((options ?? []).length >= 2) return 'choice';
  return 'short';
}

/** 从大题说明里抠分值：每小题N分 / 共N分 / 本大题N分 / N小题（R6） */
function parseSectionMeta(rest) {
  const per = /每小题\s*(\d{1,3})\s*分/.exec(rest);
  const count = /(\d{1,3})\s*[个]?\s*小题/.exec(rest);
  const total = /(?:共|本大题)\s*(\d{1,3})\s*分/.exec(rest);
  const c = count ? Number(count[1]) : null;
  const t = total ? Number(total[1]) : null;
  let perScore = per ? Number(per[1]) : null;
  if (perScore == null && c && t && t % c === 0) perScore = t / c;   // "共15分，5小题" → 每题3分
  return { perScore, count: c, total: t };
}

/** 材料的标题/作者行：首行短且无标点=标题，次行 2-5 个汉字=作者（标准 C） */
function detectTitleAuthor(lines) {
  const first = String(lines[0] ?? '').trim();
  if (first && first.length <= 12 && !/[\[〔。！？；，：、]/.test(first)) {
    const second = String(lines[1] ?? '').trim();
    if (second && /^[\u4e00-\u9fa5]{2,5}$/.test(second)) return { title: first, author: second, bodyFrom: 2 };
    return { title: first, author: '', bodyFrom: 1 };
  }
  return { title: '', author: '', bodyFrom: 0 };
}

/** 把材料行里的 [[IMG:n]] / [[TBL:n]] 抠出来，正文剥掉标记 */
function collectMarkerIdxs(matLines) {
  const tableIdxs = [];
  const imageIdxs = [];
  const out = [];
  for (const line of matLines ?? []) {
    const s = String(line ?? '');
    for (const m of s.matchAll(/\[\[TBL:(\d+)\]\]/g)) tableIdxs.push(Number(m[1]));
    for (const m of s.matchAll(/\[\[IMG:(\d+)\]\]/g)) imageIdxs.push(Number(m[1]));
    const stripped = s.replace(/\[\[(?:IMG|TBL):\d+\]\]/g, '').trim();
    if (stripped) out.push(stripped);
  }
  return { tableIdxs, imageIdxs, text: out.join('\n') };
}

/* ---------------- 主切题器 ---------------- */

/**
 * 语文卷切题（标准 F 全部规则）。
 * @returns {{ title, questions, materialGroups, lines, warnings }}
 */
export function splitPaperChinese(rawText) {
  // 每次调用重置统计（以前是模块级变量、跨次累加，lastDroppedChars() 数字不可信）
  droppedChars = 0;
  const lines = String(rawText ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\t/g, '    '))
    .flatMap((l) => l.split(/(?=\s{3,}\d{1,3}\s*[.．、])/))
    .map((l) => cleanInvisibleCn(l))
    .filter((l) => l !== '');

  const questions = [];
  const materials = [];
  const matById = new Map();
  const sectionMetas = new Map();   // 大题号 → { perScore, count, total }

  let title = '';
  const preamble = [];
  let sawNumber = false;

  let part = '';            // 卷一 / 卷二
  let sectionNo = '';
  let sectionMeta = { perScore: null, count: null, total: null };
  let nextGroupScore = null;   // 「应用文修改（4分）」这类小节分值

  let cur = null;           // 正在收集的题
  let activeMat = null;     // 当前材料组（收集正文或给后续题挂靠）
  let mode = null;          // null | 'answer' | 'solution' | 'translation' | 'lead'
  let ansTarget = null;     // 答案当前归属的题号
  let solTarget = null;     // 解析当前归属的题号
  let lastNo = 0;
  const paperBoundaries = [];

  const ansMap = new Map(); // 题号 → 答案行数组
  const solMap = new Map(); // 题号 → 解析行数组

  const pushAns = (no, text) => {
    if (!text || !no) return;
    if (!ansMap.has(no)) ansMap.set(no, []);
    ansMap.get(no).push(text);
  };
  const pushSol = (no, text) => {
    if (!text || !no) return;
    if (!solMap.has(no)) solMap.set(no, []);
    solMap.get(no).push(text);
  };

  const openMaterial = (type, lineNo) => {
    activeMat = {
      id: `G${materials.length + 1}`, type, title: '', author: '', source: '',
      lines: [], lead: '', translation: '', lineStart: lineNo, sealed: false,
    };
    materials.push(activeMat);
    matById.set(activeMat.id, activeMat);
    return activeMat;
  };

  /** 材料正文收尾：定标题/作者/类型细化 */
  const sealMaterial = () => {
    if (!activeMat || activeMat.sealed) return;
    activeMat.sealed = true;
    if (['modern', 'classical', 'poem'].includes(activeMat.type)) {
      const ta = detectTitleAuthor(activeMat.lines);
      activeMat.title = ta.title;
      activeMat.author = ta.author;
      activeMat.lines = activeMat.lines.slice(ta.bodyFrom);
    }
    if (activeMat.type === 'modern' && activeMat.author) activeMat.type = 'literary';
    if (!activeMat.title && /《([^》]+)》/.test(activeMat.source ?? '')) {
      activeMat.title = /《([^》]+)》/.exec(activeMat.source)[1];
    }
  };

  /** 答案行分流（R2）：行内 "N." 且 N 是已见过的题号 → 归到题 N */
  const processAnswerLine = (text, marks) => {
    const line = String(text ?? '').trim();
    if (!line) return;
    const anchors = answerAnchors(line, lastNo);
    if (anchors && anchors.length) {
      for (const a of anchors) { ansTarget = a.no; pushAns(a.no, a.text); }
      return;
    }
    if (ansTarget == null) ansTarget = lastNo;
    pushAns(ansTarget, line + (marks || ''));
  };

  const closeQuestion = () => {
    if (!cur) return;
    const stem = (cur.stemLines ?? []).join('\n').trim();
    if (stem.length <= 4 && !(cur.options ?? []).length) { cur = null; return; }

    // 后置材料（语用题）：材料挂在题后面（标准 C · info/applied）
    if ((cur.rearMatLines ?? []).length || cur.rearHasTable) {
      const mat = openMaterial(cur.rearHasTable ? 'applied' : 'info', cur.rearMatStart ?? cur.lineStart);
      mat.lines.push(...(cur.rearMatLines ?? []));
      sealMaterial();
      cur.materialId = mat.id;
      cur.lineStart = mat.lineStart;
    }

    // 选项兜底：少于 4 个时去原文段里按字母重捞（防止换行拆散选项）
    let options = (cur.options ?? []).map((o) => String(o).trim()).filter(Boolean);
    if (options.length > 0 && options.length < 4) {
      const flat = lines.slice(cur.lineStart, cur.lineEnd + 1).join(' ').replace(/\n/g, ' ');
      const hits = optionHitsCn(flat);
      if (hits.length >= 4) {
        const fixed = [];
        for (let i = 0; i < hits.length; i += 1) {
          const end = i + 1 < hits.length ? hits[i + 1].index : flat.length;
          const seg = flat.slice(hits[i].index, end).replace(/[ \t]+$/, '').trim();
          if (seg.replace(/^[A-H]\s*[.．、:：)）]\s*/, '').trim()) fixed.push(seg);
        }
        if (fixed.length >= 4) options = fixed.slice(0, 4);
      }
    }

    const groupLabel = [part, sectionNo].filter(Boolean).join('·');
    const matType = cur.materialId ? matById.get(cur.materialId)?.type : '';
    questions.push({
      lineStart: cur.lineStart,
      lineEnd: cur.lineEnd,
      no: cur.no,
      group: groupLabel,
      part,
      sectionNo,
      stem,
      options,
      materialId: cur.materialId ?? null,
      subject: 'chinese',
      subjectRaw: '',
      type: guessTypeChinese(stem, options, matType, groupLabel),
      score: cur.score ?? nextGroupScore ?? sectionMeta.perScore ?? null,
      answer: '',
      solution: '',
    });
    nextGroupScore = null;
    cur = null;
  };

  const isQuestionStart = (n) => n > lastNo && n - lastNo <= 5;

  for (let lineNo = 0; lineNo < lines.length; lineNo += 1) {
    const raw = lines[lineNo];
    // 严格识别汇编新卷：先截断上一题，再重置题号状态，避免卷名污染题干。
    const nextPaperLine = sawNumber ? nextPaperStartLineCn(lines, lineNo) : -1;
    if (nextPaperLine >= 0) {
      const previousQuestionNo = String(cur?.no ?? questions.at(-1)?.no ?? '');
      closeQuestion();
      sealMaterial();
      mode = null;
      activeMat = null;
      part = '';
      sectionNo = '';
      lastNo = 0;
      paperBoundaries.push({ title: String(raw).trim(), lineStart: lineNo, firstQuestionLine: nextPaperLine, previousQuestionNo });
      continue;
    }
    const marks = (raw.match(/\[\[(?:IMG|TBL):\d+\]\]/g) ?? []).join('');
    const bare = marks ? raw.replace(/\[\[(?:IMG|TBL):\d+\]\]/g, '').trim() : raw;
    if (cur) cur.lineEnd = lineNo;

    // 整行只有占位符：材料里挂材料，题里挂题干
    if (!bare) {
      if (activeMat && !activeMat.sealed) activeMat.lines.push(marks);
      else if (cur) {
        if (cur.awaitRear) {
          (cur.rearMatLines ??= []).push(marks);
          if (/\[\[TBL:/.test(marks)) cur.rearHasTable = true;   // R7：表格挂材料
        } else cur.stemLines.push(marks);
      }
      continue;
    }
    if (NOISE.some((re) => re.test(bare))) continue;

    // ---- 结构层：部 / 大题 / 小节 ----
    if (PART_LINE.test(bare)) {
      closeQuestion();
      mode = null;
      const m = PART_LINE.exec(bare);
      part = `卷${m[1]}`;
      if (m[2]) part += `（${m[2]}）`;
      activeMat = null;              // 换部 = 换题组地盘
      continue;
    }
    if (GROUP_LINE.test(bare) && !NUM_LINE.test(bare) && !/^[A-H]\s*[.．、]/.test(bare)) {
      closeQuestion();
      mode = null;
      const m = GROUP_LINE.exec(bare);
      sectionNo = m[1];
      sectionMeta = parseSectionMeta(m[2] ?? '');
      sectionMetas.set(sectionNo, sectionMeta);
      activeMat = null;              // 换大题 = 换题组地盘
      continue;
    }
    const sub = SUBGROUP_LINE.exec(bare);
    if (sub) { closeQuestion(); mode = null; activeMat = null; nextGroupScore = Number(sub[2]); continue; }

    // ---- 材料入口（R1：材料正文绝不入题干、绝不丢弃） ----
    if (MAT_INTRO.test(bare) && !MAT_INTRO_POEM.test(bare)) {
      closeQuestion();
      mode = null;
      openMaterial(/文言/.test(bare) ? 'classical' : 'modern', lineNo);
      continue;
    }
    if (SOURCE_LINE.test(bare) && activeMat && !activeMat.sealed) {
      activeMat.source = bare;
      continue;
    }

    // ---- 答案 / 解析 / 导语 / 译文 块头（R2/R3） ----
    const ans = ANS_HEAD.exec(bare);
    if (ans) { closeQuestion(); sealMaterial(); mode = 'answer'; ansTarget = null; processAnswerLine(ans[1], marks); continue; }
    const detN = DETAIL_HEAD_N.exec(bare);
    if (detN) { closeQuestion(); sealMaterial(); mode = 'solution'; solTarget = Number(detN[1]); pushSol(solTarget, detN[2]); continue; }
    const ana = ANA_HEAD.exec(bare) || DETAIL_HEAD.exec(bare);
    if (ana) { closeQuestion(); sealMaterial(); mode = 'solution'; solTarget = lastNo || null; pushSol(solTarget, ana[1]); continue; }
    const lead = LEAD_HEAD.exec(bare);
    if (lead) { closeQuestion(); sealMaterial(); mode = 'lead'; if (activeMat) activeMat.lead = lead[1]; continue; }
    const trans = TRANS_HEAD.exec(bare);
    if (trans) { closeQuestion(); sealMaterial(); mode = 'translation'; if (trans[1]) pushTranslation(trans[1]); continue; }

    // ---- 题号：新题（必须先于答案/解析续行判断，否则 2..N 题会被吞进上一题的解析） ----
    // 答案区防误切（R2）靠的是 n > lastNo 这一刀：答案回填行都是"已见过的题号"，永远进不了这里。
    const nm = NUM_LINE.exec(bare);
    if (nm && !/^\s*[A-H]\s*[.．、]/.test(bare) && isQuestionStart(Number(nm[1]))) {
      const n = Number(nm[1]);
      sealMaterial();
      closeQuestion();
      mode = null;
      sawNumber = true;
      lastNo = n;
      cur = { no: String(n), stemLines: [nm[2] + marks], options: [], lineStart: lineNo, lineEnd: lineNo, score: null };
      // 挂靠当前材料组（材料组正文在题号前收口）
      if (activeMat) {
        cur.materialId = activeMat.id;
        if (activeMat.lineStart < cur.lineStart) cur.lineStart = activeMat.lineStart;   // lead 题的原文区间含材料
      }
      // R4：诗歌题——题号行是"阅读下面这首诗"，诗行收进材料，等真正的问句行
      if (MAT_INTRO_POEM.test(nm[2])) {
        openMaterial('poem', lineNo);
        cur.materialId = activeMat.id;
        cur.stemLines = [];
        cur.awaitPoem = true;
        continue;
      }
      // 作文题：材料跟在题号后（R1）
      if (/阅读下面的材料|按照要求完成作文/.test(nm[2])) {
        openMaterial('essay-material', lineNo);
        cur.materialId = activeMat.id;
        cur.stemLines = [];
        cur.awaitEssay = true;
        continue;
      }
      // 后置材料题（语用）：材料跟在题干后
      if (REAR_MAT.test(nm[2]) && !BLANK_TAIL.test(nm[2])) {
        cur.awaitRear = true;
        cur.rearMatLines = [];
        cur.rearMatStart = lineNo;
      }
      continue;
    }

    // ---- 块内续行 ----
    if (mode === 'answer') { processAnswerLine(bare, marks); continue; }
    if (mode === 'solution') { pushSol(solTarget ?? lastNo, bare); continue; }
    if (mode === 'translation') { pushTranslation(bare); continue; }
    if (mode === 'lead') { if (activeMat) activeMat.lead += (activeMat.lead ? ' ' : '') + bare; continue; }

    // 卷头（还没见到题号）
    if (!cur && !sawNumber) { preamble.push(bare); continue; }

    // ---- 材料正文收集（R1） ----
    if (activeMat && !activeMat.sealed && !cur) {
      activeMat.lines.push(bare + marks);
      continue;
    }

    // ---- 题内状态 ----
    if (cur && cur.awaitPoem) {
      if (BLANK_TAIL.test(bare) && bare.length > 8) { cur.stemLines = [bare]; cur.awaitPoem = false; }
      else if (activeMat && !activeMat.sealed) activeMat.lines.push(bare + marks);
      continue;
    }
    if (cur && cur.awaitEssay) {
      if (ESSAY_PROMPT.test(bare) || REQ_LINE.test(bare)) {
        cur.stemLines.push(bare);
        if (REQ_LINE.test(bare)) { sealMaterial(); cur.awaitEssay = false; }
      } else if (activeMat && !activeMat.sealed) {
        activeMat.lines.push(bare + marks);
      } else cur.stemLines.push(bare);
      continue;
    }
    if (cur && cur.awaitRear) {
      if (/^\[\[TBL:\d+\]\]/.test(bare)) cur.rearHasTable = true;
      (cur.rearMatLines ??= []).push(bare);
      continue;
    }

    // 选项行
    const inline = splitInlineOptionsCn(bare);
    if (cur && (inline || /^[A-H]\s*[.．、:：)）]/.test(bare))) {
      if (inline) cur.options.push(...inline);
      else if ((cur.options ?? []).length) {
        const last = cur.options[cur.options.length - 1];
        if (last && !/[。；？！]/.test(last)) cur.options[cur.options.length - 1] = `${last} ${bare}`;
        else cur.options.push(bare);
      } else cur.options.push(bare);
      continue;
    }

    // 题干续行
    if (cur) { cur.stemLines.push(bare); continue; }

    // 兜不住的散行：不再悄悄丢弃（旧实现在这里丢掉，导致校对页整段标红）。
    // 原文仍在 lines 里，由切题收口 coverage.finalizeSplit 就近回收到相邻题目。
    droppedChars += bare.length;
  }
  closeQuestion();
  sealMaterial();

  function pushTranslation(text) {
    if (!text) return;
    const target = activeMat && activeMat.type === 'classical' ? activeMat
      : [...materials].reverse().find((m) => m.type === 'classical');
    if (target) target.translation += (target.translation ? '\n' : '') + text;
  }

  // ---------- 组装：答案 / 解析回填 ----------
  // 汇编多卷的集中答案区若没有逐卷标识，单凭题号无法判断属于哪一卷。
  // 宁可留空让老师按卷补，也不能把甲卷第 1 题答案填到乙卷第 1 题。
  if (!paperBoundaries.length) {
    for (const q of questions) {
      q.answer = normalizeAnswerCn((ansMap.get(Number(q.no)) ?? []).join('\n'));
      q.solution = (solMap.get(Number(q.no)) ?? []).join('\n').trim();
      // 作文（D4）：例文不是答案 → 挪进解析的【例文】块
      if (q.type === 'essay' && q.answer) {
        const sample = q.answer.replace(/^例文[:：]?\s*\n?/, '').trim();
        q.solution = ['【例文】', sample, q.solution].filter(Boolean).join('\n');
        q.answer = '';
      }
    }
  }
  // 大题只有一道题且只给了总分（"六、本大题45分"）→ 总分就是这题的分（R6）
  const bySection = new Map();
  for (const q of questions) {
    if (!bySection.has(q.sectionNo)) bySection.set(q.sectionNo, []);
    bySection.get(q.sectionNo).push(q);
  }
  for (const [no, qs] of bySection) {
    const meta = sectionMetas.get(no) ?? {};
    if (qs.length === 1 && meta.total && qs[0].score == null) qs[0].score = meta.total;
  }

  // 挂靠关系：材料组的第一道题是 lead（标准 C）
  const nosOf = new Map();
  for (const q of questions) {
    if (!q.materialId) continue;
    if (!nosOf.has(q.materialId)) nosOf.set(q.materialId, []);
    nosOf.get(q.materialId).push(q);
  }
  const materialGroups = [];
  for (const mat of materials) {
    const qs = nosOf.get(mat.id) ?? [];
    qs.forEach((q, i) => {
      q.materialRole = i === 0 ? 'lead' : 'child';
      q.blankNo = i + 1;
      if (i === 0) q.lineStart = Math.min(q.lineStart, mat.lineStart);
    });
    const { tableIdxs, imageIdxs, text } = collectMarkerIdxs(mat.lines);
    materialGroups.push({
      id: mat.id,
      type: mat.type,
      title: mat.title || '',
      author: mat.author || '',
      source: mat.source || '',
      lead: mat.lead || '',
      translation: (mat.translation || '').trim(),
      text,
      tableIdxs,
      imageIdxs,
      questionNos: qs.map((q) => q.no),
      lineStart: mat.lineStart,
    });
  }

  // ---------- 卷名 ----------
  const titleCandidate = preamble.find((l) => l.length <= 40 && /(试卷|考试|月考|期中|期末|模拟|调研|联考|测评)/.test(l));
  title = titleCandidate ?? (preamble[0]?.slice(0, 40) ?? '');

  // ---------- 体检报告 ----------
  const warnings = [];
  if (paperBoundaries.length) {
    warnings.push(`检测到 ${paperBoundaries.length} 处疑似多套试卷分界；已保留全部试题，导入时会按卷册拆成独立待校对批次`);
    warnings.push('语文汇编的集中答案/解析没有可靠的逐卷标识，已暂停按重复题号自动回填，避免答案串卷；请在各卷批次内分别补充答案和解析。');
  }
  const nos = questions.map((q) => Number(q.no)).filter((n) => Number.isFinite(n) && n > 0);
  if (nos.length) {
    const max = Math.max(...nos);
    const missing = [];
    for (let i = 1; i <= max; i += 1) if (!nos.includes(i)) missing.push(i);
    if (missing.length) warnings.push(`缺题号 ${missing.join('、')}：可能有一题没切开，或被并进上一题`);
    const disorder = [];
    for (let i = 1; i < nos.length; i += 1) if (nos[i] < nos[i - 1]) disorder.push(nos[i]);
    if (disorder.length) warnings.push(`题号顺序乱了（${disorder.slice(0, 6).join('、')}）`);
  }
  if (!questions.some((q) => q.answer)) warnings.push('没读到参考答案：原文可能没有答案段，需要手动补');
  const needMat = questions.filter((q) => ['modern', 'wenyan', 'poem'].includes(q.type) && !q.materialId);
  if (needMat.length) warnings.push(`有 ${needMat.length} 题是阅读理解却没挂到材料（${needMat.map((q) => q.no).join('、')}），请回原文核对`);
  const seen = new Set();
  for (const q of questions) {
    if (q.no && seen.has(String(q.no))) warnings.push(`题号 ${q.no} 重复`);
    seen.add(String(q.no));
  }
  // R5：默写空数 = 答案条数（校对时优先核对）
  for (const q of questions) {
    if (q.type !== 'dictation') continue;
    const blanks = (String(q.stem).match(/[（(]\s*\d+\s*[）)]/g) ?? []).length;
    const ansLines = q.answer ? q.answer.split('\n').filter((x) => x.trim()).length : 0;
    if (blanks && ansLines && blanks !== ansLines) {
      warnings.push(`第 ${q.no} 题：默写空数（${blanks}）与答案条数（${ansLines}）不一致，请逐空核对`);
    }
  }

  // 专用语文切题器也要把原文页标记落实到每道题；不能依赖过滤空行前的旧行号。
  const pageAt = (at) => {
    let page = null;
    for (let i = 0; i <= Math.min(Number(at) || 0, lines.length - 1); i += 1) {
      const mark = /^\[\[PAGE:(\d+)\]\]$/.exec(String(lines[i] ?? '').trim());
      if (mark) page = Number(mark[1]);
    }
    return page;
  };
  for (const q of questions) {
    const start = Math.max(0, Number(q.lineStart) || 0);
    let end = Math.min(lines.length - 1, Number(q.lineEnd ?? start));
    while (end > start && /^\[\[PAGE:\d+\]\]$/.test(String(lines[end] ?? '').trim())) end -= 1;
    q.page = pageAt(start);
    q.pageEnd = pageAt(end) ?? q.page;
  }

  return { title, questions, materialGroups, lines, warnings, paperBoundaries };
}

/** 实测用：drop 统计（散行丢弃计数）。splitPaperChinese 每次调用开头会重置，
 *  所以这个数字只反映「最近一次切题」，不再跨次累加。 */
let droppedChars = 0;
export function lastDroppedChars() { return droppedChars; }

export function describe() {
  return { id: 'chinese-splitter', label: '语文切题', implemented: true };
}
