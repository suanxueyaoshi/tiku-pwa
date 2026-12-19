// GLM-OCR /layout_parsing 除了 Markdown，还会回传 layout_details：
// 每块文字/图片都带 bbox_2d，且题号块的内容就是「1. ……」整道题。
// 以前服务端把这批坐标丢掉，JPG 录入/按图切题只能手动框。
// 这里把题号块换成切图框：上沿=本题题号，下沿=同栏下一道题，左右=页面内容区。
// 纯函数，浏览器 / Node 都能跑。

/** 答案区标题：答案卷自身没有这个标题，由调用方关掉过滤 */
const ANSWER_HEAD = /^\s*(?:<div[^>]*>\s*)?(?:#{1,6}\s*)?(?:《[^》]*》\s*)?(?:\d{4}\s*年\s*)?(?:参考答案|答案与解析|答案解析|试题解析|答案及解析|答案速查)/;
/** 答案区里的选择题答案行：1-5 ADCBC 6-10 ADBCB（整行一个块，按首号挂到第 1 题） */
const ANSWER_RANGE = /^\s*(\d{1,3})\s*[-–—~～]\s*(\d{1,3})\s+[A-Da-d]{2,}/;
/** 题号必须在块首，避免把「本大题共20小题」误认成题 */
const Q_HEAD = /^\s*(\d{1,3})\s*[.．、](?!\d)/;

function stripMd(s) {
  return String(s ?? '')
    .replace(/^\s*(?:#{1,6}\s*|<div[^>]*>|<\/div>\s*)+/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function toBox(item, pageW, pageH) {
  const raw = Array.isArray(item?.bbox_2d) ? item.bbox_2d.slice(0, 4).map(Number) : [];
  if (raw.length < 4 || !raw.every(Number.isFinite)) return null;
  // 智谱实测 bbox 是像素（w=1468,h=2052）；文档示例里是 0~1 归一化，两种都接住。
  const norm = raw.every((v) => v >= 0 && v <= 1.5);
  const [x1, y1, x2, y2] = norm
    ? [raw[0] * pageW, raw[1] * pageH, raw[2] * pageW, raw[3] * pageH]
    : raw;
  const a = {
    x1: Math.max(0, Math.min(pageW, Math.min(x1, x2))),
    y1: Math.max(0, Math.min(pageH, Math.min(y1, y2))),
    x2: Math.max(0, Math.min(pageW, Math.max(x1, x2))),
    y2: Math.max(0, Math.min(pageH, Math.max(y1, y2))),
  };
  return a.x2 - a.x1 > 4 && a.y2 - a.y1 > 4 ? a : null;
}

/** 题号块按 x 聚类成栏：横向间隔超过页宽 22% 视为换栏（双栏卷不能拿右栏题截断左栏） */
function columnsOf(items, pageW) {
  const xs = [...new Set(items.map((x) => Math.round(x.x1)))].sort((a, b) => a - b);
  if (!xs.length) return [];
  const groups = [];
  let cur = [xs[0]];
  for (let i = 1; i < xs.length; i += 1) {
    if (xs[i] - xs[i - 1] > pageW * 0.22) { groups.push(cur); cur = [xs[i]]; }
    else cur.push(xs[i]);
  }
  groups.push(cur);
  return groups.map((g) => Math.min(...g));
}

/**
 * @param layout layout_details：Array<Array<{label,bbox_2d,content,w,h}>>，外层按页
 * @param opts.pageInfo data_info：{ pages:[{width,height}] }，缺则用块内 w/h
 * @param opts.isAnswer 答案卷：不再把「参考答案」当终点
 * @returns Array<{page:number,no:string,x:number,y:number,w:number,h:number}>
 */
export function parseQuestionBoxes(layout, { pageInfo = null, isAnswer = false } = {}) {
  const pages = Array.isArray(layout) ? layout : [];
  const out = [];
  for (let pi = 0; pi < pages.length; pi += 1) {
    const blocks = Array.isArray(pages[pi]) ? pages[pi] : [];
    if (!blocks.length) continue;
    const info = pageInfo?.pages?.[pi] ?? {};
    const pageW = Math.max(1, Number(info.width) || Number(blocks[0]?.w) || 1);
    const pageH = Math.max(1, Number(info.height) || Number(blocks[0]?.h) || 1);

    const marks = [];
    let inAnswer = false;
    for (const b of blocks) {
      const text = stripMd(b?.content);
      if (!isAnswer && ANSWER_HEAD.test(text)) { inAnswer = true; continue; }
      if (inAnswer || !b || typeof b !== 'object') continue;
      if (String(b.label ?? 'text') !== 'text') continue;
      const m = Q_HEAD.exec(text);
      if (!m) continue;
      const no = String(Number(m[1]));
      if (!no || Number(no) > 200) continue;
      const box = toBox(b, pageW, pageH);
      if (box) marks.push({ no, ...box });
    }
    if (!marks.length) continue;

    // 内容区：题号块 + 同页图片块的最小/最大横坐标。图片常比题干宽或更靠右，
    // 不一起算进去会把第 5 题的函数图切掉半边。
    const xs = [];
    const imgBoxes = [];
    for (const b of blocks) {
      const box = toBox(b, pageW, pageH);
      if (!box || box.y2 < Math.min(...marks.map((m) => m.y1)) - 20) continue;
      xs.push(box);
      if (b?.label === 'image') imgBoxes.push(box);
    }
    const left = Math.max(0, Math.min(...xs.map((b) => b.x1), ...marks.map((m) => m.x1)) - 6);
    const right = Math.min(pageW, Math.max(...xs.map((b) => b.x2), ...marks.map((m) => m.x2)) + 6);

    const colXs = columnsOf(marks, pageW);
    for (const cx of colXs) {
      const col = marks.filter((m) => Math.abs(m.x1 - cx) <= pageW * 0.11).sort((a, b) => a.y1 - b.y1);
      if (col.length === 1) {
        const top = Math.max(0, Math.round(col[0].y1 - 10));
        const ov = imgBoxes.filter((im) => im.y2 > top);
        const qRight = ov.length ? Math.max(right, ...ov.map((im) => im.x2)) : right;
        out.push({ page: pi, no: col[0].no, x: Math.round(left), y: top, w: Math.round(Math.min(pageW, qRight) - left), h: Math.round(pageH - top) });
        continue;
      }
      // 同栏左右边界：本栏题号 x 的最小/最大，向外扩到栏缝中点；单栏时直接用内容区。
      const cLeft = colXs.length > 1
        ? Math.max(left, Math.min(...col.map((m) => m.x1)) - 12)
        : left;
      const cRight = colXs.length > 1
        ? Math.min(right, Math.max(...col.map((m) => m.x2)) + 12)
        : right;
      for (let i = 0; i < col.length; i += 1) {
        const bottom = i + 1 < col.length
          ? Math.max(col[i].y1 + 12, Math.round(col[i + 1].y1 - 4))
          : pageH;
        // 上沿默认贴题号，但题图可能比题号高几十像素（第5题图 y=905，题号 y=913），
        // 这类图要一并包进来；同时不要把上一题末尾几像素扫进来。
        const nearImgs = imgBoxes.filter((im) => im.y1 >= col[i].y1 - 40 && im.y1 < bottom);
        const top = Math.max(0, Math.round(Math.min(col[i].y1 - 6, ...nearImgs.map((im) => im.y1 - 2))));
        // 题图常比题号块更靠右（第5题函数图在题干右侧），同 y 区间的图片要一起包进来
        const overlap = imgBoxes.filter((im) => im.y2 > top && im.y1 < bottom);
        const qLeft = overlap.length ? Math.min(cLeft, ...overlap.map((im) => im.x1)) : cLeft;
        const qRight = overlap.length ? Math.max(cRight, ...overlap.map((im) => im.x2)) : cRight;
        out.push({
          page: pi, no: col[i].no,
          x: Math.round(Math.max(0, qLeft)), y: top,
          w: Math.max(12, Math.round(Math.min(pageW, qRight) - Math.max(0, qLeft))),
          h: Math.max(12, Math.round(bottom - top)),
        });
      }
    }
  }
  // 单栏卷按题号排；双栏卷按栏位置排会乱，交回预览里调序前先按页+顶部排序更直观。
  return out.sort((a, b) => a.page - b.page || a.y - b.y || Number(a.no) - Number(b.no));
}

/**
 * 同一份卷子里的答案区切成图：从「参考答案」标题后开始，按答案题号块切。
 * 选择题答案行「1-5 ADCBC 6-10 …」按首号挂到第 1 题（一眼能看全，不强拆成 5 张）；
 * 解答题「21. …」「26. 【解】…」按题号配，续行块自动并进同一张图。
 * 与 parseQuestionBoxes 共用 toBox / 栏宽逻辑，但不改它的任何既有行为。
 * @returns Array<{page,no,x,y,w,h}>
 */
export function parseAnswerBoxes(layout, { pageInfo = null } = {}) {
  const pages = Array.isArray(layout) ? layout : [];
  const out = [];
  let inAnswer = false;
  for (let pi = 0; pi < pages.length; pi += 1) {
    const blocks = Array.isArray(pages[pi]) ? pages[pi] : [];
    if (!blocks.length) continue;
    const info = pageInfo?.pages?.[pi] ?? {};
    const pageW = Math.max(1, Number(info.width) || Number(blocks[0]?.w) || 1);
    const pageH = Math.max(1, Number(info.height) || Number(blocks[0]?.h) || 1);

    // 找到答案标题（可能和题目同页）；之后的页整页都是答案区。
    let headBottom = -1;
    if (!inAnswer) {
      for (const b of blocks) {
        if (!ANSWER_HEAD.test(stripMd(b?.content))) continue;
        const hb = toBox(b, pageW, pageH);
        headBottom = hb ? hb.y2 : 0;
        inAnswer = true;
        break;
      }
      if (!inAnswer) continue;
    }

    const marks = [];
    for (const b of blocks) {
      if (String(b?.label ?? 'text') !== 'text') continue;
      const box = toBox(b, pageW, pageH);
      if (!box || box.y1 < headBottom) continue;
      const text = stripMd(b?.content);
      if (ANSWER_HEAD.test(text)) continue;
      const m = Q_HEAD.exec(text) || ANSWER_RANGE.exec(text);
      if (!m) continue;
      const no = String(Number(m[1]));
      if (!no || Number(no) > 200) continue;
      marks.push({ no, ...box });
    }
    if (!marks.length) continue;

    // 内容区左右边界：题号块 + 同区所有文字/图片块（解析里的公式图不能切掉）
    const boxes = [];
    for (const b of blocks) {
      const box = toBox(b, pageW, pageH);
      if (box && box.y2 >= Math.min(...marks.map((m) => m.y1)) - 20) boxes.push(box);
    }
    const left = Math.max(0, Math.min(...boxes.map((b) => b.x1), ...marks.map((m) => m.x1)) - 6);
    const right = Math.min(pageW, Math.max(...boxes.map((b) => b.x2), ...marks.map((m) => m.x2)) + 6);

    const sorted = marks.sort((a, b) => a.y1 - b.y1);
    for (let i = 0; i < sorted.length; i += 1) {
      const top = Math.max(0, Math.round(sorted[i].y1 - 8));
      const bottom = i + 1 < sorted.length
        ? Math.max(top + 12, Math.round(sorted[i + 1].y1 - 4))
        : pageH;
      out.push({
        page: pi, no: sorted[i].no,
        x: Math.round(left), y: top,
        w: Math.max(12, Math.round(Math.min(pageW, right) - left)),
        h: Math.max(12, Math.round(bottom - top)),
      });
    }
  }
  return out.sort((a, b) => a.page - b.page || a.y - b.y || Number(a.no) - Number(b.no));
}

/** 导入层老接口是 {no,x,y,w,h,page} 的扁平数组，列名对齐 figure-boxes 的产物 */
export function questionBoxesToCrops(boxes) {
  return (Array.isArray(boxes) ? boxes : []).map((b) => ({
    no: String(b.no ?? ''), page: Number(b.page) || 0,
    x: Math.round(Number(b.x) || 0), y: Math.round(Number(b.y) || 0),
    w: Math.round(Number(b.w) || 0), h: Math.round(Number(b.h) || 0),
  }));
}
