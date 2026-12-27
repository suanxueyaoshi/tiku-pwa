// 汇编试卷边界识别：兼容「年份/地区」与「学科试题」分成多行的真实卷头。
const PAGE_MARK = /^\[\[(?:PAGE|IMG|TBL):\d+\]\]$/;

const NOISE = [
  /^(注意事项|考生须知|密封线|绝密|机密)/,
  /考试时间|答题时间|满分\s*[:：]|共\s*\d+\s*页|第\s*\d+\s*页/,
  /考生务必将|用铅笔把|用黑色签字笔|写在答题卡|答案标号涂黑/,
  /^(姓名|班级|学号|考号|准考证号)\s*[:：_]/,
];

function cleanTitle(value) {
  return String(value ?? '')
    .replace(/\[\[(?:PAGE|IMG|TBL):\d+\]\]/g, '')
    .replace(/数\s+学/g, '数学')
    .replace(/\s+/g, ' ')
    .trim();
}

function isYearHeader(line) {
  return /^[^0-9]{0,16}(?:19|20)\d{2}\s*年/.test(String(line ?? '').trim());
}

function isPaperTitle(line) {
  const value = cleanTitle(line);
  const compact = value.replace(/\\s+/g, '');
  const hasSubject = /(?:语文|数学|英语|物理|化学|生物|历史|地理|政治|综合)/.test(compact);
  const hasYear = /(?:19|20)\\d{2}年/.test(compact);
  const hasYearAndPaperWord = /(?:19|20)\\d{2}年.{0,30}(?:试卷|试题)/.test(compact);
  // OCR 可能把学科识别成「数 学」，真实卷头也可能没有「试题」二字。
  // 仅在同一卷头同时出现年份和明确学科时放宽，避免普通说明误判。
  return value.length <= 60
    && ((/(?:试卷|试题)/.test(compact) && (hasSubject || hasYearAndPaperWord)) || (hasYear && hasSubject))
    && !/(?:本试卷|本次考试|满分|共\\d+题)/.test(compact);
}

/**
 * 从卷头起始行识别下一套试卷。
 * 支持「2026年山东省春季高考」+「语文试题」这类多行标题，
 * 但必须在卷头后找到重新从 1 开始的题号，才确认边界。
 */
export function findNextPaperBoundary(lines, titleIndex, { maxTitleLines = 8, maxQuestionLines = 60 } = {}) {
  const first = cleanTitle(lines?.[titleIndex]);
  if (!first || (!isYearHeader(first) && !isPaperTitle(first))) return null;

  let titleEndLine = titleIndex;
  let titleParts = [first];
  if (!isPaperTitle(first)) {
    let titleAt = -1;
    const end = Math.min(lines.length, titleIndex + maxTitleLines + 1);
    for (let i = titleIndex + 1; i < end; i += 1) {
      const line = cleanTitle(lines[i]);
      if (!line || PAGE_MARK.test(String(lines[i] ?? '').trim()) || NOISE.some((re) => re.test(line))) continue;
      titleParts.push(line);
      if (isPaperTitle(titleParts.join(' '))) { titleAt = i; break; }
      if (/^\d{1,3}\s*[.．、]/.test(line)) break;
    }
    if (titleAt < 0) return null;
    titleEndLine = titleAt;
  }

  const title = cleanTitle(titleParts.join(' ')).slice(0, 80);
  const scanEnd = Math.min(lines.length, titleEndLine + maxQuestionLines + 1);
  for (let i = titleEndLine + 1; i < scanEnd; i += 1) {
    const raw = String(lines[i] ?? '').trim();
    const line = cleanTitle(raw);
    if (!line || PAGE_MARK.test(raw) || NOISE.some((re) => re.test(line))) continue;
    if (/^(?:[一二三四五六七八九十]+\s*[、.．]|第[一二三四五六七八九十]+部分|卷[一二三四五六七八九十]+)$/.test(line)) continue;
    const numbered = /^(\d{1,3})\s*[.．、)]/.exec(line);
    if (numbered) {
      if (Number(numbered[1]) !== 1) return null;
      return { title, lineStart: titleIndex, titleEndLine, firstQuestionLine: i };
    }
  }
  return null;
}

/** 去掉内部页/图/表标记，绝不把它们显示成卷名。 */
export function cleanPaperTitle(value, fallback = '') {
  const title = cleanTitle(value);
  if (title && !PAGE_MARK.test(title)) return title;
  const backup = cleanTitle(fallback);
  return PAGE_MARK.test(backup) ? '' : backup;
}
