// docx 对象全覆盖校验（第 1 批替代方案 —— 不装 LibreOffice 也能抓漏图）
// ---------------------------------------------------------------------------
// 为什么不需要「把 docx 渲成页面图」：
//   漏图漏题的根因不是「看不见页面」，而是「对象没被认领」。
//   docx 是个 zip：document.xml 里引用了几个图片、几个 MathType 公式对象，是可数的；
//   解析器真正吃进去几个，也是可数的。两边一对账，差在哪几个、在什么文字附近，一目了然。
//   这比「渲染成图 + OCR 反推锚点」更准——后者本身就是概率，前者是硬计数。
//
// 只认「包内真实存在」的目标：超链接（TargetMode=External）、包内缺失的 target 一律不算，
// 否则每份卷子都会报一堆假漏。
//
// 三种对象：
//   image          普通插图（a:blip / w:pict 里的 v:imagedata）
//   ole            MathType 公式对象（o:OLEObject，方程本体在 word/embeddings/*.bin）
//   formulaPreview 公式对象的预览图（w:object 里的 v:imagedata）——本体解出来了就不需要它
import { THRESHOLDS as T } from './thresholds.js';

/**
 * 扫出 document.xml 里所有图/嵌入对象引用。
 * @param {string} xml 原始 document.xml（**不能用**转过公式的版本，那时 w:object 已经变成 w:t 了）
 * @returns {{rid:string, kind:'image'|'ole'|'formulaPreview', para:number, near:string}[]}
 */
export function scanDocxRefs(xml = '') {
  const src = String(xml ?? '');
  const out = [];
  if (!src) return out;

  // w:object 的区间：落在里面的 v:imagedata 是公式预览图，不是普通插图
  const objects = [];
  for (const m of src.matchAll(/<w:object[\s\S]*?<\/w:object>/g)) {
    objects.push([m.index, m.index + m[0].length]);
  }
  const inObject = (pos) => objects.some(([a, b]) => pos >= a && pos < b);

  // 段落边界：para = 这个位置之前闭合了几个 </w:p>
  const ends = [];
  for (const m of src.matchAll(/<\/w:p>/g)) ends.push(m.index);
  const paraAt = (pos) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid] < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  // 这一段里有什么字——报「『已知函数f(x)』附近的图」比「第 87 段」有用得多
  const nearAt = (para) => {
    const from = para === 0 ? 0 : ends[para - 1] + '</w:p>'.length;
    const to = ends[para] ?? src.length;
    const seg = src.slice(from, to);
    const text = [...seg.matchAll(/<w:t(?=[\s>])[^>]*>([\s\S]*?)<\/w:t>/g)]
      .map((m) => m[1])
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    return text.length > 26 ? `${text.slice(0, 26)}…` : text;
  };

  const re = /<a:blip[^>]*?r:embed="([^"]+)"|<v:imagedata[^>]*?r:id="([^"]+)"|<o:OLEObject[^>]*?r:id="([^"]+)"/g;
  let m;
  while ((m = re.exec(src))) {
    const rid = m[1] || m[2] || m[3];
    if (!rid) continue;
    let kind = 'image';
    if (m[3]) kind = 'ole';
    else if (m[2] && inObject(m.index)) kind = 'formulaPreview';
    const para = paraAt(m.index);
    out.push({ rid, kind, para, near: nearAt(para) });
  }
  return out;
}

/**
 * 找出 document.xml 中引用了但 rels/包内目标已断开的媒体关系。
 * 外部链接不纳入断链提示。
 */
export function findBrokenDocxRefs(refs = [], rels = {}, exists = () => true) {
  return (refs ?? []).filter((r) => {
    const path = rels?.[r.rid];
    if (!path) return true;
    if (String(path).startsWith('http://') || String(path).startsWith('https://')) return false;
    return !exists(path);
  }).map((r) => ({ ...r, target: rels?.[r.rid] ?? '' }));
}

/**
 * 对账：文档引用的对象，有几个真被解析器吃进去了。
 * @param {object} o
 * @param {Array}  o.refs       scanDocxRefs() 的结果
 * @param {object} o.rels       rId → 包内路径（相对 word/，如 media/image1.png）
 * @param {Set}    o.claimed    已被吃进去的路径（登记成图片 / 读了 OLE）
 * @param {Set}    o.exempt     豁免：公式已转 LaTeX 而不需要预览图、页眉页脚装饰
 * @param {Function} o.exists   路径在包里是否真实存在
 * @param {string[]} o.mediaFiles 包里 word/media/ 下的全部文件（相对 word/），用来找孤儿
 */
