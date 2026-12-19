// ⑥ 按题型的答案格式校验 —— 独立纯函数模块
// ---------------------------------------------------------------------------
// 定位：现有 auditDraft / validateCard / confidenceOf 只做「通用」校验（非空、
//   A–H 格式、≤80 字、选项数……）。本模块补的是「按 subject + type + options + stem
//   判断这条答案可不可疑」这一层，供校对 / 导入接线调用。
//
// 三条硬规矩（来自任务约束）：
//   1. 只提示 / 扣分，绝不拦截入库 —— 所有 issue.level 一律 'warn'，老师可能想先入库后改。
//   2. 保守，拿不准就不报 —— 规则都只在「信号明确」时触发，宁可漏不可误伤。
//   3. 纯函数：只 import 纯字典 SUBJECTS，不碰 data / auth、不联网、不改写入参、
//      对任何输入都返回 { issues, penalty }，永不抛错。
//
// 返回：{ issues: [{ code, level, message }], penalty }
//   penalty = 建议从「可信度（100 分制，见 normalize.js/confidenceOf）」里扣掉的分，
//   为各命中问题扣分之和并夹到 [0,100]；接线方可直接 confidence -= penalty。
// ---------------------------------------------------------------------------
import { SUBJECTS } from '../subject/index.js';

/* ---------------- 常量 ---------------- */

// 有选项、答案应为字母的题型。
// seven 走专属规则 b；grammar / correction 走 c；writing / essay 走 e；这些都不进通用 a。
const CHOICE_TYPES = new Set(['choice', 'multi', 'listening', 'reading', 'cloze', 'dialogue']);
const WRITING_TYPES = new Set(['writing', 'essay']);
const SEVEN_MAX = 'G';

// 语法填空 / 短文改错的空：__(提示词) 或一段连续下划线 ___(≥2)。
const GRAMMAR_BLANK_RE = /_{2,}\([^)]*\)|_{2,}/g;
// 语文默写的空：（1）(2) —— 沿用 card.js / normalize.js 的 R5 语义。
const DICTATION_BLANK_RE = /[（(]\s*\d+\s*[）)]/g;
// 解析里「明确写出结论」的信号词（刻意不含单独的「选 / 选项 / 排除」，避免误伤）。
const CONCLUSION_RE = /(?:故选|应选|正确答案为|正确选项为|正确答案|答案为|答案选|答案是)\s*([A-H])(?![A-Za-z])/g;

// 每个 code 的建议扣分，量级对齐 confidenceOf（轻 10~15、重 20）。
const PENALTY_OF = {
  'answer-letter-out-of-range': 15,
  'single-choice-multiple-letters': 15,
  'multi-choice-answer-format': 10,
  'seven-answer-format': 15,
  'grammar-single-letter-answer': 10,
  'grammar-blank-count-mismatch': 15,
  'dictation-blank-count-mismatch': 15,
  'writing-solution-missing': 15,
  'type-out-of-schema': 10,
  'answer-solution-conflict': 20,
};

/* ---------------- 小工具 ---------------- */

function text(v) {
  return String(v == null ? '' : v);
}

function normalizedOptions(v) {
  if (!Array.isArray(v)) return [];
  return v.map((o) => text(o).trim()).filter(Boolean);
}

/**
 * 只有当答案整体是「A–H 字母 + 常见分隔符」（可带「答案：/选」前缀）时，才返回字母数组；
 * 否则返回 null。带解释、公式、中文、T/F、√/× 的答案一律不参与字母级判断 —— 拿不准不报。
 *
 * 刻意「不」做小写→大写转换：英语冠词 a、单词 b 等小写字母若被当成选项字母会大面积误伤，
 * 故只认大写 A–H 与全角 Ａ-Ｈ；小写字母答案宁可漏报，也不误报。
 */
