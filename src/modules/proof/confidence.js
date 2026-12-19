// 逐字段可信度：题干、选项、答案分开算，给校对页标黄/排序用。
import { THRESHOLDS as T } from '../parser/thresholds.js';

function base(d) {
  const stem = String(d?.stem ?? '').trim();
  const options = (d?.options ?? []).map((x) => String(x ?? '').trim()).filter(Boolean);
  const answer = String(d?.answer ?? '').trim();
  return { stem, options, answer, type: d?.type ?? 'fill' };
}

export function fieldConfidence(d) {
  const { stem, options, answer, type } = base(d);
  const reasons = { stem: [], options: [], answer: [] };

  let s = 100;
  if (!stem) { s = 0; reasons.stem.push('题干为空'); }
  else {
    if (stem.length < 6) { s -= 30; reasons.stem.push('题干太短'); }
    if (!/[\u4e00-\u9fa5]/.test(stem) && stem.length > 20) { s -= 20; reasons.stem.push('几乎没有中文，可能串行'); }
    if (/\^\{\}|_\{\}/.test(stem)) { s -= 15; reasons.stem.push('空上下标'); }
    if (/（\s*）|\(\s*\)/.test(stem) && type === 'fill') { s -= 8; reasons.stem.push('填空但没有空位'); }
    if ((stem.match(/\[\[IMG:\d+\]\]/g) ?? []).length) { s -= 10; reasons.stem.push('图片占位未挂上'); }
  }

  let o = 100;
  if (type === 'choice' || type === 'multi') {
    if (!options.length) { o = 20; reasons.options.push('选择题没有选项'); }
    else if (![3, 4, 5, 6].includes(options.length)) { o = 55; reasons.options.push(`选项 ${options.length} 个，数量可疑`); }
    else if (options.some((x) => !/^[A-H]\s*[.．、]/.test(x))) { o = 65; reasons.options.push('选项缺少 A/B/C/D 编号'); }
  } else if (!options.length) o = 100;

  let a = 100;
  if (!answer) { a = type === 'choice' || type === 'multi' ? 35 : 45; reasons.answer.push('没有答案'); }
  else if (type === 'choice' && !/^[A-H](、[A-H])*$/.test(answer)) { a = 55; reasons.answer.push('答案不是 A/B/C/D 格式'); }
  else if (answer.length > 40) { a = 70; reasons.answer.push('答案很长，可能混入解析'); }

  const overall = Math.round(s * 0.5 + o * 0.3 + a * 0.2);
  return { stem: Math.max(0, s), options: Math.max(0, o), answer: Math.max(0, a), overall, reasons };
}

/**
 * 三档分流（第4批）：high / mid / low。阈值来自 thresholds.js，不再各处写死 70/85。
 * mid 档 = 值得先用确定性规则修一遍、再交人工的那一档（规则只给候选，仍要人点采用）。
 */
export function confidenceTier(d, calibration = null) {
  const c = fieldConfidence(d);
  const low = Number(calibration?.mid) || T.review.lowConfidence;
  const high = Math.max(low + 1, Number(calibration?.high) || T.review.highConfidence);
  const tier = c.overall >= high ? 'high' : c.overall >= low ? 'mid' : 'low';
  return { ...c, tier, thresholds: { low, high } };
}

/**
 * 中档的确定性规则修候选：只处理「有唯一正确答案、不靠猜」的情况。
 * 铁律：只出候选，绝不自动写草稿、不自动入库——老师点「采用」才生效。
 * 目前覆盖：选项编号从 (1)(2)(3)(4) 规范成 A/B/C/D（纯格式，不改内容）。
 */
export function midTierCandidates(d = {}) {
  const out = [];
  const opts = Array.isArray(d.options) ? d.options : [];
  const norm = opts.map((o, i) => {
    const s = String(o ?? '').trim();
    const m = /^[（(]?([1-4])[)）]?\s*[.．、]?\s*([\s\S]*)$/.exec(s);
    return m ? `${'ABCD'[Number(m[1]) - 1]}．${m[2]}`.trim() : s;
  });
  if (norm.some((x, i) => x !== String(opts[i] ?? '').trim())) {
    out.push({
      field: 'options',
      from: [...opts],
      to: norm,
      why: '选项编号 (1)(2)(3)(4) 规范成 A/B/C/D，内容未改',
      rule: 'option-label',
    });
  }
  return out;
}
