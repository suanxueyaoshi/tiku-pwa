// 自动检查：帮老师把"一眼能看出来的错"先挑出来
// 目标：**只让老师看有问题的**，没问题的批量通过。
// 原则：宁可多报（false positive 只是多点一次），不可漏报（漏了就得人肉看）。
import { validateAnswer } from '../importer/answer-validate.js';
import { checkAttribution } from './attribution.js';

const LATEX_ISSUES = [
  { code: 'empty-sup', re: /\^\{\}|_ \{\}|\^\{ \}/, msg: '有空的上下标（指数/下标可能丢了）' },
  { code: 'left-right', test: (s) => count(s, '\\left') !== count(s, '\\right'), msg: '\\left 和 \\right 不配对' },
  { code: 'brace', test: (s) => braceBalance(s) !== 0, msg: '花括号不配对' },
  { code: 'infty-broken', re: /\\in fty|\\in\{ft/, msg: '无穷符号被拆开了' },
  { code: 'stray-bars', re: /\\left\|\s*\\right\||\\left\.\s*\\right\./, msg: '有多余的空括号' },
  { code: 'empty-matrix', re: /\\begin\{matrix\}\s*(\\\\\s*)?\\end\{matrix\}/, msg: '有空矩阵' },
  { code: 'raw-placeholder', re: /〔公式〕/, msg: '还有"〔公式〕"占位（公式没读出来）' },
  { code: 'broken-command', re: /\\(cap|cup|notin|in(?!fty)|le(?!ft|q)|ge(?!q)|ne(?!q))[A-Za-z]/, msg: '公式命令和字母粘在一起（如 \\capN）' },
];

function count(s, token) {
  return (String(s ?? '').split(token).length - 1);
}

function braceBalance(s) {
  let depth = 0;
  for (const ch of String(s ?? '')) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    if (depth < 0) return depth;
  }
  return depth;
}

/** 从文本里抓数字（用于发现"数字丢了"） */
function numbersIn(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(/\d+(?:\.\d+)?/g)) out.add(m[0]);
  return out;
}

/**
 * P0-⑦ 题解错位检测（跨页切分最常见的事故）：
 * 解析前段的数字/单位，应该能在题干+选项里找到对应；一个都对不上就标可疑。
 * 只做 warn，不拦入库——老师可能就是要先存后改。
 * 只在「解析够长、且解析里确实有数字」时才判断，避免误伤纯文字解析。
 */
function solutionMismatch(stem, options, solution) {
  const sol = String(solution ?? '').trim();
  if (sol.length < 20) return false;                 // 短解析信息量不够，别猜
  const head = sol.slice(0, 160);                   // 只看前段，后面可能是拓展/另解
  const solNums = [...numbersIn(head)].filter((n) => n.length >= 2 || Number(n) > 9);
  if (solNums.length < 2) return false;
  const qNums = numbersIn([stem, ...(options ?? [])].join(' '));
  const overlap = solNums.filter((n) => qNums.has(n)).length;
  // 解析里 ≥2 个实质数字、且一个都没在题干出现 → 很可能挂到别题的解析了
  return overlap === 0;
}

const LETTERS = 'ABCDEFGH';

function isChoice(type) {
  return type === 'choice' || type === 'multi';
}

/**
 * 检查一条草稿。
 * 返回 [{ level: 'error'|'warn', msg }]
 */
