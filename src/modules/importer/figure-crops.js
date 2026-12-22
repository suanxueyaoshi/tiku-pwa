// 按识别层给出的 bbox 回原页裁图，交给 createDrafts 按题号挂到草稿。
// 坐标是识别模型在原页图上的像素坐标（实测 2023 山东春考卷：直接裁即得完整图形）。
// 没有 canvas（Node 测试/服务端）时不硬猜，返回空数组由调用方照常导文字。
import { pageCropper } from '../ocr/regions.js';

/** 一条框能不能裁：太小的是噪声，越界的钳回页内 */
export function normalizeBox(bbox, width, height) {
  const raw = Array.isArray(bbox) ? bbox.slice(0, 4).map(Number) : [];
  if (raw.length < 4 || !raw.every(Number.isFinite)) return null;
  let [x1, y1, x2, y2] = raw;
  x1 = Math.max(0, Math.min(width, x1));
  y1 = Math.max(0, Math.min(height, y1));
  x2 = Math.max(0, Math.min(width, x2));
  y2 = Math.max(0, Math.min(height, y2));
  if (x2 - x1 < 20 || y2 - y1 < 20) return null;
  return [x1, y1, x2, y2];
}

/**
 * @param {string} dataUrl 用来识别的那张页图（增强后的版本，和 bbox 同一坐标系）
 * @param {Array<{no:string,page:number,bbox:number[]}>} figures parseFigureBoxes 的结果
 * @param {{cropper?:object,maxBoxes?:number}} opts cropper 可注入，便于无 DOM 环境测试
 * @returns {Array<{no:string,page:number,bbox:number[],dataUrl:string}>}
 */
export async function cropFigureBoxes(dataUrl, figures = [], { cropper = undefined, maxBoxes = 20 } = {}) {
  if (!Array.isArray(figures) || !figures.length) return [];
  let pc = cropper;
  if (!pc) { try { pc = await pageCropper(dataUrl); } catch { pc = null; } }
  if (!pc?.width || !pc?.height || typeof pc.crop !== 'function') {
    // 即使无法裁图，也不能丢掉歧义归属证据；原件仍由 sourceDocId 回查。
    return figures.slice(0, maxBoxes).filter((f) => f?.unassigned && Array.isArray(f?.bbox))
      .map((f) => ({ no: '', page: (Number(f.page) || 0) + 1, bbox: f.bbox.slice(0, 4).map(Number), unassigned: true, reason: f.reason || 'ambiguous-layout-owner', candidateNos: [...new Set((f.candidateNos ?? []).map(String).filter(Boolean))] }));
  }
  const out = [];
  for (const f of figures.slice(0, maxBoxes)) {
    // 歧义图不能丢弃，也不能复制挂到多个候选题；保留原页坐标和候选题号，
    // 由草稿层给候选题加人工确认标记。原始页凭 sourceDocId 回查。
    if (f?.unassigned) {
      const box = normalizeBox(f?.bbox, pc.width, pc.height);
      if (box) out.push({ no: '', page: (Number(f?.page) || 0) + 1, bbox: box, unassigned: true, reason: f.reason || 'ambiguous-layout-owner', candidateNos: [...new Set((f.candidateNos ?? []).map(String).filter(Boolean))] });
      continue;
    }
    const no = String(f?.no ?? '').replace(/[^\\d]/g, '');
    if (!no) continue;
    const box = normalizeBox(f?.bbox, pc.width, pc.height);
    if (!box) continue;
    const image = pc.crop(box, { pad: 6, mime: 'image/jpeg', quality: 0.92 });
    if (image) out.push({ no, page: (Number(f?.page) || 0) + 1, bbox: box, dataUrl: image });
  }
  return out;
}
