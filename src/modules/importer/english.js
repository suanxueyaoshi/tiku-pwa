// 英语专用切题器 · 2026-11-09《英语卷题目级分类呈现标准》
// ---------------------------------------------------------------------------
// 为什么单独一个文件：英语卷和数学卷结构不同，且和语文一样有「共享篇章（材料）」——
//   数学：题号 → 题干 → 选项 → 解答，单体题。
//   英语：卷一（单项选择 / 阅读理解）＋ 卷二（补全对话 / 短文填空 / 书面表达）。
//         - 阅读理解 = 一篇 passage（材料）挂 5 道小题，和语文现代文同理（R1 材料吸附）。
//         - 完形 / 七选五 / 短文填空 / 补全对话 = 一篇 passage（材料）挂 N 个空/小题。
//   把英语硬塞进数学切题器，实测会：篇章被当幽灵题丢掉、集中答案被切成假题、
//   阅读小题解析/选项错位。故照语文做法单独成管线。
//
// 路由规则（防窜用）：只有学科解析为 english 时才进本模块
// （importer/index.js splitPaper 顶部判断）。数学、语文路径一行不改。
//
// 产出结构（对齐语文标准 C，复用 material 表同一套字段）：
//   questions: 带 materialId(G#)/materialRole/blankNo/part/score/type
//   materialGroups: [{ id, type, title, author, source, lead, translation, text,
//                      tableIdxs, imageIdxs, questionNos, lineStart }]
// ---------------------------------------------------------------------------
import { splitEnglishAnswerSection, parseEnglishAnswerLines, backfillEnglishAnswers } from './english-answers.js';
import { findNextPaperBoundary, cleanPaperTitle } from './paper-boundaries.js';

/* ---------------- 行级正则 ---------------- */

const NUM_LINE = /^(\d{1,3})\s*[.．、)）]\s*(?!\d)(.*)$/;
// 卷标记：必须带「卷」前缀（卷一 / 卷二），否则「一、英语知识运用」里的「一」会被误判成卷。
// 注意：卷头说明里选择题/非选择题非必填，且可能带「共N分」。
const PART_LINE = /^卷\s*([一二三四五六七八])\s*[（(]?\s*(选择题|非选择题)?\s*[）)]?\s*(?:共\s*(\d+)\s*分)?/;
// 大题标记：中文数字一~十 + 标点 + 后续任意长度说明（标题常超 80 字，故用 .+ 不加长度上限）
const SECTION_LINE = /^([一二三四五六七八九十]+)\s*[、.．]\s*(.+)$/;
// 阅读篇章起始标记：单独一行的大写字母 A/B/C（或 "Passage A"）
const PASSAGE_LETTER = /^(?:Passage\s+)?([A-Ea-e])\s*[.．]?\s*$/;
const OPT_LINE = /^[A-H]\s*[.．、)）]\s+\S/;          // 行首选项 "A. text"
const OPT_INLINE = /([A-H])\s*[.．、)）]\s+(?=\S)/g;   // 行内选项
const ANS_HEAD = /^(?:【答案】|答案[:：]?|参考答案[:：]?)\s*(.*)$/;
const ANA_HEAD = /^(?:【解析】|解析[:：]?|【详解】|详解[:：]?)\s*(.*)$/;
// 行内填空标记：数字 + 点号 + 下划线 或 (词)（如 41.__ / 48.__(they) / 46.__Lao）。
// 补全对话/短文填空的空号常嵌在对话/短文行内，需单独抠出（NUM_LINE 只认行首编号）。
const BLANK_MARK = /(\d{1,3})\s*[.．、)）]\s*(?:_{1,}|\(\w*\)|\()/g;
// 卷头/页脚/广告噪声（扫描件 OCR 常见）
const NOISE = [
  /^(注意事项|考生须知|密封线|绝密|机密)/,
  /考试时间|答题时间|满分\s*[:：]|共\s*\d+\s*页|第\s*\d+\s*页|（英语试题\s*共/,
  /考生务必|用铅笔|用黑色|写在答题卡|答案标号涂黑|本试卷分|考试结束后|考生请在答题卡/,
  /^(姓名|班级|学号|考号|准考证号)\s*[:：_]/,
  /咨询微信|公众号|QQ群|QQ[:：]|fxck688|微信[:：]|春考领航/,
  /^[\d\s]+$/,
  /^\[\[PAGE:\d+\]\]$/,
];

/* ---------------- 小工具 ---------------- */

function cleanInvisibleEn(s) {
  return String(s ?? '')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r/g, '')
    .trim();
}

