// PDF 读法自动判定：文字版直接抽字，扫描版按图片逐页识别。
// ---------------------------------------------------------------------------
// 以前录题页有个「高级选项 → PDF 当图片逐页识别」复选框，让老师自己判断 scanned
// 还是文字版。老师不该替系统做这个判断：判错了要么跑几十秒白花钱，要么题全空。
// 这里只读一次 PDF 的文字层（不渲染图片、不调 AI），给出走哪条路的决定。
// ---------------------------------------------------------------------------

import { openSource } from './source.js';
import { humanError } from '../../ui/errors.js';

/**
 * 文字层只是"壳"（水印/页眉）而不是正文：正文全在图里。
 * 判据必须保守——只在明确拿到 stats、且每页只有几行字、同时确有图片时才命中，
 * 避免把正常的短文字卷误判成扫描件白花钱。
 * 真实案例：2019 山东春考数学（浏览器能抽到两行"咨询微信/QQ群"水印，
 * quality.level=medium，但每页仅 1 行、共 8 张整页图），旧逻辑判成文字版只切出 1 题。
 */
function textLayerIsShell(src, pages) {
  const stats = src.quality?.stats;
  if (!stats || typeof stats.lines !== 'number') return false;
  const lines = Number(stats.lines) || 0;
  const images = Number(stats.images) || 0;
  const perPage = Number(stats.perPage) || 0;
  return lines <= pages * 3 && images > 0 && perPage < 200;
}

/** 根据解析结果决定读法。纯函数，方便单测；src 来自 openSource。 */
export function decidePdfMode(src = {}) {
  const hasText = Boolean(src.hasText);
  const level = String(src.quality?.level ?? '');
  const pages = Math.max(1, Number(src.pages) || 1);
  // 没有文字层 = 扫描件；整体质量 poor = 文字层基本不可用（乱码/空页多）。
  // 文字层只是水印壳（每页几行 + 有图）= 正文在图里，也要走整页 OCR，
  // 否则直接抽文字只会抽到水印、切出 0~1 题（2019 山东春考实测）。
  // medium 不强制整页 OCR：那条路已有 ocrBadPages 只补差页，更省。
  const shell = hasText && textLayerIsShell(src, pages);
  // 准确率优先：文字层只是 medium 但页面含公式/图时，不再为了省钱直接抽文字。
  const stats = src.quality?.stats;
  const formulaOrFigure = Boolean(stats) && (Number(stats.formulas) > 0 || Number(stats.images) > 0);
  const mediumRisky = level === 'medium' && formulaOrFigure;
  const asImage = !hasText || level === 'poor' || shell || mediumRisky;
  const why = !hasText ? '这份 PDF 没有文字层，按扫描件逐页识别'
    : shell ? '文字层只有几行水印/页眉，正文在图里，按扫描件逐页识别'
      : level === 'poor' ? '文字层太差，按扫描件逐页识别'
        : mediumRisky ? '文字层一般且页面有公式/图，按整页识别避免公式被抽坏'
        : '';
  return {
    asImage,
    pages,
    level: level || 'unknown',
    reason: asImage ? why : '这份 PDF 文字层质量足够，直接抽文字',
  };
}

/** 选文件后立即调用：在云端识别之前就把复选框该勾不该勾定下来。 */
export async function probePdfMode(fileName, bytes) {
  try {
    const src = await openSource(fileName, bytes, { pdfTables: false, pdfVectors: false, pdfForms: false });
    return decidePdfMode(src);
  } catch (e) {
    // 读不动文字层就按扫描件走，至少不会把整份卷判成空题；页数让界面按文件大小估。
    return {
      asImage: true,
      pages: 0,
      level: 'unknown',
      reason: `文字层读取失败（${humanError(e).slice(0, 40)}），按扫描件处理`,
    };
  }
}
