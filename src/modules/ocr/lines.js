// 答案页行框：纯 canvas 找“有墨/空白”的横向文字带，给答案行做近似高亮。
// 不是 OCR 字符坐标，按行分带；没有 canvas 时返回空，不影响识别。
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

export async function imageSizeOf(dataUrl) {
  if (typeof Image === 'undefined') return null;
  try {
    const img = await loadImage(dataUrl);
    return { w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
  } catch {
    return null;
  }
}

export function normalizeBox(box, w, h) {
  const b = (box ?? []).map(Number);
  if (b.length < 4 || !w || !h) return null;
  const top = Math.max(0, Math.min(1, b[1] / h));
  const height = Math.max(0.002, Math.min(1 - top, (b[3] - b[1]) / h));
  return { top, height };
}

export async function detectTextBands(dataUrl) {  if (typeof document === 'undefined' || typeof Image === 'undefined') return [];
  try {
    const img = await loadImage(dataUrl);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return [];
    const sw = Math.min(700, w);
    const sh = Math.max(1, Math.round((h * sw) / w));
    const c = document.createElement('canvas');
    c.width = sw;
    c.height = sh;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, sw, sh);
    ctx.drawImage(img, 0, 0, w, h, 0, 0, sw, sh);
    const px = ctx.getImageData(0, 0, sw, sh).data;
    const bands = [];
    let start = -1;
    for (let y = 0; y < sh; y += 1) {
      let dark = 0;
      for (let x = 0; x < sw; x += 1) {
        const i = (y * sw + x) * 4;
        if (px[i] < 210 || px[i + 1] < 210 || px[i + 2] < 210) dark += 1;
      }
      const ink = dark / sw > 0.008;
      if (ink && start < 0) start = y;
      if (!ink && start >= 0) {
        if (y - start >= 3) bands.push({ top: start / sh, height: (y - start) / sh });
        start = -1;
      }
    }
    if (start >= 0) bands.push({ top: start / sh, height: (sh - start) / sh });
    // 合并太近的带（表格线/上下标）
    const merged = [];
    for (const b of bands) {
      const last = merged[merged.length - 1];
      if (last && b.top - (last.top + last.height) < 0.006) {
        const end = Math.max(last.top + last.height, b.top + b.height);
        last.height = end - last.top;
      } else merged.push({ ...b });
    }
    return merged;
  } catch {
    return [];
  }
}

/** 把 OCR 文本行按顺序近似对到图片文字带；行数不一致时按比例取最近带 */
export function lineBoxesFor(text, bands) {
  const lines = String(text ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (!lines.length || !bands?.length) return lines.map(() => null);
  return lines.map((_, i) => {
    const at = Math.min(bands.length - 1, Math.floor((i / lines.length) * bands.length));
    return bands[at] ?? null;
  });
}

/** 找一个答案在 OCR 文本里的行号（用于把答案行对到原图） */
export function findAnswerLine(text, no, answer) {
  const lines = String(text ?? '').split(/\r?\n/).map((x) => x.trim());
  const n = String(no ?? '').replace(/[^\d]/g, '');
  const a = String(answer ?? '').trim();
  if (!n) return -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.includes(n)) continue;
    if (!a || line.includes(a)) return i;
  }
  for (let i = 0; i < lines.length; i += 1) if (lines[i].includes(n)) return i;
  return -1;
}
