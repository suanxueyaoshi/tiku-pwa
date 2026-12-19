// 识图前处理：裁掉纯白外边距，让 PP/Ollama 把像素用在正文上。
// 只在浏览器里做；Node 测试/没有 canvas 时原样返回。

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

/** 用行投影方差估计小角度倾斜，返回纠偏后的 PNG；没有明显倾斜原样返回 */
export async function deskewForOcr(dataUrl, { maxAngle = 3, step = 0.5 } = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return dataUrl;
  try {
    const img = await loadImage(dataUrl);
    const nw = img.naturalWidth || img.width;
    const nh = img.naturalHeight || img.height;
    const scale = Math.min(1, 500 / Math.max(nw, nh));
    const w = Math.max(1, Math.round(nw * scale));
    const h = Math.max(1, Math.round(nh * scale));
    let best = null;
    for (let a = -maxAngle; a <= maxAngle + 1e-9; a += step) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.translate(w / 2, h / 2);
      ctx.rotate((a * Math.PI) / 180);
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      const px = ctx.getImageData(0, 0, w, h).data;
      const counts = new globalThis.Float64Array(h);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 2) {
          const i = (y * w + x) * 4;
          if (px[i] < 180) counts[y] += 1;
        }
      }
      let mean = 0;
      for (const v of counts) mean += v;
      mean /= h;
      let variance = 0;
      for (const v of counts) variance += (v - mean) ** 2;
      if (!best || variance > best.variance) best = { angle: a, variance };
    }
    if (!best || Math.abs(best.angle) < 0.25) return dataUrl;
    const out = document.createElement('canvas');
    out.width = nw;
    out.height = nh;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, nw, nh);
    ctx.translate(nw / 2, nh / 2);
    ctx.rotate((best.angle * Math.PI) / 180);
    ctx.drawImage(img, -nw / 2, -nh / 2);
    return out.toDataURL('image/png');
  } catch {
    return dataUrl;
  }
}

export async function enhanceForOcr(dataUrl, { contrast = 1.2, deskew = true } = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return dataUrl;
  if (deskew) dataUrl = await deskewForOcr(dataUrl);
  try {
    const img = await loadImage(dataUrl);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth || img.width;
    c.height = img.naturalHeight || img.height;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    // 浏览器支持 canvas filter；不支持时原样绘制
    ctx.filter = `grayscale(1) contrast(${Number(contrast) || 1.2})`;
    ctx.drawImage(img, 0, 0);
    // 去灰底：按亮度 95 分位当“白”，把阴影/灰背景拉回白
    const data = ctx.getImageData(0, 0, c.width, c.height);
    const px = data.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < px.length; i += 4) hist[px[i]] += 1;
    const total = Math.max(1, px.length / 4);
    let acc = 0;
    let high = 255;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc / total >= 0.95) { high = v; break; }
    }
    if (high >= 80 && high < 250) {
      const scale = 255 / high;
      for (let i = 0; i < px.length; i += 4) {
        const v = Math.min(255, Math.round(px[i] * scale));
        px[i] = v; px[i + 1] = v; px[i + 2] = v;
      }
      ctx.putImageData(data, 0, 0);
    }
    return c.toDataURL('image/png');
  } catch {
    return dataUrl;
  }
}

export async function trimWhiteMargins(dataUrl, { padding = 12, threshold = 248, mime = 'image/png', quality } = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return dataUrl;
  try {
    const img = await loadImage(dataUrl);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return dataUrl;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0);

    const data = ctx.getImageData(0, 0, w, h).data;
    let left = w, top = h, right = -1, bottom = -1;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        if (data[i + 3] < 8) continue;
        if (data[i] >= threshold && data[i + 1] >= threshold && data[i + 2] >= threshold) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (right < left || bottom < top) return dataUrl;

    const pad = Math.max(0, Number(padding) || 0);
    const sx = Math.max(0, left - pad);
    const sy = Math.max(0, top - pad);
    const ex = Math.min(w, right + 1 + pad);
    const ey = Math.min(h, bottom + 1 + pad);
    // 几乎没裁到东西就别重编码
    if ((ex - sx) * (ey - sy) > w * h * 0.96) return dataUrl;

    const out = document.createElement('canvas');
    out.width = ex - sx;
    out.height = ey - sy;
    out.getContext('2d').drawImage(canvas, sx, sy, out.width, out.height, 0, 0, out.width, out.height);
    // 默认仍是 PNG（别处调用不受影响）；切题链路传 mime/quality 直接出 JPEG，少一次大图重编码
    return quality ? out.toDataURL(mime, quality) : out.toDataURL(mime);
  } catch {
    return dataUrl;
  }
}

