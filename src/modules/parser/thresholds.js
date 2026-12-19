// 经验阈值集中处（第 3 层 · 规则迭代流水线）
// ---------------------------------------------------------------------------
// 为什么要有这个文件：以前同一个"根号尺寸窗口"在 pdf.js 是 6~26×5~22，
// 在 pdf-math.js 是 6~30×5~24，两套并存；改了一处另一处还在用旧值。
// 现在所有**从真卷里试出来**的阈值只在这里定义，别处只准引用。
//
// 铁律：
//   ① 每个数值必须在 THRESHOLD_NOTES 里有「从哪份卷来的 / 什么情况下会崩」；
//   ② 改任何一个数 → RULES_VERSION 自动变 → 黄金集快照和难例池都记新版本；
//   ③ 改完必须跑 npm run corpus，掉点超阈值就别发布（见 tools/corpus.mjs）。
//
// 这里只收「经验参数」，不收结构性常量（比如 JSON 里的 role 名）。
// 纯数据、纯函数，浏览器和 Node 都能直接 import。
// ---------------------------------------------------------------------------

export const THRESHOLDS = Object.freeze({
  /** PDF 矢量根号：聚段时的形状窗口 */
  radical: Object.freeze({
    minW: 6,
    maxW: 26,
    minH: 5,
    maxH: 22,
    minAspect: 1.05,
    barMinRatio: 0.6,
    barTopTol: 3,
    clusterTol: 4,
    /** 合并进文字流时另用一套窗口（根号可能挂在分子行，基线更飘） */
    mergeMinW: 6,
    mergeMaxW: 30,
    mergeMinH: 5,
    mergeMaxH: 24,
    mergeYAbove: 1.2,
    mergeYBelow: 1.8,
  }),
  /** PDF 数学排版：上下标、分式、组合数的判据 */
  math: Object.freeze({
    liftMin: 1.2,
    liftRatio: 0.18,
    smallRatio: 0.8,
    followRatio: 0.6,
    farMin: 2.4,
    farRatio: 0.4,
    baselineTol: 2.6,
    baselineGroupRatio: 0.5,
    dominantMinRatio: 0.9,
  }),
  /** 分栏判定：按字块而非按行，三条证据任一成立即通栏 */
  layout: Object.freeze({
    gap: 6,
    rowTol: 8,
    minTotal: 120,
    crossRatio: 0.3,
    lineRatio: 0.5,
    balance: 0.3,
  }),
  /** 表格按线相交聚簇：宁可不成表，不造错表 */
  table: Object.freeze({
    minLines: 3,
    minW: 60,
    minH: 24,
    spanRatio: 0.6,
    maxPageRatio: 0.6,
    colTol: 6,
    rowSortTol: 3,
    minFilled: 4,
    longCellMin: 60,
    longCellRatio: 4,
  }),
  /** 矢量图候选：太小是根号残片，太扁是装订线 */
  vectorFigure: Object.freeze({
    minW: 24,
    minH: 18,
    minArea: 1200,
    maxAspect: 8,
    maxOverlap: 0.5,
  }),
  /** 校对分流：置信度分档 */
  review: Object.freeze({
    lowConfidence: 70,
    highConfidence: 85,
  }),
  /** Word 矢量公式告警：只在证据足够时才提示，别把填空题叫成公式缺失 */
  audit: Object.freeze({
    minGaps: 3,
    minShapes: 10,
  }),
});

/**
 * 每个阈值的出处与崩法。key 写成 `组.名`，和 THRESHOLDS 一一对应。
 * 新加阈值必须先在这里写清楚来源，否则 test-thresholds.mjs 会拦。
 */
