// P1 · AI 定点兜底通道（2026-11-20）
// ---------------------------------------------------------------------------
// 这是"split 用途"第一次真正接云端模型。铁律：
// 1) 只有独立评估判低分 / 切不出 / 题数明显偏少时才联网，常规卷零 token；
// 2) AI 只出结构化候选，**规则有否决权**：题干锚点 + schema 校验不过就退回；
// 3) 失败纠正重试 1 次封顶，仍失败静默退回规则结果，不打断老师；
// 4) 绝不静默换模型：noSwitch:true，限流也不弹框、不切备用模型；
// 5) 所有候选仍进「待校对」，人工确认才入库——AI 不写库；
// 6) 机构不配云端 AI（ai.isReady()=false）就是纯规则，界面不新增任何开关。
// ---------------------------------------------------------------------------
import * as ai from '../ai/index.js';
import { looseJson } from '../assistant/studio/llm.js';
import { anchorCheck, anchorNorm } from './evaluate.js';

export const RESCUE_THRESHOLD = 70;
export const MAX_TARGETS = 12;
export const MAX_ATTEMPTS = 2;          // 首发 + 纠正重试 1 次
export const MAX_SOURCE_CHARS = 20000;

/** 度数 OCR 误识别：5100 ↔ 51°，只在三角函数/角标上下文认，别把"5100 米"改掉 */
function compareNorm(s = '') {
  const t = String(s ?? '').replace(/(∠\s*[A-Za-z]\s*=|sin|cos|tan)\s*5100/gi, '$1 51°');
  return anchorNorm(t).replace(/51°/g, '51');
}

/** 合法修正：AI 只把 OCR 度数还原，其余逐字一致 */
function allowedCorrection(before = '', after = '') {
  return compareNorm(before) === compareNorm(after) && String(before) !== String(after);
}

/**
 * 判断这份卷子是否需要 AI 兜底。只读、纯函数。
 * @returns {{needed:boolean, targets:Array, reasons:string[], wholeText:boolean}}
 */
export function needsRescue(result = {}, opts = {}) {
  const questions = Array.isArray(result.questions) ? result.questions : [];
  const threshold = Number(opts.threshold) || RESCUE_THRESHOLD;
  const reasons = [];
  const weak = questions.filter((q) => (Number(q.confidence ?? 100) < threshold)
    || q.anchorStatus === 'miss' || q.anchorStatus === 'partial');
  const wholeText = questions.length === 0;
  if (wholeText) reasons.push('规则没切出题');
  if (weak.length) reasons.push(`${weak.length} 道独立评估偏低`);
  const expected = Number(opts.expected) || 0;
  if (expected > 0 && questions.length > 0 && questions.length < expected * 0.6) {
    reasons.push(`题数偏少（${questions.length}/${expected}）`);
  }
  return {
    needed: reasons.length > 0,
    targets: weak.slice(0, MAX_TARGETS),
    reasons,
    wholeText,
  };
}

/** 候选结构校验：schema + 锚点 + 唯一性。规则对 AI 有否决权。 */
export function validateCandidate(c = {}, original = {}, sourceText = '') {
  const errors = [];
  const stem = String(c.stem ?? '').trim();
  if (!stem || stem.length < 6) errors.push('题干为空或过短');
  const before = String(original.stem ?? '');
  // AI 候选必须逐字来自原文：全部探针命中才算过；只有部分命中（典型是 AI 改了数值）
  // 一律拦下。度数 OCR 还原是唯一白名单修正。
  if (anchorCheck(stem, sourceText).status !== 'hit' && !allowedCorrection(before, stem)) {
    errors.push('题干在原文找不到（疑似改写/幻觉）');
  }
  if (stem.length < compareNorm(before).length * 0.6) errors.push('题干大幅缩短');
  const options = Array.isArray(c.options) ? c.options : [];
  if (options.length && (options.length < 2 || options.length > 6)) errors.push('选项个数不合法');
  const letters = options.map((o) => String(o).trim()[0]).join('');
  // 选项必须从 A 开始连续；只查字母集合会把 A/C 这种断号放过去。
  if (options.length && letters.split('').some((ch, i) => ch !== String.fromCharCode(65 + i))) {
    errors.push('选项字母不连续');
  }
  const answer = String(c.answer ?? '').trim();
  if (options.length && answer && !answer.split(/\s|或|、|,/).every((x) => /^[A-H]$/.test(x))) {
    errors.push('选择题答案不是 A-H');
  }
  return { ok: errors.length === 0, errors };
}

