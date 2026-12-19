// 导入质量评分：不判断“模型准不准”，只看这份材料是否适合直接入库。
// 分数只用来提示老师重点校对，不自动拒收。

function count(text, re) {
  return (String(text ?? '').match(re) ?? []).length;
}

export function scoreText(text, { pages = 1, images = 0, tables = 0, formulas = 0, hasTextLayer = true } = {}) {
  const s = String(text ?? '');
  const chars = s.replace(/\s+/g, '').length;
  const pageCount = Math.max(1, Number(pages) || 1);
  const perPage = chars / pageCount;
  const lines = s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const dup = lines.length ? (lines.length - new Set(lines).size) / lines.length : 0;
  const bad = count(s, /[\uFFFD\uE000-\uF8FF]/g);
  const boxes = count(s, /□/g);
  const readable = count(s, /[A-Za-z\u4e00-\u9fa5]/g) / Math.max(1, chars);
  const reasons = [];

  let score = 100;
  if (!hasTextLayer) { score -= 10; reasons.push('没有文字层，靠 OCR'); }
  if (perPage < 20) { score -= 55; reasons.push('每页文字很少，可能是图片题'); }
  else if (perPage < 80) { score -= 30; reasons.push('每页文字偏少，建议检查图片/表格'); }
  if (bad > 0 && bad / Math.max(1, chars) > 0.02) { score -= 25; reasons.push('有乱码字符'); }
  if (readable < 0.15) { score -= 40; reasons.push('文字层编码异常/大部分不是可读文字'); }
  if (boxes > 0 && boxes / Math.max(1, chars) > 0.03) { score -= 15; reasons.push('有较多看不清的字'); }
  if (dup > 0.25) { score -= 20; reasons.push('重复行较多'); }
  if (images > 20 && perPage < 60) { score -= 10; reasons.push('图片多、文字少'); }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const level = score >= 75 ? 'good' : score >= 45 ? 'medium' : 'poor';
  return {
    score, level, reasons,
    stats: { chars, pages: pageCount, perPage: Math.round(perPage), lines: lines.length, dupRatio: Math.round(dup * 100), images, tables, formulas, hasTextLayer },
  };
}

export function qualityLabel(q) {
  if (!q) return '';
  return q.level === 'good' ? '文本提取较好' : q.level === 'medium' ? '文本提取一般' : '文本提取较差';
}

/* ---------------- A5：把「切题对不对」纳入质量分 ---------------- */
// 旧版 scoreText 只看文字通不通顺，实测「只切出 8/146 题」时仍然给 100 分，
// 会误导老师以为导入成功。这里补三个可量化的切题指标。

const PLACE = /\[\[IMG:\d+\]\]|〔公式〕|【公式】|（空）|（见图）|原卷公式\/图形/g;

/** 从切题结果里收集「切出几题 / 原文约几个题号 / 缺几个号 / 几处占位符」 */
export function collectSplitStats(questions, sourceText) {
  const list = Array.isArray(questions) ? questions : [];
  const sourceNos = (String(sourceText ?? '').match(/^\s*\d{1,3}\s*[.．、]/gm) ?? []).length;
  const nos = list.map((q) => Number(q?.no)).filter((n) => Number.isFinite(n) && n > 0);
  const max = nos.length ? Math.max(...nos) : 0;
  const seen = new Set(nos);
  let missing = 0;
  for (let i = 1; i <= max; i += 1) if (!seen.has(i)) missing += 1;
  let placeholders = 0;
  for (const q of list) {
    const s = [q?.stem ?? '', ...(q?.options ?? [])].join('\n');
    placeholders += (String(s).match(PLACE) ?? []).length;
  }
  return { count: list.length, sourceNos, missing, placeholders };
}

/** 在原有质量分基础上追加切题扣分；不传 split 时原样返回，旧调用零影响 */
export function withSplitQuality(quality, split) {
  if (!split) return quality;
  const q = quality ?? { score: 100, level: 'good', reasons: [], stats: {} };
  let score = Number(q.score) || 0;
  const reasons = [...(q.reasons ?? [])];
  if (split.sourceNos >= 3 && split.count < split.sourceNos * 0.6) {
    score -= 45;
    reasons.push(`只切出 ${split.count} 题，原文约 ${split.sourceNos} 个题号：可能漏题`);
  }
  if (split.missing >= 3 && split.missing / Math.max(1, split.count) > 0.1) {
    score -= 12;
    reasons.push(`缺 ${split.missing} 个题号，可能有题没切开`);
  }
  if (split.placeholders > 0 && split.placeholders / Math.max(1, split.count) > 0.3) {
    score -= 12;
    reasons.push(`${split.placeholders} 处公式/图形仍是占位符`);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    ...q,
    score,
    level: score >= 75 ? 'good' : score >= 45 ? 'medium' : 'poor',
    reasons,
    stats: { ...(q.stats ?? {}), split },
  };
}
