// P1-④ · 题目溯源字段（题卡 / bank.save 共用）
// ---------------------------------------------------------------------------
// 已有：sourceText（原文片段）、batchId（导入批次）、page（页码）、source（来源描述）。
// 补四个：version（题目数据结构版本）、change_log（改了什么）、
//         source_file（原始文件名/文档 id）、bbox（这道题在原版面上的框）。
//
// 设计取舍：
//   · 老数据没有这些字段 → 全部给安全的空值，绝不因为缺字段拒绝入库。
//   · bbox 只做形状规范化，不猜坐标；OCR 没给就是 null。
//   · change_log 限长，避免一次校对把一条记录撑爆本地库。
//   · 参考 QTI 的字段设计思路，但**不实现任何 XML 绑定**。
//   · 第 3 层：另记 rulesVersion（阈值表版本），争议题能按当时配置原样重跑。
//     它和 version（题目数据结构版本）是两回事，不要混用。
// ---------------------------------------------------------------------------
import { RULES_VERSION } from '../parser/thresholds.js';

export const PROVENANCE_VERSION = 2;
const MAX_LOG = 200;

/** bbox 统一成 [x1, y1, x2, y2]；认不出来就 null（不瞎编坐标） */
export function normalizeBbox(v) {
  if (v == null || v === '') return null;
  let nums = null;
  if (Array.isArray(v) && v.length >= 4) nums = v.slice(0, 4);
  else if (typeof v === 'object') {
    if (Array.isArray(v.bbox)) nums = v.bbox.slice(0, 4);
    else if (Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y))) {
      const w = Number(v.w ?? v.width ?? (Number(v.x2) - Number(v.x)));
      const h = Number(v.h ?? v.height ?? (Number(v.y2) - Number(v.y)));
      nums = [v.x, v.y, Number(v.x) + w, Number(v.y) + h];
    } else if (Number.isFinite(Number(v.x1))) nums = [v.x1, v.y1, v.x2, v.y2];
  } else if (typeof v === 'string') {
    const m = v.match(/-?\d+(?:\.\d+)?/g);
    if (m && m.length >= 4) nums = m.slice(0, 4);
  }
  if (!nums) return null;
  const out = nums.map((n) => Number(n));
  if (out.some((n) => !Number.isFinite(n))) return null;
  return out;
}

const str = (v) => String(v ?? '').trim();

/**
 * 从题卡/草稿生成四字段。纯函数，不碰数据库、不联网。
 * @param {object} q 题目（可能带 sourceDocId / regions / bbox / change_log / version）
 * @param {object} ctx 可选上下文 { sourceFile, version, bbox }
 */
export function buildProvenance(q = {}, ctx = {}) {
  // 真文件名优先：老数据的 source_file 有时只存了内部 doc id，显示出来像乱码。
  const sourceFile = str(ctx.sourceFile) || str(q.sourceFileName) || str(q.source_file) || str(q.sourceFile) || str(q.sourceDocId);
  const regions = Array.isArray(q.regions) ? q.regions : [];
  const bboxRaw = q.bbox ?? ctx.bbox ?? (regions.length ? regions[0] : null);
  const rawLog = Array.isArray(q.change_log) ? q.change_log : [];
  const ver = Number(q.version ?? ctx.version ?? PROVENANCE_VERSION);
  return {
    version: Number.isFinite(ver) && ver > 0 ? ver : PROVENANCE_VERSION,
    rulesVersion: str(q.rulesVersion) || str(ctx.rulesVersion) || RULES_VERSION,
    change_log: rawLog.slice(-MAX_LOG),
    source_file: sourceFile,
    bbox: normalizeBbox(bboxRaw),
  };
}

/** patch 合入时保住溯源，别让一次局部更新把 source_file / change_log 冲掉 */
export function mergeProvenance(q = {}, patch = {}) {
  const base = buildProvenance(q);
  return {
    version: patch.version ?? base.version,
    rulesVersion: str(patch.rulesVersion) || base.rulesVersion,
    change_log: Array.isArray(patch.change_log) ? patch.change_log.slice(-MAX_LOG) : base.change_log,
    source_file: str(patch.source_file) || str(patch.sourceFile) || base.source_file,
    bbox: patch.bbox !== undefined ? normalizeBbox(patch.bbox) : base.bbox,
  };
}

/** 讲评/题库详情用的一句话溯源 */
export function provenanceSummary(p) {
  const bits = [];
  if (p?.source_file) bits.push(`原卷 ${p.source_file}`);
  if (Array.isArray(p?.bbox) && p.bbox.length === 4) bits.push(`版面框 ${p.bbox.map((n) => Math.round(n)).join(',')}`);
  const n = Array.isArray(p?.change_log) ? p.change_log.length : 0;
  if (n) bits.push(`改过 ${n} 次`);
  if (p?.rulesVersion) bits.push(`规则 ${p.rulesVersion}`);
  return bits.join(' · ');
}
