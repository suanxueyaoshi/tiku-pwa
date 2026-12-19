// 文档素材：图片裁白边/去重/分类，表格/图片占位符拆分。纯代码，不接模型。
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

/** 浏览器里做图片预处理；Node 测试没有 canvas 时原样返回 */
export async function classifyImage(dataUrl) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return { label: '', dataUrl };
  try {
    const { trimWhiteMargins } = await import('../ocr/preprocess.js');
    dataUrl = await trimWhiteMargins(dataUrl, { padding: 8 });
    const img = await loadImage(dataUrl);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return { label: '', dataUrl };
    const scale = Math.min(1, 360 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    const rows = new Uint32Array(c.height);
    const cols = new Uint32Array(c.width);
    let ink = 0;
    for (let y = 0; y < c.height; y += 1) {
      for (let x = 0; x < c.width; x += 1) {
        const i = (y * c.width + x) * 4;
        if (px[i] < 170) { rows[y] += 1; cols[x] += 1; ink += 1; }
      }
    }
    const hLines = [...rows].filter((n) => n > c.width * 0.55).length;
    const vLines = [...cols].filter((n) => n > c.height * 0.55).length;
    let label = '示意图';
    if (hLines >= 3 && vLines >= 3) label = '表格图';
    else if (h < 90 || h / Math.max(1, w) < 0.35) label = '公式图';
    return { label, dataUrl, width: w, height: h, ink: ink / (c.width * c.height) };
  } catch {
    return { label: '', dataUrl };
  }
}

/** 去重 + 跳过空白/过小图 + 给图片加分类说明；保持原顺序 */
export async function refineImageBlocks(blocks) {
  const out = [];
  const seen = new Set();
  for (const b of blocks) {
    if (b.type !== 'image' || !b.dataUrl) { out.push(b); continue; }
    if (seen.has(b.dataUrl)) continue;
    seen.add(b.dataUrl);
    const info = await classifyImage(b.dataUrl);
    if (info.width && (info.width < 12 || info.height < 12)) continue;
    if (typeof info.ink === 'number' && info.ink < 0.0005) continue;
    out.push({ ...b, dataUrl: info.dataUrl, caption: b.caption || info.label });
  }
  return out;
}

/** 一行里的 [[IMG:n]] / [[TBL:n]]：返回纯文字和索引，保持前后位置 */
export function splitAssetMarkers(line) {
  const s = String(line ?? '');
  const images = [...s.matchAll(/\[\[IMG:(\d+)\]\]/g)].map((m) => Number(m[1]));
  const tables = [...s.matchAll(/\[\[TBL:(\d+)\]\]/g)].map((m) => Number(m[1]));
  const text = s.replace(/\[\[(?:IMG|TBL|PAGE):\d+\]\]/g, '').trim();
  return { text, images, tables };
}
