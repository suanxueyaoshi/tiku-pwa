// 统一的 [[IMG:n]] / [[TBL:n]] 占位符处理，避免每条导入路径各写一遍。
export const IMG_RE = /\[\[IMG:(\d+)\]\]/g;
export const TBL_RE = /\[\[TBL:(\d+)\]\]/g;
// 无题注的 Word 矢量图：解析时按正文位置留标记，切完题再按题号挂图。
// 和 [[IMG:n]] 分开，免得被「WMF 占位图不过滤下标」那套规则误伤。
export const FIG_RE = /\[\[FIG:(\d+)\]\]/g;

export function imageIndexes(q) {
  const marks = (s) => [...String(s ?? '').matchAll(IMG_RE)].map((m) => Number(m[1]));
  return [...marks(q?.stem), ...(q?.options ?? []).flatMap(marks)];
}

export function figureIndexes(s) {
  return [...String(s ?? '').matchAll(FIG_RE)].map((m) => Number(m[1]));
}

/**
 * 这张图能不能直接挂到题面。
 * WMF/EMF 在浏览器里显示不了，parseDocx 会把它们换成灰色占位 SVG；
 * 真正还原出来的矢量图带 `name=tiku-figure` 标记，要放过，不能一刀切。
 * 支持两种入参：粘贴路径传 dataURL 字符串，Word 路径传 { dataUrl, mime, kind }。
 */
export function displayableImageUrl(image) {
  if (image == null) return '';
  const u = typeof image === 'string' ? image : image.dataUrl;
  if (typeof u !== 'string' || !u) return '';
  if (u.startsWith('data:image/svg+xml')
    && !u.startsWith('data:image/svg+xml;name=tiku-figure;base64,')) return '';
  return u;
}

/**
 * 把 [[FIG:n]] 按「它在哪道题的文本里」挂成题图，并把标记清掉。
 * 只在图注缺失时用，题注图仍走 figuresByNumber；两种都做去重，不会重复挂。
 */
export function attachFigureMarkers(questions, images = []) {
  return (questions ?? []).map((q) => {
    const idxs = [...new Set([
      ...figureIndexes(q?.stem),
      ...(q?.options ?? []).flatMap(figureIndexes),
    ])];
    const urls = idxs.map((i) => displayableImageUrl(images[i])).filter(Boolean);
    const uniq = (list) => [...new Set((list ?? []).filter(Boolean))];
    const strip = (s) => String(s ?? '').replace(FIG_RE, '');
    const stem = strip(q?.stem);
    const options = (q?.options ?? []).map(strip);
    if (!urls.length) {
      return { ...q, stem, options, ...(q?.sourceText ? { sourceText: strip(q.sourceText) } : {}) };
    }
    return {
      ...q,
      stem,
      options,
      ...(q?.sourceText ? { sourceText: strip(q.sourceText) } : {}),
      images: uniq([...(q?.images ?? []), ...urls]),
      stemImages: uniq([...(q?.stemImages ?? []), ...urls]),
    };
  });
}

