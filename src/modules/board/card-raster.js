// 题目卡栅格化：把「题库/试卷送来的题目 HTML」变成一张图片底图。
//
// 为什么要这一步：以前题目走 DOM 图层（bgHtml）、笔迹走 canvas，两套 transform，
// 用户看到「题目浮在黑板上、乱线压在题上」；导出 svg 只认图片底图，题目还丢。
// 栅格化后题目和笔迹都在同一张画布、同一套坐标，导出自动带题。
//
// 铁律：任何一步失败都返回 null，调用方降级回原 bgHtml 路径——绝不让讲题白屏。
// 样式与字体全部内联，避免 foreignObject 里外链资源把 canvas 污染成「导出报错」。

const VENDOR_CSS = '/src/vendor/katex.min.css';
const VENDOR_DIR = '/src/vendor/';

let styleCache = null;       // Promise<string|null>，缓存内联后的 KaTeX 样式

/** 构造 foreignObject 用的 SVG（纯函数，方便 Node 侧回归测试） */
export function buildCardSvg(html, css, width = 1100, height = 1400) {
  const W = Math.max(200, Math.min(4000, Number(width) || 1100));
  const H = Math.max(200, Math.min(8000, Number(height) || 1400));
  const body = String(html ?? '');
  const style = String(css ?? '');
  // XHTML 文档必须显式命名空间；样式与题目都放进去，字体已内联成 data URI。
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '">'
    + '<foreignObject x="0" y="0" width="' + W + '" height="' + H + '">'
    + '<div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;width:' + W + 'px;height:' + H + 'px;padding:32px;background:#fff;color:#111;font-family:Microsoft YaHei,system-ui,sans-serif;font-size:24px;line-height:1.95">'
    + '<style>' + style + '</style>' + body
    + '</div></foreignObject></svg>';
}

/** 读本地 KaTeX 样式 + 字体，全部换成 data URI（本地同源 fetch，不联网） */
async function inlineStyles() {
  if (styleCache) return styleCache;
  styleCache = (async () => {
    if (typeof fetch !== 'function') return null;
    const res = await fetch(VENDOR_CSS);
    if (!res.ok) return null;
    let css = await res.text();
    const used = [...new Set([...css.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]))]
      .filter((p) => /^fonts\//.test(p));
    const pairs = await Promise.all(used.map(async (p) => {
      const r = await fetch(VENDOR_DIR + p);
      if (!r.ok) return [p, null];
      const blob = await r.blob();
      const dataUrl = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result));
        fr.onerror = reject;
        fr.readAsDataURL(blob);
      });
      return [p, dataUrl];
    }));
    for (const [p, dataUrl] of pairs) {
      if (dataUrl) css = css.split('url(' + p + ')').join('url(' + dataUrl + ')');
    }
    return css;
  })().catch(() => null);
  return styleCache;
}

/** 供测试重置缓存 */
export function _resetStyleCache() { styleCache = null; }

/**
 * 把题目卡 HTML 栅格化成图片底图。
 * @returns {Promise<{dataUrl:string,width:number,height:number,name:string}|null>} 失败返回 null
 */
export async function rasterizeQuestionCard(html, { width = 1100, height = 1400, name = '题目' } = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof fetch !== 'function') return null;
  try {
    const css = await inlineStyles();
    if (!css) return null;
    const W = Math.max(200, Math.min(4000, Number(width) || 1100));
    const H = Math.max(200, Math.min(8000, Number(height) || 1400));
    const svg = buildCardSvg(html, css, W, H);
    const url = 'data:image/svg+xml;charset=utf-8,' + globalThis.encodeURIComponent(svg);
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('题目渲染失败'));
      im.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);
    const dataUrl = canvas.toDataURL('image/png');
    if (!String(dataUrl).startsWith('data:image/')) return null;
    return { dataUrl, width: W, height: H, name: String(name ?? '题目') };
  } catch {
    return null;
  }
}
