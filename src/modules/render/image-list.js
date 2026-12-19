// 题图字段的历史包袱：不同录入通道写出来的形状不一样。
//   · Word/PDF 切题：optionImages = [[图A], [图B], ...]（每个选项一组，项目标准口径）
//   · JSON 题卡：optionImages = [图A, 图B]（一维，按位置对应选项）
//   · Paddle 结果补图：optionImages[i] = 'data:...'（单张字符串）
// 校对页按标准口径渲染，老草稿却可能是后两种，直接 .map 就会抛
// "images.map is not a function"，整页脚本停摆。这里统一收口成字符串数组。

/** 把任意历史形态的图字段归一成可用的字符串数组，去重、去空、不猜本地路径。 */
export function normalizeImageSources(v) {
  const out = [];
  const push = (x) => {
    const s = String(x ?? '').trim();
    if (s && !out.includes(s)) out.push(s);
  };
  const walk = (item, depth) => {
    if (item == null) return;
    if (Array.isArray(item)) {
      // 嵌套数组是标准口径：optionImages = [[...], [...]]
      if (depth < 6) for (const x of item) walk(x, depth + 1);
      else push(item);
      return;
    }
    if (typeof item === 'object') {
      push(item.dataUrl ?? item.url ?? item.src ?? item.image ?? item.data);
      return;
    }
    push(item);
  };
  walk(v, 0);
  return out;
}

/** 一维图列表 → 标准二维数组：每张图独占一个选项槽。已经是二维的保留分组。 */
export function normalizeOptionImages(v) {
  if (v == null) return [];
  if (Array.isArray(v) && v.some((x) => Array.isArray(x))) {
    return v.map((x) => normalizeImageSources(x));
  }
  return normalizeImageSources(v).map((s) => [s]);
}

/** 按选项槽位合并两组图，同槽去重；A 的图绝不跑到 B 下面。 */
export function mergeOptionImages(a, b) {
  const out = normalizeOptionImages(a).map((x) => [...x]);
  const right = normalizeOptionImages(b);
  for (let i = 0; i < right.length; i += 1) {
    if (!out[i]) out[i] = [];
    for (const s of right[i]) if (!out[i].includes(s)) out[i].push(s);
  }
  return out;
}
