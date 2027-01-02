// 整页 OCR 分块：长页/手机拍照页按横向切片，减少模型一次输出被截断。
// 只做“切图 + 合并文本”，不做版面语义判断；切缝留 overlap。

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

function cropToDataUrl(img, sx, sy, sw, sh) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw));
  c.height = Math.max(1, Math.round(sh));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

/** 找左右两栏之间的竖向空白带；找不到返回 null */
function findGutter(img, w, h) {
  const sw = Math.min(500, w);
  const sh = Math.max(1, Math.round((h * sw) / w));
  const c = document.createElement('canvas');
  c.width = sw;
  c.height = sh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h, 0, 0, sw, sh);
  const data = ctx.getImageData(0, 0, sw, sh).data;
  const dark = new Array(sw).fill(0);
  for (let y = 0; y < sh; y += 2) {
    for (let x = 0; x < sw; x += 1) {
      const i = (y * sw + x) * 4;
      if (data[i] < 220 || data[i + 1] < 220 || data[i + 2] < 220) dark[x] += 1;
    }
  }
  const rows = Math.ceil(sh / 2);
  const x0 = Math.floor(sw * 0.28);
  const x1 = Math.ceil(sw * 0.72);
  let run = null;
  let best = null;
  for (let x = x0; x <= x1; x += 1) {
    if (dark[x] / rows < 0.01) {
      if (!run) run = { a: x, b: x };
      else run.b = x;
    } else if (run) {
      if (!best || run.b - run.a > best.b - best.a) best = run;
      run = null;
    }
  }
  if (run && (!best || run.b - run.a > best.b - best.a)) best = run;
  if (!best || best.b - best.a < sw * 0.04) return null;
  return { x1: (best.a / sw) * w, x2: ((best.b + 1) / sw) * w };
}

function findBands(img, sx, sw, h) {
  const sampleW = Math.min(320, Math.max(40, sw));
  const sampleH = Math.min(900, h);
  const scaleX = sampleW / sw;
  const scaleY = sampleH / h;
  const c = document.createElement('canvas');
  c.width = sampleW;
  c.height = sampleH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, sampleW, sampleH);
  ctx.drawImage(img, sx, 0, sw, h, 0, 0, sampleW, sampleH);
  const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
  const bands = [];
  let start = -1;
  for (let y = 0; y < sampleH; y += 1) {
    let dark = 0;
    for (let x = 0; x < sampleW; x += 1) {
      const i = (y * sampleW + x) * 4;
      if (data[i] < 220 || data[i + 1] < 220 || data[i + 2] < 220) dark += 1;
    }
    const hasInk = dark / sampleW > 0.006;
    if (hasInk && start < 0) start = y;
    if (!hasInk && start >= 0) {
      bands.push({ y: start / scaleY, h: (y - start) / scaleY });
      start = -1;
    }
  }
  if (start >= 0) bands.push({ y: start / scaleY, h: (sampleH - start) / scaleY });
  return bands.filter((b) => b.h >= 4);
}

/** 先按“有墨/空白”切内容带，再把相邻带合并到不超过 maxHeight */
function sliceColumnBlocks(img, sx, sw, h, maxHeight, overlap) {
  const bands = findBands(img, sx, sw, h);
  if (!bands.length) return [cropToDataUrl(img, sx, 0, sw, h)];
  const out = [];
  let group = null;
  const flush = () => {
    if (!group) return;
    const pad = 4;
    const y = Math.max(0, group.y - pad);
    const hh = Math.min(h - y, group.h + pad * 2);
    out.push(cropToDataUrl(img, sx, y, sw, hh));
    group = null;
  };
  for (const b of bands) {
    if (b.h > maxHeight) {
      flush();
      let y = Math.max(0, b.y - 4);
      const end = Math.min(h, b.y + b.h + 4);
      while (y < end) {
        const hh = Math.min(maxHeight, end - y);
        out.push(cropToDataUrl(img, sx, y, sw, hh));
        if (y + hh >= end) break;
        y += Math.max(200, maxHeight - overlap);
      }
      continue;
    }
    if (!group) { group = { y: b.y, h: b.h }; continue; }
    const gap = b.y - (group.y + group.h);
    if (group.h + Math.max(0, gap) + b.h <= maxHeight) {
      group.h = b.y + b.h - group.y;
    } else {
      flush();
      group = { y: b.y, h: b.h };
    }
  }
  flush();
  return out;
}

export async function splitImageBlocks(dataUrl, { maxHeight = 1500, overlap = 80 } = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return [dataUrl];
  try {
    const img = await loadImage(dataUrl);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return [dataUrl];
    // 长页才需要切；短图不折腾
    if (h <= maxHeight * 1.05) return [dataUrl];

    // 两栏试卷：先左栏后右栏，避免模型左右串行
    if (h > 600 && h > w * 0.8) {
      const g = findGutter(img, w, h);
      if (g && g.x1 > w * 0.15 && w - g.x2 > w * 0.15) {
        return [
          ...sliceColumnBlocks(img, 0, g.x1, h, maxHeight, overlap),
          ...sliceColumnBlocks(img, g.x2, w - g.x2, h, maxHeight, overlap),
        ];
      }
    }
    return sliceColumnBlocks(img, 0, w, h, maxHeight, overlap);
  } catch {
    return [dataUrl];
  }
}

export function mergeBlockText(parts) {
  const out = [];
  for (const part of parts) {
    const lines = String(part ?? '').split(/\r?\n/).map((x) => x.trimEnd());
    for (const line of lines) {
      if (!line.trim()) continue;
      if (out.length && out[out.length - 1].trim() === line.trim()) continue;
      out.push(line);
    }
  }
  return out.join('\n');
}

export async function ocrImageBlocks(dataUrl, { ocr, onProgress, maxHeight = 1500, overlap = 80 } = {}) {
  const blocks = await splitImageBlocks(dataUrl, { maxHeight, overlap });
  const texts = [];
  let failed = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    onProgress?.(`识别第 ${i + 1}/${blocks.length} 块…`);
    try {
      const r = await ocr(blocks[i]);
      if (r?.text) texts.push(r.text);
    } catch { failed += 1; }
  }
  return { text: mergeBlockText(texts), blocks: blocks.length, failed };
}
