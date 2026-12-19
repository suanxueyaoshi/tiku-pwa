// 题目级区域：把整页图按 PP 给出的题目 y 坐标切成单题图。
// 只在浏览器里有 canvas 时生效；没有坐标就返回空，不硬猜。
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

function crop(img, sx, sy, sw, sh, { mime = 'image/png', quality } = {}) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw));
  c.height = Math.max(1, Math.round(sh));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return quality ? c.toDataURL(mime, quality) : c.toDataURL(mime);
}

/**
 * 一次解码整页图，之后多次裁切复用同一张 Image。
 * 自动切 N 道题原来要解码 N 次整页大图（scale=3 的 A3 页图十几 MB），现在一页只解码一次。
 * crop() 的 mime/quality 可让题图直接出 JPEG，省掉中间的 PNG 重编码。
 */
export async function pageCropper(dataUrl) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  try {
    const img = await loadImage(dataUrl);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) return null;
    return {
      width,
      height,
      crop(box, { pad = 6, mime = 'image/png', quality } = {}) {
        const [x1, y1, x2, y2] = (box ?? []).map(Number);
        if (![x1, y1, x2, y2].every(Number.isFinite) || x2 <= x1 || y2 <= y1) return '';
        const sx = Math.max(0, x1 - pad);
        const sy = Math.max(0, y1 - pad);
        const ex = Math.min(width, x2 + pad);
        const ey = Math.min(height, y2 + pad);
        return crop(img, sx, sy, ex - sx, ey - sy, { mime, quality });
      },
    };
  } catch {
    return null;
  }
}

/** 按页面坐标 [x1,y1,x2,y2] 裁一块；给表格/图形/公式区域用。签名不变，内部复用 pageCropper。 */
export async function cropPageBox(dataUrl, box, { pad = 6 } = {}) {
  const pc = await pageCropper(dataUrl);
  return pc ? pc.crop(box, { pad }) : '';
}

/** 裁出来的题图统一到长边 2400、去白边、JPEG 0.92：不改变题目内容。
 *  讲评页「按图切题」与校对页「回原卷重裁」共用这一套，保证两处画质一致。
 *  顺序很重要：trimWhiteMargins 逐像素扫描，放在全分辨率上会慢一个量级。 */
export async function cleanCrop(dataUrl) {
  let out = dataUrl;
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = dataUrl;
    });
    const maxW = 2400;
    const scale = Math.min(1, maxW / (img.naturalWidth || img.width || maxW));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    out = canvas.toDataURL('image/jpeg', 0.92);
  } catch { /* 保持原图，后面仍尝试去白边 */ }
  try {
    const { trimWhiteMargins } = await import('./preprocess.js');
    out = await trimWhiteMargins(out, { padding: 4, mime: 'image/jpeg', quality: 0.92 });
  } catch { /* 保持缩放后的图 */ }
  return out;
}