function choiceLettersOf(answer) {
  let s = text(answer)
    .replace(/[Ａ-Ｈ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .trim();
  if (!s) return null;
  s = s.replace(/^(?:参考答案|答案|答|选)\s*(?:是|为|：|:)?\s*/, '').trim();
  if (!s) return null;
  const cleaned = s
    .replace(/[\s、,，;；/＋+.．·|和与及]+/g, '')
    .replace(/选项|项/g, '');
  if (!/^[A-H]+$/.test(cleaned)) return null;
  return [...cleaned];
}

/** 从选项里抠出「A. / B）」这种编号字母；要求字母后是标点/空白/结尾，避免把英文单词首字母当编号。 */
function optionLetters(opts) {
  const out = [];
  for (const o of opts) {
    const m = /^\s*([A-H])(?:\s*[.．、)）:：]|\s|$)/.exec(o);
    if (m) out.push(m[1]);
  }
  return out;
}

/** 答案里超出选项范围的字母（去重后返回）。 */
function outOfRangeLetters(letters, opts) {
  if (opts.length < 2) return [];
  const uniq = [...new Set(letters)];
  const ols = optionLetters(opts);
  if (ols.length === opts.length) {
    const set = new Set(ols);
    return uniq.filter((l) => !set.has(l));
  }
  // 选项没可靠编号：退化为用「选项个数」当索引上限（A=1…）。
  return uniq.filter((l) => (l.charCodeAt(0) - 64) > opts.length);
}

/** 答案分成几条：沿用 R5 —— 按换行拆，去掉空行。 */
function answerItemCount(answer) {
  return text(answer).split(/\r?\n/).map((x) => x.trim()).filter(Boolean).length;
}

/**
 * 空数 ≠ 答案条数时提示（c2 / d 共用）。
 * 保守门槛：空数 > 0 且答案「明确换行分成 ≥2 条」才比较。
 * 单行答案常用逗号/分号/序号分隔多个空，条数数不准 —— 拿不准就不报。
 * （这比 R5 的「ansLines>0 即比较」更收紧，专门避开把一行多答案误报成条数不符。）
 */
function compareBlankCount(add, stem, answer, blankRe, code, label) {
  const blanks = [...text(stem).matchAll(blankRe)].length;
  const items = answerItemCount(answer);
  if (blanks > 0 && items >= 2 && blanks !== items) {
    add(code, `${label}：题干里数出 ${blanks} 个空，答案却分成了 ${items} 条，数量对不上，请核对`);
  }
}

/* ---------------- 主函数 ---------------- */

/**
 * 按题型校验一条答案。
 * @param {{stem?:string, options?:Array, answer?:string, solution?:string, subject?:string, type?:string}} input
 * @returns {{ issues: Array<{code:string, level:'warn'|'error', message:string}>, penalty:number }}
 */
export function validateAnswer(input) {
  try {
    // 不依赖默认参数解构：传 null / 数字 / 字符串也不能抛。
    const d = (input && typeof input === 'object') ? input : {};
    const stem = text(d.stem);
    const opts = normalizedOptions(d.options);
    const answer = text(d.answer);
    const solution = text(d.solution);
    const subject = text(d.subject || 'math');
    const type = text(d.type).trim();

    const issues = [];
    const add = (code, message) => issues.push({ code, level: 'warn', message });
    const letters = choiceLettersOf(answer);

    // ---- a / b / c：按题型的字母 / 填空规则 ----
    if (type === 'seven') {
      // b) 七选五：答案只能是 A–G 的单个字母
      if (letters && (letters.length !== 1 || letters[0] > SEVEN_MAX)) {
        add('seven-answer-format', `七选五答案只能是 A–G 的单个字母，现在是「${letters.join('')}」`);
      }
    } else if (type === 'grammar' || type === 'correction') {
      // c) 语法填空 / 短文改错：答案应是词或短语，不该是单个字母
      if (letters && letters.length === 1) {
        add('grammar-single-letter-answer', `语法填空 / 短文改错的答案应该是词或短语，不该只填一个字母「${letters[0]}」`);
      }
      compareBlankCount(add, stem, answer, GRAMMAR_BLANK_RE, 'grammar-blank-count-mismatch', '语法填空 / 短文改错');
    } else if (CHOICE_TYPES.has(type) || opts.length >= 2) {
      // a) 有选项的题：查字母范围、单选/多选的字母个数
      if (letters) {
        const over = outOfRangeLetters(letters, opts);
        if (over.length) {
          add('answer-letter-out-of-range', `答案里的「${over.join('')}」超出了选项范围（本题只有 ${opts.length} 个选项），请核对`);
        }
        // 单选/多选的「字母个数」只在题型明确时才判，避免漏标 multi 的多选题被当成单选误伤。
        if (CHOICE_TYPES.has(type)) {
          if (type === 'multi') {
            const uniq = new Set(letters);
            if (uniq.size < 2 || uniq.size !== letters.length) {
              add('multi-choice-answer-format', `多选题答案应至少 2 个不重复的字母，现在是「${letters.join('')}」`);
            }
          } else if (letters.length > 1) {
            add('single-choice-multiple-letters', `这是单选题，答案应该是单个字母，但填了「${letters.join('')}」`);
          }
        }
      }
    }

    // ---- d) 语文默写：空数 ≠ 答案条数（沿用 R5 语义） ----
    if (type === 'dictation') {
      compareBlankCount(add, stem, answer, DICTATION_BLANK_RE, 'dictation-blank-count-mismatch', '默写');
    }

    // ---- e) 写作类：答案可留空/写「略」，但解析必填 ----
    if (WRITING_TYPES.has(type) && !solution.trim()) {
      add('writing-solution-missing', '写作题答案可以留空或写「略」，但解析（或范文）不能缺，请补上');
    }

    // ---- f) 题型—学科一致性（与 type-schema.js 的 typeInSchema 同口径） ----
    // 空 type / 无效学科 / 未分类占位 一律跳过（拿不准不报）。
    const entry = Object.prototype.hasOwnProperty.call(SUBJECTS, subject) ? SUBJECTS[subject] : null;
    if (type && subject !== 'unclassified' && entry
        && !Object.prototype.hasOwnProperty.call(entry.types, type)) {
      add('type-out-of-schema', `题型「${type}」不在「${entry.name}」的标准题型里，可能是标错或字典未收；建议核对，并把原判定值保留到 typeRaw`);
    }

    // ---- g) 答案与解析里「明确结论」矛盾 ----
    // 收紧到：答案单字母 + 解析里恰好只有一个明确结论字母 + 二者不同。
    // 多选答案、多个结论、弱信号（排除A/选项A）、答案为文字 —— 全部跳过。
    if (solution.trim() && letters && letters.length === 1 && type !== 'multi') {
      const hits = [...solution.matchAll(CONCLUSION_RE)].map((m) => m[1]);
      const uniq = [...new Set(hits)];
      if (uniq.length === 1 && uniq[0] !== letters[0]) {
        add('answer-solution-conflict', `答案是 ${letters[0]}，但解析里明确写的是「选 ${uniq[0]}」，两处对不上，请核对`);
      }
    }

    const penalty = Math.max(0, Math.min(100,
      issues.reduce((sum, i) => sum + (PENALTY_OF[i.code] ?? 5), 0)));
    return { issues, penalty };
  } catch {
    // 输入再怪也不抛：拿不准就返回「无问题」的空结构，绝不拦截入库。
    return { issues: [], penalty: 0 };
  }
}