function buildMessages({ text, targets, wholeText, errors = [] }) {
  const shown = String(text ?? '').slice(0, MAX_SOURCE_CHARS);
  const targetDesc = wholeText
    ? '整卷没切出题，请直接从原文抽出所有题目。'
    : '只处理下面这些题号，其他题不要动：\n'
      + targets.map((q) => `第 ${q.no ?? '?'} 题，当前题干：${String(q.stem ?? '').slice(0, 180)}`).join('\n');
  const fix = errors.length
    ? `\n上一次输出没过规则校验，错误：${errors.join('；')}。这次必须修正，不要重复同样的错误。`
    : '';
  const system = [
    '你是试卷录入的语义整理助手，只做切分边界修正，不做解题。',
    '严格输出 JSON 数组，不要解释文字。每项字段：no / stem / options / answer / type。',
    '铁律：stem 必须逐字摘自原文，**不得改写、不得补全、不得编造选项或答案**。',
    '只修正"切错边界、漏切选项、题号串行"，拿不准就保留原样。',
    '度数 OCR 误识别可以还原：角标或 sin/cos/tan 后面的 5100 还原为 51°。',
    '没答案就返回空字符串，绝不猜。',
  ].join('\n');
  const user = `原文（逐字）：\n<source>\n${shown}\n</source>\n\n${targetDesc}${fix}\n\n输出 JSON：`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/** 从模型答复里取题目数组，宽容处理围栏和包裹对象 */
export function parseCandidates(raw = '') {
  const j = looseJson(raw);
  if (Array.isArray(j)) return j;
  if (j && typeof j === 'object') {
    for (const k of ['questions', 'items', 'data', 'result']) if (Array.isArray(j[k])) return j[k];
  }
  return [];
}

/**
 * 后台兜底。传进来的 result 会被就地替换 questions（只有校验通过的题）。
 * 返回同一个 result + rescue 元信息；任何异常都静默退回原规则结果。
 */
export async function rescueSplitResult(rawText = '', result = {}, opts = {}) {
  const meta = { used: false, model: '', rescued: 0, rejected: 0, reasons: [], failed: false };
  const out = { ...result, rescue: meta, questions: Array.isArray(result.questions) ? [...result.questions] : [] };
  const plan = needsRescue(result, opts);
  meta.reasons = plan.reasons;
  if (!plan.needed) return out;
  if (!ai.isReady()) { meta.reasons.push('未配置云端 AI，保持纯规则'); return out; }

  const targets = plan.wholeText ? [] : plan.targets;
  const sourceText = plan.wholeText
    ? String(rawText ?? '')
    : (opts.sourceOf ? targets.map((q) => String(opts.sourceOf(q) ?? '')).join('\n') : String(rawText ?? ''));
  let errors = [];
  let candidates = [];

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      // 关键：task=split 让服务端按用途选模型；noSwitch=true 保证后台不弹框、不静默换模型。
      const r = await ai.chatText(buildMessages({ text: rawText, targets, wholeText: plan.wholeText, errors }), {
        task: 'split',
        noSwitch: true,
        timeoutMs: 90000,
      });
      meta.model = String(r.model || '');
      candidates = parseCandidates(r.content);
      if (!candidates.length) { errors = ['没返回合法 JSON 题目数组']; continue; }
      errors = [];
      break;
    } catch (err) {
      errors = [String(err?.message || 'AI 接口异常')];
    }
  }
  if (errors.length || !candidates.length) {
    meta.failed = true;
    meta.reasons.push('AI 兜底失败，已退回规则结果');
    return out;
  }

  if (plan.wholeText) {
    // 原本 0 题：只接纳通过锚点的候选，绝不因为模型说有题就写库
    const byNo = new Map();
    for (const c of candidates) {
      const v = validateCandidate(c, {}, sourceText);
      if (!v.ok) { meta.rejected += 1; continue; }
      const q = {
        no: String(c.no ?? '').trim(),
        stem: String(c.stem).trim(),
        options: Array.isArray(c.options) ? c.options.map(String) : [],
        answer: String(c.answer ?? '').trim(),
        type: String(c.type ?? 'fill'),
        rescuedByAi: true,
        rescueModel: meta.model,
      };
      if (!byNo.has(q.no)) { byNo.set(q.no, q); meta.rescued += 1; }
    }
    out.questions = [...byNo.values()];
    meta.used = out.questions.length > 0;
    return out;
  }

  const byNo = new Map(targets.map((q) => [String(q.no), q]));
  for (const c of candidates) {
    const original = byNo.get(String(c.no ?? ''));
    if (!original) continue;
    const v = validateCandidate(c, original, sourceText);
    if (!v.ok) { meta.rejected += 1; continue; }
    const idx = out.questions.indexOf(original);
    if (idx < 0) continue;
    out.questions[idx] = {
      ...original,
      stem: String(c.stem).trim(),
      ...(Array.isArray(c.options) && c.options.length ? { options: c.options.map(String) } : {}),
      ...(String(c.answer ?? '').trim() ? { answer: String(c.answer).trim() } : {}),
      rescuedByAi: true,
      rescueModel: meta.model,
    };
    meta.rescued += 1;
  }
  meta.used = meta.rescued > 0;
  return out;
}