export const THRESHOLD_NOTES = Object.freeze({
  'radical.minW': '2024 山东春考数学；小于 6 的折线是列表圆点/装饰点',
  'radical.maxW': '2024 山东春考数学；大于 26 的是表格线，放宽会满页误报',
  'radical.minH': '2024 山东春考数学；5 以下的横线是分数线残片',
  'radical.maxH': '2024 山东春考数学；22 以上的是方框或括号',
  'radical.minAspect': '典型根号是 12.5×10.1 的扁折线；方点、圆圈接近正方形',
  'radical.barMinRatio': '顶横线至少盖住 60% 宽度才是根号，否则是任意折线',
  'radical.barTopTol': '顶横线与折线最高点的容差 3pt',
  'radical.clusterTol': '相邻描边的聚类容差 ±4pt；放宽会把相邻两题的根号粘成一个',
  'radical.mergeMinW': '合并窗口比聚段窗口宽：根号可能挂在分子行，基线更飘',
  'radical.mergeMaxW': '同上；30pt 以上仍是表格线，不能认根号',
  'radical.mergeMinH': '合并窗口下限；5pt 以下是标点',
  'radical.mergeMaxH': '合并窗口上限；24pt 以上是括号/方框',
  'radical.mergeYAbove': '根号中心允许比行基线高 1.2 倍字高（分子上的根号）',
  'radical.mergeYBelow': '向下放宽到 1.8 倍字高；再宽会把下一行的根号抢上来',
  'math.liftMin': '上下标抬升绝对下限 1.2pt；小字高卷不设下限会满页误判',
  'math.liftRatio': '抬升 = 0.18×主字号；来自 10.5pt 正文里 3pt 的上下标偏移',
  'math.smallRatio': '小于 0.8×主字号才算上下标；否则把正文字母写成上标',
  'math.followRatio': '下标紧跟前一个字块：间距不超过 0.6×主字号',
  'math.farMin': '分式判据下限 2.4pt；纯靠比例会让小字卷漏认',
  'math.farRatio': '分子分母离中轴 ≥0.4×主字号；C₆ʳ 的上下标只挪 3pt，放宽就误判成分式',
  'math.baselineTol': '同基线分组容差 2.6pt；来自 PDF 字块 y 的量化抖动',
  'math.baselineGroupRatio': '同基线组内允许的字间距比例 0.3',
  'math.dominantMinRatio': '主字号取 ≥0.9×最大字高；全页最大字高可能被一个 14pt 括号带偏',
  'layout.gap': '中缝半宽 6pt；来自 2024/2025 山东卷的双栏中缝实测',
  'layout.rowTol': '归行 y 容差 8pt；用 3 会把 x² 的 2 单独扔下一行',
  'layout.minTotal': '总字数 <120 时图解页证据不足，不判双栏',
  'layout.crossRatio': '压缝字数 ≥30% 即通栏；2024 山东卷压缝 15%~70%',
  'layout.lineRatio': '压缝基线 ≥50% 即通栏；真双栏左右共用基线',
  'layout.balance': '左右字数比 <0.3 即通栏；选项页 A/B 一行、C/D 一行曾被误拆',
  'table.minLines': '一簇至少 3 条线才配叫表；两条线多是分数线',
  'table.minW': '表格最小宽 60pt，比这小的是单元格装饰',
  'table.minH': '表格最小高 24pt',
  'table.spanRatio': '60% 的线要跨过簇宽/簇高，否则是两张表的散线凑在一起',
  'table.maxPageRatio': '表面积超过 60% 页面积即判废（整页被当成一个大格子）',
  'table.colTol': '格内文字定列容差 6pt，用字块中心不用左边界',
  'table.rowSortTol': '格内两行的 y 差 >3 才按上下排；降序会把格内文字倒过来',
  'table.minFilled': '一张表至少 4 格有字，否则多半是误聚的线框',
  'table.longCellMin': '单格 >60 字判废：一段话塞进格子说明聚错簇了',
  'table.longCellRatio': '单格字数 > 平均格 4 倍判废；宁可不成表，不造错表',
  'vectorFigure.minW': '矢量图候选最小宽 24pt；小于这个是根号/分数线的残片',
  'vectorFigure.minH': '矢量图候选最小高 18pt',
  'vectorFigure.minArea': '面积 <1200pt² 的多半是笔画碎片',
  'vectorFigure.maxAspect': '宽高比 >8 是横线/竖条/装订线，不是图',
  'vectorFigure.maxOverlap': '与已认领内容重叠 >50% 就不重复认图',
  'review.lowConfidence': '低分题告警线 70；来自 change_log 里实际错误率校准',
  'review.highConfidence': '高分档 85；rules.js 的校准分档默认值',
  'audit.minGaps': 'Word 矢量公式告警至少 3 处"等号+空格+中文"的空缺',
  'audit.minShapes': '且图形笔画 ≥10；填空题 m＝____ 不能被叫成公式缺失',
});

/** 黄金集 schema 版本。corpus.mjs 从这里读，不再自己写死 1。 */
export const SAMPLESET_VERSION = 1;

/** 稳定序列化：键排序，保证改键顺序不会误报版本变化 */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** FNV-1a 32 位；和 search/text.js 的 hash32 同算法，这里自带避免跨层依赖 */
function hash32(s = '') {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}

/** 规则版本：任一阈值改动自动变号，争议题能按当时的配置复现 */
export const RULES_VERSION = `r${hash32(canonical(THRESHOLDS))}`;

/** 结果带上的 manifest：规则版本 + 样本集版本 + 当次 AI 模型 */
export function pipelineManifest({ aiModel = '' } = {}) {
  return {
    rulesVersion: RULES_VERSION,
    sampleSetVersion: SAMPLESET_VERSION,
    aiModel: String(aiModel ?? ''),
  };
}

/** 缺注释的阈值 key 列表，测试与自查用；正常应为空 */
export function undocumentedThresholds() {
  const out = [];
  for (const [group, vals] of Object.entries(THRESHOLDS)) {
    for (const key of Object.keys(vals)) {
      if (!THRESHOLD_NOTES[`${group}.${key}`]) out.push(`${group}.${key}`);
    }
  }
  return out;
}