/** 把 "1. 20. -Dear..."（OCR 把页号混进题号）这种「前导多余数字」剥掉，取真正的题号 */
function splitQuestionNumber(line) {
  const m = /^(\d{1,3})\s*[.．、)）]\s*(.*)$/.exec(line);
  if (!m) return null;
  let no = Number(m[1]);
  let rest = m[2];
  // 行内紧接着又是一个 "N."：取后面的（前面的只是页号/噪声）
  const m2 = /^(\d{1,3})\s*[.．、)）]\s*(?!\d)(.*)$/.exec(rest);
  if (m2) { no = Number(m2[1]); rest = m2[2]; }
  return { no, rest };
}

/** 一行是否选项（英文选项用 ". )" 不用 ":"，避免和对话 "A: 说话人" 冲突） */
function lineToOption(line) {
  const m = /^(?:([A-H])\s*[.．、)）]\s+)([\s\S]*)$/.exec(line);
  return m ? `${m[1]}. ${m[2].trim()}` : null;
}

/** 行内多个选项拆开（"A. x B. y C. z"），要求字母连续 */
function splitInlineOptionsEn(line) {
  const hits = [];
  for (const m of line.matchAll(OPT_INLINE)) {
    const idx = m.index;
    const prev = idx > 0 ? line[idx - 1] : '';
    const ok = idx === 0 || /[\s（(【「『"'）)」』$]/.test(prev);
    if (!ok) return null;
    hits.push({ letter: m[1], index: idx });
  }
  if (hits.length < 2) return null;
  for (let i = 1; i < hits.length; i += 1) {
    if (hits[i].letter.charCodeAt(0) !== hits[i - 1].letter.charCodeAt(0) + 1) return null;
  }
  const out = [];
  for (let i = 0; i < hits.length; i += 1) {
    const end = i + 1 < hits.length ? hits[i + 1].index : line.length;
    const seg = line.slice(hits[i].index, end).replace(/[ \t]+$/, '').trim();
    if (seg.replace(/^[A-H]\s*[.．、)）]\s*/, '').trim()) out.push(seg);
  }
  return out.length >= 2 ? out : null;
}

/** 从某道 numbered 题所在行开始，一直吃到下一题号/新段，返回 { no, stem, options, end } */
function parseQuestionBlock(lines, i) {
  const sp = splitQuestionNumber(lines[i]);
  if (!sp) return null;
  const no = String(sp.no);
  const stemParts = [];
  const options = [];
  let rest = sp.rest;
  // "N." 单独成行（OCR 把题号断到上一行）：stem 在下一行接着
  const inl = rest ? splitInlineOptionsEn(rest) : null;
  if (inl) {
    const at = rest.search(OPT_INLINE);
    const before = rest.slice(0, at).trim();
    if (before) stemParts.push(before);
    options.push(...inl);
  } else if (rest) {
    stemParts.push(rest);
  }
  let j = i + 1;
  while (j < lines.length) {
    const ln = lines[j];
    // 裸篇章字母行（A / B / C 单独成行）是阅读/七选五的篇章分隔标记，
    // 必须在此处提前 break，否则会被当成「无内容选项」吞进上一题 stem，导致多篇章合并成一个材料组。
    if (NUM_LINE.test(ln) || SECTION_LINE.test(ln) || PART_LINE.test(ln) || PASSAGE_LETTER.test(ln)) break;
    if (ANS_HEAD.test(ln) || ANA_HEAD.test(ln)) { j += 1; continue; }
    const lo = lineToOption(ln);
    if (lo) { options.push(lo); j += 1; continue; }
    const inl2 = splitInlineOptionsEn(ln);
    if (inl2) { options.push(...inl2); j += 1; continue; }
    stemParts.push(ln);
    j += 1;
  }
  // 题干开头可能残留误断的 "."（"1.\n. --Mum"）
  let stem = stemParts.join('\n').replace(/^\s*\.\s*\n/, '\n').replace(/^[.．]\s*/, '').trim();
  return { no, stem, options, end: j };
}

/** 区块头里抠分值：每小题N分 / 每空N分 / 共N分 / N个空 */
function parseSectionMeta(label) {
  const per = /每小题\s*(\d{1,3})\s*分|每空\s*(\d{1,3})\s*分|每题\s*(\d{1,3})\s*分/.exec(label);
  const total = /(?:共|本题|本题共)\s*(\d{1,3})\s*分/.exec(label);
  const count = /(\d{1,3})\s*个?\s*小题|(\d{1,3})\s*个空|(\d{1,3})\s*小题/.exec(label);
  return {
    perScore: per ? Number(per[1] ?? per[2] ?? per[3]) : null,
    total: total ? Number(total[1]) : null,
    count: count ? Number(count[1] ?? count[2]) : null,
  };
}

/** 大题类型判定（标准 B）：大题说明 > 题型关键词 */
function sectionType(label) {
  const t = String(label ?? '');
  if (/听力|listening/i.test(t)) return 'listening';
  if (/完形|cloze/i.test(t)) return 'cloze';
  if (/七选五|seven|阅读表达|信息匹配|阅读填空/i.test(t)) return 'seven';
  if (/补全对话|情景对话|对话填空|对话/i.test(t)) return 'dialogue';
  // P0-⑤：短文改错是英语字典里声明过的题型，但此前没有任何分支产出它。
  // 放在 grammar 之前，避免「短文改错」被 /填空|语法/ 之类的宽泛词抢走。
  if (/短文改错|单句改错|改错|correction|proofreading|error\s*correction/i.test(t)) return 'correction';
  if (/语法填空|短文填空|语法|填空|grammar|词汇填空/i.test(t)) return 'grammar';
  if (/书面表达|职场应用|写作|作文|writing|应用文/i.test(t)) return 'writing';
  if (/阅读理解|阅读|reading/i.test(t)) return 'reading';
  if (/知识运用|单项选择|单选|词汇|选择|choice|语言知识|语法选择/i.test(t)) return 'choice';
  return 'fill';
}

/** 从补全对话/短文填空段落收集所有填空号：既支持「独占一行」（如 41. like），
 *  也支持「行内」（如 How 41.__everything? / 46.__(they)）。返回去重升序的数字数组。 */
function collectBlanks(lines) {
  const set = new Set();
  for (const ln of lines) {
    if (NUM_LINE.test(ln)) {
      const sp = splitQuestionNumber(ln);
      if (sp && /^\d+$/.test(String(sp.no))) set.add(Number(sp.no));
    }
    for (const m of ln.matchAll(BLANK_MARK)) {
      const n = Number(m[1]);
      if (n > 0) set.add(n);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/* ---------------- 主切题器 ---------------- */

/**
 * 英语卷切题（标准 F 全部规则）。
 * @returns {{ title, questions, materialGroups, lines, warnings }}
 */
export function splitPaperEnglish(rawText) {
  const rawLines = String(rawText ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\t/g, '    '))
    .map(cleanInvisibleEn)
    // 云端 GLM-OCR / Markdown 导出把大题标题写成「## 一、英语知识运用」「## 卷一」。
    // SECTION_LINE / PART_LINE 都要求行首直接是中文数字或「卷」，带 # 前缀时整页大题
    // 全落进 preamble 被丢弃（2026-11-15 实测：完整卷只切出 10 题、多份续页 0 题）。
    // 只剥离标题前缀、不删行：bodyLines 下标与原文行号仍一一对应，原文对照不受影响。
    .map((l) => l.replace(/^#{1,6}\s+/, ''))
    // [[PAGE:n]] 必须保留在行数组里：后续题目的 lineStart/page 对应原 PDF 页。
    // 处理循环仍会把页标记当噪声跳过，但不能在这里提前删掉，否则整份 PDF 的页码会错位。
    .filter((l) => l !== '' && (!NOISE.some((re) => re.test(l)) || /^\[\[PAGE:\d+\]\]$/.test(l)));

  // P0-①：卷末答案区单独切出来。上层 splitAnswerKey 不认「【答案】」标签，
  // 若留在这里，答案行会被当成篇章正文吸进材料组；以前管线内又直接丢弃，两头落空。
  const answerSplit = splitEnglishAnswerSection(rawLines);
  const bodyLines = answerSplit.bodyLines;
  const parsedAnswers = answerSplit.found ? parseEnglishAnswerLines(answerSplit.keyLines) : null;

  // 先按「卷 / 大题」切成区块（区块内再做篇章/小题切分）。
  // idxs 与 lines 一一对应，记录每行在 bodyLines 里的真实下标，供校对页原文对照用（P0-②）。
  const sections = [];
  const paperBoundaries = [];
  let sawQuestionBeforeBoundary = false;
  let lastQuestionNo = '';
  let part = '';
  let cur = null;
  const preamble = [];
  const preambleIdxs = [];   // 与 preamble 一一对应，记 bodyLines 里的真实行号（原文对照用）

  for (let li = 0; li < bodyLines.length; li += 1) {
    const line = bodyLines[li];
    const boundary = sawQuestionBeforeBoundary ? findNextPaperBoundary(bodyLines, li) : null;
    if (boundary) {
      if (cur) sections.push(cur);
      cur = null;
      part = '';
      paperBoundaries.push({ ...boundary, previousQuestionNo: lastQuestionNo });
      lastQuestionNo = '';
      li = boundary.titleEndLine;
      continue;
    }
    const currentNumber = NUM_LINE.exec(line);
    if (currentNumber) { sawQuestionBeforeBoundary = true; lastQuestionNo = currentNumber[1]; }
    const pl = PART_LINE.exec(line);
    if (pl) {
      if (cur) sections.push(cur);
      part = `卷${pl[1]}`;
      if (pl[2]) part += `（${pl[2]}）`;
      cur = null;
      continue;
    }
    const sg = SECTION_LINE.exec(line);
    if (sg && !NUM_LINE.test(line)) {
      if (cur) sections.push(cur);
      cur = {
        part,
        no: sg[1],
        label: sg[2],
        type: sectionType(sg[2]),
        meta: parseSectionMeta(sg[2]),
        lines: [],
        idxs: [],
      };
      continue;
    }
    if (!cur) { preamble.push(line); preambleIdxs.push(li); continue; }
    cur.lines.push(line);
    cur.idxs.push(li);
  }
  if (cur) sections.push(cur);

  // 续页 / 单页拍照导入：题号行出现在第一个「一、…」大题标题之前时，旧管线把它们
  // 全塞进 preamble 后丢弃 —— 云端明明读出了 17.~25. 却切出 0 题（2026-11-14 实测
  // 春考英语 p02/p03、青岛定位考 p02/p03 共 4 页）。整卷合并导入不会遇到，
  // 但老师只拍一页、或按页识别时就会整段丢失。
  // 只在「确实像题目」时补区块：有题号行 + 后面跟着 A./B. 选项行，避免把卷首
  // 须知里的「1. 本试卷分卷一…」误造成题。补的区块排在最前，保持原文顺序。
  // 没有大题说明就无法判断题型，按最常见的选择题逐题切，校对页可改题型。
  const firstNum = preamble.findIndex((l) => NUM_LINE.test(l));
  if (firstNum >= 0) {
    const before = preamble.slice(firstNum);
    const hasOptions = before.some((l) => OPT_LINE.test(l) || /[A-H]\s*[.．、)）]\s+\S/.test(l));
    if (hasOptions) {
      sections.unshift({
        part: '', no: '', label: '', type: 'choice',
        meta: parseSectionMeta(''), lines: before,
        idxs: preambleIdxs.slice(firstNum),
      });
    }
  }

  const questions = [];
  const materialGroups = [];
  let matCounter = 0;

  // P0-④：材料组元数据。英语篇章以前 title/author/source/lead 全空，
  // 校对页材料卡没有出处，按材料检索/讲评归档时追不回原卷。
  // 只填「原文里真写了」的：篇章标记行作标题、大题说明作导语、卷名作出处；作者不瞎编。
  const passageTitle = (text) => {
    const rows = String(text ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
    for (const row of rows.slice(0, 3)) {
      if (/^(?:Passage|Text|Article|Section)\s+[A-Ea-e0-9]{1,3}\b/i.test(row) && row.length <= 60) return row;
      // 短标题行：不以句号收尾、不是对话/选项行、不是长段正文
      if (row.length >= 4 && row.length <= 45 && !/[.。!！?？]$/.test(row)
        && !/^[A-H]\s*[.．、:：)）]/.test(row) && !/\s{2,}/.test(row)
        && !/^(?:A|B):/i.test(row)) return row;
    }
    return '';
  };

  const addMaterial = (type, text, nos, meta = {}) => {
    matCounter += 1;
    const id = `G${matCounter}`;
    const body = String(text ?? '').trim();
    materialGroups.push({
      id, type,
      title: meta.title || passageTitle(body),
      author: '',                       // 英语篇章通常不署作者，不编
      source: meta.source || '',
      lead: meta.lead || '',
      translation: '', text: body,
      tableIdxs: [], imageIdxs: [], questionNos: nos.map(String),
      lineStart: Number(meta.lineStart) || 0,
    });
    return id;
  };

  const mkq = (o) => ({
    lineStart: Number(o.lineStart) || 0, lineEnd: Number(o.lineEnd) || 0,
    no: o.no ?? '', group: o.group ?? '', part: o.part ?? '', sectionNo: o.sectionNo ?? '',
    stem: (o.stem ?? '').trim(),
    options: (o.options ?? []).map((x) => String(x).trim()).filter(Boolean),
    materialId: o.materialId ?? null,
    subject: 'english',
    subjectRaw: '',
    type: o.type ?? 'fill',
    score: o.score ?? null,
    answer: o.answer ?? '', solution: o.solution ?? '',
  });

  const groupLabel = (sec) => [sec.part, sec.no].filter(Boolean).join('·');

  for (const sec of sections) {
    const gl = groupLabel(sec);
    const t = sec.type;
    const meta = sec.meta;

    const secStart = sec.idxs[0] ?? 0;
    const secEnd = sec.idxs[sec.idxs.length - 1] ?? secStart;

    if (t === 'writing') {
      const lines = sec.lines;
      const sp = lines[0] ? splitQuestionNumber(lines[0]) : null;
      const no = sp && /^\d+$/.test(String(sp.no)) && Number(sp.no) > 25 ? String(sp.no) : '';
      const stem = (sp ? [sp.rest, ...lines.slice(1)] : lines).join('\n').trim();
      questions.push(mkq({ no, group: gl, part: sec.part, sectionNo: sec.no, stem, type: 'writing', score: meta.total ?? meta.perScore, materialId: null, lineStart: secStart, lineEnd: secEnd }));
      continue;
    }

    if (t === 'choice' || t === 'listening') {
      let i = 0;
      while (i < sec.lines.length) {
        if (NUM_LINE.test(sec.lines[i])) {
          const startAt = i;
          const q = parseQuestionBlock(sec.lines, i);
          if (!q) { i += 1; continue; }
          i = q.end;
          questions.push(mkq({
            no: q.no, group: gl, part: sec.part, sectionNo: sec.no,
            stem: q.stem, options: q.options, type: t === 'listening' ? 'listening' : 'choice',
            score: meta.perScore, materialId: null,
            lineStart: sec.idxs[startAt] ?? secStart,
            lineEnd: sec.idxs[Math.min(q.end, sec.idxs.length) - 1] ?? secStart,
          }));
        } else i += 1;
      }
      continue;
    }

    if (t === 'grammar' || t === 'dialogue') {
      // 补全对话 / 短文填空：整段对话或短文 = 一个共享材料；
      // 填空号可能「独占一行」（如 41. like）或「行内」（如 How 41.__everything? / 46.__(they)），
      // 统一用 collectBlanks 抠出，每空 = 一道小题（填空题，无选项）。
      const nos = collectBlanks(sec.lines);
      const matId = addMaterial(t, sec.lines.join('\n'), nos, {
        lead: sec.label, lineStart: secStart,
      });
      for (const n of nos) {
        questions.push(mkq({
          no: String(n), group: gl, part: sec.part, sectionNo: sec.no,
          stem: '', options: [], type: t, score: meta.perScore, materialId: matId,
          // 空号嵌在行内，本题的原文对照 = 整段共享材料
          lineStart: secStart, lineEnd: secEnd,
        }));
      }
      continue;
    }

    // reading / cloze / seven：可能含多个篇章（A/B/C），按 PASSAGE_LETTER 切分
    const units = [];
    let unit = { lines: [], qIdx: [] };
    let i = 0;
    while (i < sec.lines.length) {
      const ln = sec.lines[i];
      const pl = PASSAGE_LETTER.exec(ln);
      if (pl && (unit.lines.length || unit.qIdx.length)) {
        units.push(unit);
        unit = { lines: [], qIdx: [] };
        i += 1;
        continue;
      }
      if (NUM_LINE.test(ln)) {
        const startAt = i;
        const q = parseQuestionBlock(sec.lines, i);
        if (!q) { i += 1; continue; }
        q.lineStart = sec.idxs[startAt] ?? secStart;
        q.lineEnd = sec.idxs[Math.min(q.end, sec.idxs.length) - 1] ?? secStart;
        unit.qIdx.push(q);
        i = q.end;
      } else {
        unit.lines.push(ln);
        i += 1;
      }
    }
    if (unit.lines.length || unit.qIdx.length) units.push(unit);

    for (const u of units) {
      const matStart = u.qIdx[0]?.lineStart ?? secStart;
      const metaU = { lead: sec.label, lineStart: matStart };
      if (!u.qIdx.length) {
        // 纯篇章没小题（漏切）：仍落成一个材料，便于老师补录
        if (u.lines.length) addMaterial(t, u.lines.join('\n'), [], metaU);
        continue;
      }
      const nos = u.qIdx.map((q) => q.no);
      const matId = addMaterial(t, u.lines.join('\n'), nos, metaU);
      for (const q of u.qIdx) {
        questions.push(mkq({
          no: q.no, group: gl, part: sec.part, sectionNo: sec.no,
          stem: q.stem, options: q.options, type: t, score: meta.perScore, materialId: matId,
          // 阅读/完形小题的原文对照 = 它自己在原文里的题块，不是整篇 passage
          lineStart: q.lineStart, lineEnd: q.lineEnd,
        }));
      }
    }
  }

  // 挂靠关系：材料组首题 lead，其余 child（标准 C）；并补 lineStart
  const nosOf = new Map();
  for (const q of questions) {
    if (!q.materialId) continue;
    if (!nosOf.has(q.materialId)) nosOf.set(q.materialId, []);
    nosOf.get(q.materialId).push(q);
  }
  for (const mat of materialGroups) {
    const qs = nosOf.get(mat.id) ?? [];
    qs.forEach((q, i) => {
      q.materialRole = i === 0 ? 'lead' : 'child';
      q.blankNo = i + 1;
    });
  }

  // ---------- 卷名 ----------
  const titleCandidate = preamble.find((l) => cleanPaperTitle(l) && cleanPaperTitle(l).length <= 40 && /(试卷|试题|考试|月考|期中|期末|模拟|调研|联考|测评|真题)/.test(cleanPaperTitle(l)));
  let title = cleanPaperTitle(titleCandidate ?? preamble.find((l) => cleanPaperTitle(l))?.slice(0, 40) ?? '');
  const firstQuestionLine = Number(questions[0]?.lineStart);
  if (Number.isFinite(firstQuestionLine)) {
    for (let i = 0; i < firstQuestionLine; i += 1) {
      const firstHeader = findNextPaperBoundary(bodyLines, i);
      if (firstHeader?.firstQuestionLine === firstQuestionLine) {
        title = cleanPaperTitle(firstHeader.title, title);
        break;
      }
    }
  }

  // P0-④：材料出处统一回填卷名，让材料卡能追回原卷
  for (const mat of materialGroups) if (!mat.source) mat.source = title;

  // P0-①：卷末答案/解析回填（上层 splitAnswerKey 不认英语的【答案】标签）。
  // 汇编多卷的答案区只有题号、没有可靠卷册归属时，不能把相同题号的答案复制到每一卷。
  const backfill = parsedAnswers && !paperBoundaries.length
    ? backfillEnglishAnswers(questions, parsedAnswers)
    : { filledAnswers: 0, filledSolutions: 0 };

  // ---------- 体检报告 ----------
  const warnings = [];
  if (answerSplit.found && !paperBoundaries.length) {
    warnings.push(`已读到卷末答案区：回填 ${backfill.filledAnswers} 题答案、${backfill.filledSolutions} 题解析`);
  }
  if (answerSplit.found && paperBoundaries.length) {
    warnings.push('英语汇编的卷末答案/解析没有可靠的逐卷标识，已暂停按重复题号自动回填，避免答案串卷；请在各卷批次内分别补充答案和解析。');
  }
  const numbered = questions.filter((q) => /^\d+$/.test(String(q.no)));
  const nos = numbered.map((q) => Number(q.no)).filter((n) => n > 0);
  if (nos.length) {
    const max = Math.max(...nos);
    const missing = [];
    for (let n = 1; n <= max; n += 1) if (!nos.includes(n)) missing.push(n);
    if (missing.length) warnings.push(`缺题号 ${missing.join('、')}：可能有一题没切开，或被并进上一题`);
    const disorder = [];
    for (let i = 1; i < nos.length; i += 1) if (nos[i] < nos[i - 1]) disorder.push(nos[i]);
    if (disorder.length) warnings.push(`题号顺序乱了（${disorder.slice(0, 6).join('、')}）`);
  }
  const needMat = questions.filter((q) => ['reading', 'cloze', 'seven'].includes(q.type) && !q.materialId);
  if (needMat.length) warnings.push(`有 ${needMat.length} 道阅读/完形题没挂到篇章材料（${needMat.map((q) => q.no).join('、')}），请回原文核对`);

  // lines 用「剥离答案区后的正文」，题目 lineStart/lineEnd 就是按它算的；
  // 若返回原始 rawLines，校对页原文对照会整体错位。
  if (paperBoundaries.length) {
    warnings.push(`检测到 ${paperBoundaries.length} 处疑似多套试卷分界；已保留全部试题，导入时会按卷册拆成独立待校对批次`);
  }
  // 保留页标记并按过滤后的 bodyLines 行号回填页码，确保 PDF/图片题目仍指向原始页。
  const pageAt = (at) => {
    let page = null;
    for (let i = 0; i <= Math.min(Number(at) || 0, bodyLines.length - 1); i += 1) {
      const mark = /^\[\[PAGE:(\d+)\]\]$/.exec(String(bodyLines[i] ?? '').trim());
      if (mark) page = Number(mark[1]);
    }
    return page;
  };
  for (const q of questions) {
    const start = Math.max(0, Number(q.lineStart) || 0);
    let end = Math.min(bodyLines.length - 1, Number(q.lineEnd ?? start));
    while (end > start && /^\[\[PAGE:\d+\]\]$/.test(String(bodyLines[end] ?? '').trim())) end -= 1;
    q.page = pageAt(start);
    q.pageEnd = pageAt(end) ?? q.page;
    // 页标记只负责溯源，不能泄漏到题干/选项或校对预览。
    q.stem = String(q.stem ?? '').replace(/\[\[PAGE:\d+\]\]/g, '').trim();
    q.options = (q.options ?? []).map((value) => String(value ?? '').replace(/\[\[PAGE:\d+\]\]/g, '').trim());
  }

  return { title, questions, materialGroups, lines: bodyLines, warnings, paperBoundaries };
}

export function describe() {
  return { id: 'english-splitter', label: '英语切题', implemented: true };
}