export function stripImageMarkers(s) {
  return String(s ?? '').replace(IMG_RE, '').replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * 把 [[IMG:n]] 原位换成 $latex$（题干和选项都要过一遍）。
 * 只回填题干的话，选项里的 "B.[[IMG:7]]" 会被剥成 "B."，界面只能显示（见图）。
 */
export function replaceImageMarkersWithLatex(text, ocrMap) {
  let out = String(text ?? '');
  if (!ocrMap || !ocrMap.size) return out;
  for (const [i, latex] of ocrMap) out = out.replaceAll(`[[IMG:${i}]]`, ` $${latex}$ `);
  return out;
}

export function stripTableMarkers(s) {
  return String(s ?? '').replace(TBL_RE, '').replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * 把题干里的「〔公式〕」占位按文档顺序替换成 OCR 出的 LaTeX。
 * 这是"带图片 OCR 的数学卷：识别完成后用公式代替图片内容"的关键一步：
 *  - OCR 成功（ocrMap 里有该图片下标对应的 latex）：换成 $latex$，图片不再保留；
 *  - OCR 失败 / 没有图片：保留「〔公式〕」占位，并把原图塞进 formulaImages 作为回退。
 *
 * formulaImgIdxs：本题「〔公式〕」按出现顺序对应的 formula 类图片下标（文档顺序配对）。
 * 当「〔公式〕」后面紧跟已被 applyOcr 替换好的 $latex$（即 Case A：〔公式〕[[IMG:n]]），
 * 直接采用那段 latex、不额外消耗配对位，保证多个公式顺序不错位。
 * 返回 { stem, formulaImages }，formulaImages 仅含"没认出来、需保留原图"的那些。
 */
export function replaceFormulaMarkers(text, formulaImgIdxs = [], ocrMap = new Map(), images = []) {
  const parts = String(text ?? '').split(/(〔公式〕)/g);
  const formulaImages = [];
  let out = '';
  let fi = 0;
  for (let k = 0; k < parts.length; k++) {
    const tok = parts[k];
    if (tok !== '〔公式〕') { out += tok; continue; }
    const idx = formulaImgIdxs[fi++] ?? null;
    const nxt = parts[k + 1] || '';
    // Case A：〔公式〕后紧跟 applyOcr 已替换好的 $latex$（来自 [[IMG:n]]），直接采用
    if (/^\s*\$[^$]+\$/.test(nxt)) { out += nxt; k++; continue; }
    // Case B：只有占位、没有 [[IMG:n]]，靠 formulaImgIdxs 配对
    if (idx != null) {
      const latex = ocrMap.get(idx);
      if (latex) { out += ` ${latex.startsWith('$') ? latex : '$' + latex + '$'} `; continue; }
      // WMF/EMF 预览图浏览器显示不了，parseDocx 已把它换成占位 SVG。
      // 认不出公式时，给老师留紧凑的「〔公式〕」文字提示即可，别再挂一张占位图
      //（老版 320×120 的灰卡片会把题面撑得很大）。
      const img = images[idx];
      if (img?.dataUrl && img.mime !== 'image/svg+xml') formulaImages.push(img.dataUrl);
    }
    out += '〔公式〕'; // 回退：保留占位（原图已在 formulaImages）
  }
  return { stem: out, formulaImages };
}

export function attachTables(questions, tables = []) {
  return (questions ?? []).map((q) => {
    const idxs = [...String(q.stem ?? '').matchAll(TBL_RE)].map((m) => Number(m[1]));
    const qTables = idxs.map((i) => tables[i]).filter((t) => t && t.mergedInto == null);
    return {
      ...q,
      stem: stripTableMarkers(q.stem),
      tables: [...(q.tables ?? []), ...qTables],
    };
  });
}

/** 把 [[IMG:n]] 换成图片 URL，并清掉占位符 */
export function attachUrlImages(questions, images = []) {
  // WMF/EMF 占位 SVG 浏览器显示不了，挂到题面就是一块灰卡片。
  // 这里只把该项当成「没有图」，绝不删元素——images 的下标就是 [[IMG:n]] 的 n，删了会串题。
  const srcOf = (i) => displayableImageUrl(images[i]) || null;
  return (questions ?? []).map((q) => {
    const marksOf = (s) => [...new Set([...String(s ?? '').matchAll(IMG_RE)].map((m) => Number(m[1])))];
    const stemIdxs = marksOf(q.stem);
    const optionIdxs = (q.options ?? []).map(marksOf);
    const urls = imageIndexes(q).map(srcOf).filter(Boolean);
    return {
      ...q,
      stem: stripImageMarkers(q.stem),
      options: (q.options ?? []).map(stripImageMarkers),
      images: [...(q.images ?? []), ...urls],
      stemImages: [...(q.stemImages ?? []), ...stemIdxs.map(srcOf).filter(Boolean)],
      optionImages: (q.options ?? []).map((_, i) => [...((q.optionImages ?? [])[i] ?? []), ...(optionIdxs[i] ?? []).map(srcOf).filter(Boolean)]),
    };
  });
}