export function auditDocxObjects({
  refs = [],
  rels = {},
  claimed = new Set(),
  exempt = new Set(),
  exists = () => true,
  mediaFiles = [],
} = {}) {
  const seen = new Set();
  const unclaimed = [];
  const kinds = { image: 0, ole: 0, formulaPreview: 0 };
  let total = 0;

  for (const r of refs) {
    const path = rels?.[r.rid];
    if (!path || seen.has(path)) continue;
    // 外部超链接、包里根本没有的目标：不是「漏」，是压根不在这个包里
    if (!exists(path)) continue;
    seen.add(path);
    total += 1;
    kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
    if (claimed.has(path) || exempt.has(path)) continue;
    unclaimed.push({ name: path.split('/').pop(), path, para: r.para, near: r.near, kind: r.kind });
  }

  // 包里躺着但没人引用的媒体（Word 删过图之后的残留）——不算漏，但要能看见
  const orphans = (mediaFiles ?? []).filter((p) => !seen.has(p));

  return { total, bound: total - unclaimed.length, unclaimed, kinds, orphans };
}

/** 一句人话，给 warnings / 质量卡用 */
export function auditLine(audit) {
  if (!audit) return '';
  const { total = 0, bound = 0, unclaimed = [] } = audit;
  if (!total) return '';
  if (!unclaimed.length) return '';
  const first = unclaimed[0];
  const where = first.near ? `「${first.near}」附近` : '第 ' + (first.para + 1) + ' 段';
  const rest = unclaimed.length > 1 ? `，另有 ${unclaimed.length - 1} 处` : '';
  return `${bound}/${total} 个图/公式对象进了题，${where}的「${first.name}」没进题${rest}`;
}

/* ---------------- 公式是不是「画」出来的 ---------------- */

/**
 * 「等号后面空着、接着就是中文」——公式那一截没内容。
 * 只认这一种形态：`f (x)＝ 的定义域`。三种看着像、其实不是的都要放过：
 *   · `m＝       ．`：填空题的作答横线（空格后直接是标点）；
 *   · `a＝2`：有内容；
 *   · `m＝____`：填空横线。
 */
const FORMULA_GAP_RE = /[＝=≈≤≥＜＞<>][ \t\u3000]+(?=[\u4e00-\u9fa5])/g;
/** 空坐标：`M(－，)`、`( , )` 这种，坐标的两个数都是图 */
const EMPTY_PAIR_RE = /[（(]\s*[，,]\s*[）)]|[（(]\s*[－—−-]\s*[，,]\s*[）)]/g;

/**
 * 判断这份 Word 的公式是不是「用矢量图形画出来的」。
 *
 * 为什么要判：有些 WPS/Word 存出来的卷子，公式不是 OLE、不是 OMML、不是文字，
 * 而是一堆 `wps:wsp` / `v:line` 拼出来的矢量形状（实测 2023 山东春考数学：
 * 275 个 DrawingML 形状 + 79 条直线，465 个图形元素）。这种卷**文字层里一个公式都没有**，
 * 解析器再怎么改也拿不回来——老师看到的就是 `函数f (x)＝ 的定义域是` 这种空白。
 *
 * 判据两条一起用（实测四份卷区分度很干净：这份 14 处空缺 / 465 图形，另外三份全是 0）：
 *   ① 文字里「等号后面空着」的地方 ≥ 3 处：说明公式位置真的缺内容；
 *   ② 文档里有 ≥ 10 个矢量图形元素：说明缺的那部分是被画成了图，不是被删了。
 * 只有①时可能是切题/清理出了问题（该当 bug 查），只有②时可能只是普通插图。
 * @returns {{shapes:number, lines:number, gaps:number, graphOnly:boolean}}
 *   graphOnly = true 表示「公式是图形」，界面要明说，并建议另存 PDF 再导。
 */
export function vectorFormulaSignal(docXml = '', text = '') {
  const xml = String(docXml ?? '');
  const shapes = (xml.match(/<wps:wsp>/g) || []).length;
  const lines = (xml.match(/<v:line\b/g) || []).length;
  const gaps = (String(text ?? '').match(FORMULA_GAP_RE) || []).length
    + (String(text ?? '').match(EMPTY_PAIR_RE) || []).length;
  return {
    shapes, lines, gaps,
    graphOnly: gaps >= T.audit.minGaps && shapes + lines >= T.audit.minShapes,
  };
}

/** 一句人话：为什么公式是空的、该怎么办 */
export function vectorFormulaLine(sig) {
  if (!sig?.graphOnly) return '';
  return `这份 Word 的公式是矢量图形画的（${sig.shapes + sig.lines} 个图形元素），`
    + `文字层里没有公式，${sig.gaps} 处公式位置是空的——改规则也拿不回来。`
    + '在 WPS/Word 里「另存为 PDF」再导入，然后在校对页逐题点「AI 认公式」照着原页补（一页约 1 分钱）。';
}