export function auditDraft(d) {
  const issues = [];
  const add = (level, msg, cat = 'structure') => issues.push({ level, msg, cat });

  const stem = String(d.stem ?? '').trim();
  const options = (d.options ?? []).map((o) => String(o ?? '').trim()).filter(Boolean);
  const answer = String(d.answer ?? '').trim();
  const solution = String(d.solution ?? '').trim();
  const all = [stem, ...options, answer, solution].join('\n');

  // ① 空/太短
  if (!stem) add('error', '题干是空的');
  else if (stem.length < 6) add('warn', '题干很短，可能没切全');

  // ② 公式类
  for (const rule of LATEX_ISSUES) {
    const hit = rule.test ? rule.test(all) : rule.re.test(all);
    if (hit) add(rule.code === 'raw-placeholder' ? 'error' : 'warn', rule.msg, 'formula');
  }
  // ②' 渲染回读：导入时用 KaTeX 真渲染过，渲不出来的公式一定有问题（识别坏了 / 命令拼错）
  const mathFailed = Number(d.mathFailed) || 0;
  if (mathFailed > 0) {
    add('warn', `有 ${mathFailed} 处公式渲染不出来（识别可能出错，回原页对一下）`, 'formula');
  }
  if (d.formulaPending && mathFailed === 0 && !/〔公式〕/.test(all)) {
    add('warn', '原卷公式仍以图片保留，尚未转成可校验公式；请对照原卷确认', 'formula');
  }
  if (d.imagePending) {
    add('warn', '原卷题图未能完整显示或挂载，请回看原卷确认题干/选项是否缺图', 'image');
  }
  if (d.figureConflict) {
    add('warn', '题图有多个候选归属，请回看原卷确认', 'image');
  }

  // ③ 选择题必须有选项
  if (isChoice(d.type)) {
    if (options.length < 2) add('error', `选择题却只有 ${options.length} 个选项`);
    const letters = options.map((o) => /^([A-H])\s*[.．、]/.exec(o)?.[1]).filter(Boolean);
    if (options.length && letters.length < options.length) {
      add('warn', '选项没有 A/B/C/D 编号');
    }
    if (letters.length >= 2) {
      for (let i = 1; i < letters.length; i++) {
        if (letters[i].charCodeAt(0) !== letters[i - 1].charCodeAt(0) + 1) {
          add('warn', `选项字母不连续（${letters.join('')}）`);
          break;
        }
      }
    }
    if (!answer) add('warn', '选择题没有答案', 'answer');
    else if (answer.length > 1 && !/^[A-H](、[A-H])*$/.test(answer)) {
      add('warn', `答案格式可疑：${answer.slice(0, 8)}`);
    }
  }

  // ④ 填空题答案
  if (d.type === 'fill' && !answer) add('warn', '填空题没有答案', 'answer');

  // ⑤ 题解错位：解析里的数字一个都没在题干/选项出现
  if (solution && solutionMismatch(stem, options, solution)) {
    add('warn', '解析里的数字和题干对不上，可能挂到别题的解析了', 'solution');
  }

  // ⑤' 三因子归属校验：原文切片题号 ↔ 草稿题号（硬证据），指纹/解析标记作旁证。
  //    只在题号明确串了时才报，且用 attribution 类复用现有告警框。
  const attr = checkAttribution(d);
  if (attr) add('warn', attr.msg, attr.cat);

  // P0-⑥ 按题型的答案格式校验（答案字母超出选项数、七选五答案格式、
  // 语法填空答案是单字母、空数≠答案条数、写作缺解析、题型不在学科字典内…）。
  // 全部是 warn，绝不拦截入库；规则本身保守，拿不准就不报。
  const answerCheck = validateAnswer({
    stem, options, answer, solution,
    subject: d.subject ?? '', type: d.type ?? '',
  });
  for (const issue of answerCheck.issues) {
    add('warn', issue.message, 'answer');
  }

  // ⑥ 数字漂移：原文里有、切出来的内容里没有
  const src = String(d.sourceText ?? '');
  if (src) {
    const srcNums = numbersIn(src);
    const parsedNums = numbersIn([stem, ...options].join(' '));
    const missing = [...srcNums].filter((n) => !parsedNums.has(n) && n.length > 0);
    if (missing.length >= 3) {
      add('warn', `原文里的数字有 ${missing.length} 个没出现在题里（可能丢内容）：${missing.slice(0, 6).join('、')}`);
    }
  }

  return issues;
}

/** 汇总：有多少条可以"自动通过"（没有任何 error/warn） */
export function auditSummary(drafts) {
  let clean = 0;
  let onlyAnswer = 0;
  const flagged = [];
  const onlyAnswerIds = [];
  for (const d of drafts) {
    const issues = auditDraft(d);
    if (!issues.length) { clean++; continue; }
    if (issues.every((i) => i.cat === 'answer')) { onlyAnswer++; onlyAnswerIds.push(d.id); }
    flagged.push({ id: d.id, issues });
  }
  return {
    total: drafts.length,
    clean,
    onlyAnswer,
    onlyAnswerIds,
    flagged: flagged.length,
    byId: new Map(flagged.map((f) => [f.id, f.issues])),
  };
}
