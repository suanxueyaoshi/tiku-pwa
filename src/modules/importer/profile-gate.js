// P1-⑧ · profile 松紧度收口（让 minStem / maxNumber 真的生效）
// ---------------------------------------------------------------------------
// 起因：profiles.js 里给每科定义了 minStem / maxNumber / splitSections 三个旋钮，
//   但 minStem 只在 importer/index.js 的通用 push() 里被读了一次；语文/英语走自己的
//   专用管线（splitPaperChinese / splitPaperEnglish）提前 return，从不读 profile；
//   maxNumber 更是全工程零引用。等于「装了旋钮没接线」。
//
// 这里在**所有切题管线的共同出口**（coverage.finalizeSplit）统一跑一次体检：
//   · minStem：题干短得离谱、又没有选项/答案/解析/材料的碎片 → 提示可能是切碎了
//   · maxNumber：题号超过本学科上限 → 提示可能是页码/年份被当成题号
//
// 规矩（沿用 P0）：**只提示，不删题、不改题**。老师可能就是要先入库再改。
// 也不在这里偷偷过滤，免得把真实的小题吞掉。
// ---------------------------------------------------------------------------
import { profileOf } from './profiles.js';

const textOf = (v) => String(v ?? '');

/** 题干有效长度：图片占位、空白、题号前缀都不算内容 */
export function stemLength(q) {
  return textOf(q?.stem)
    .replace(/\[\[IMG:\d+\]\]/g, '')
    .replace(/^\s*\d{1,3}\s*[.．、)）]\s*/, '')
    .replace(/\s+/g, '')
    .trim().length;
}

/** 这题有没有「即使题干短也不该当碎片」的其它内容 */
function hasBody(q) {
  return (Array.isArray(q?.options) ? q.options.length : 0) > 0
    || !!textOf(q?.answer).trim()
    || !!textOf(q?.solution).trim()
    || !!q?.materialId
    || (Array.isArray(q?.parts) ? q.parts.length : 0) > 0;
}

function noOf(q) {
  const n = Number(String(q?.no ?? '').match(/^\d{1,4}/)?.[0] ?? NaN);
  return Number.isFinite(n) ? n : null;
}

/**
 * 按某科 profile 给一批切好的题做体检。
 * @param {Array} questions 切题结果
 * @param {object|string} profile profileOf() 的结果，或直接给学科 id
 * @returns {{ checked:number, minStem:number, maxNumber:number, issues:Array, warnings:Array }}
 */
export function profileGate(questions, profile = 'general') {
  const p = typeof profile === 'string' ? profileOf(profile) : (profile ?? profileOf('general'));
  const minStem = Number(p.minStem ?? 0);
  const maxNumber = Number(p.maxNumber ?? 200);
  const list = Array.isArray(questions) ? questions : [];
  const issues = [];

  for (const q of list) {
    const at = `第 ${q?.no ?? '?'} 题`;
    if (minStem > 0 && stemLength(q) < minStem && !hasBody(q)) {
      issues.push({ code: 'stem-too-short', no: q?.no ?? '', at, detail: `题干只有 ${stemLength(q)} 字，低于${p.id ?? '本学科'}下限 ${minStem}，可能是切碎的残片` });
    }
    const n = noOf(q);
    if (n != null && n > maxNumber) {
      issues.push({ code: 'number-out-of-range', no: q?.no ?? '', at, detail: `题号 ${n} 超过上限 ${maxNumber}，可能是页码/年份被当成了题号` });
    }
  }

  const warnings = issues.slice(0, 4).map((x) => `${x.at}：${x.detail}`);
  if (issues.length > 4) warnings.push(`另有 ${issues.length - 4} 道类似的题，见体检明细`);
  return { checked: list.length, minStem, maxNumber, issues, warnings };
}

/** 给校对页/体检面板用的一句话 */
export function profileSummary(report) {
  if (!report?.issues?.length) return '';
  const short = report.issues.filter((x) => x.code === 'stem-too-short').length;
  const over = report.issues.filter((x) => x.code === 'number-out-of-range').length;
  const bits = [];
  if (short) bits.push(`${short} 道疑似碎片`);
  if (over) bits.push(`${over} 道题号越界`);
  return `松紧度体检（${report.minStem} 字 / ${report.maxNumber} 号）：${bits.join('、')}`;
}
