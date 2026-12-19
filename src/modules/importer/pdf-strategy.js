// PDF 三种解析策略（对标 MathBank，但只做最小分流，不改底层解析器）。
// smart：沿用自动判断（文字层走 importFile，扫描件走逐页识图）
// text ：强制只抽原生文字；没有文字层就报 E_PDF_NO_TEXT，界面会提示改用图片识别
// image：强制逐页画成图再识别
// 「先试前 N 页」只有图片识别链路支持，所以选了页数就走 image。
export const PDF_STRATEGIES = [
  { id: 'smart', label: '智能（推荐）' },
  { id: 'text', label: '文字优先' },
  { id: 'image', label: '全页识图' },
];

export function resolvePdfStrategy({ isPdf = false, strategy = 'smart', pages = 0, autoAsImage = false } = {}) {
  const requested = Math.max(0, Math.min(3, Number(pages) || 0));
  const tryPages = isPdf && strategy !== 'text' ? requested : 0;
  const asImage = isPdf && (
    strategy === 'image'
    || tryPages > 0
    || (strategy === 'smart' && Boolean(autoAsImage))
  );
  return { asImage, maxPages: asImage ? tryPages : 0 };
}
