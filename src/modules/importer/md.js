// Markdown 文件导入（纯文本容器）。
// 原则（用户 2026-12-10 定的第一原则：文件 100% 原样入库）：
// - 不丢：题干文字、公式、内嵌图一个不落；外链图抓不到就如实报出来，让老师补。
// - 不改：不擅自修顺文字、不省虚词。唯一做的转换是「显示层归一化」：
//   \(...\) / \[...\] → $...$ / $$...$$（数学内容不变，只是换成提库原生分隔符，
//   否则校对页会把反斜杠当代码露出来）。
// - 原件可回指：原 .md 字节由 importFile 存成 sourceDoc（kind: 'md'）。
//
// 本模块是纯函数，Node 可测（tools/test-md-import.mjs）。

/** UTF-8 解码；去 BOM（Windows 记事本存 MD 常带，不去掉会让第一题题号切不出来） */
export function decodeMarkdown(bytes, encoding = 'utf-8') {
  const label = String(encoding || 'utf-8').toLowerCase();
  let text;
  try {
    text = new TextDecoder(label === 'utf8' ? 'utf-8' : label).decode(bytes);
  } catch {
    text = new TextDecoder('utf-8').decode(bytes);
  }
  return String(text ?? '').replace(/^\uFEFF/, '');
}

/**
 * 把 LaTeX 分隔符归一到提库原生格式。数学内容一字不改。
 * \(x^2\) → $x^2$；\[a+b\] → $$a+b$$
 * 已经是 $...$ 的不动。
 */
export function normalizeMarkdownMath(text) {
  let s = String(text ?? '');
  s = s.replace(/\\\(([\s\S]*?)\\\)/g, (m, inner) => `$${inner}$`);
  s = s.replace(/\\\[([\s\S]*?)\\\]/g, (m, inner) => `$$${inner}$$`);
  return s;
}

/**
 * 把 MD 图片提取成提库占位符。
 * - data:image/... 内嵌图 → [[IMG:n]] 占位 + images[n] = dataUrl（能真正挂到题上）
 * - 外链 / 相对路径 → 保留原文不删（不丢信息），另记 external 让上层明确警告
 * @returns {{ text:string, images:string[], external:{alt:string,src:string}[] }}
 */
export function extractMarkdownImages(text) {
  const s = String(text ?? '');
  const images = [];
  const external = [];
  const out = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (full, alt, src) => {
    if (/^data:image\//i.test(src)) {
      const idx = images.length;
      images.push(src);
      return `[[IMG:${idx}]]`;
    }
    external.push({ alt: String(alt ?? ''), src: String(src ?? '') });
    return full; // 外链保留原文：不丢路径，老师能照着补图
  });
  return { text: out, images, external };
}

/** 解析一份 MD：解码 → 公式归一化 → 图片提取。返回可直接喂 createDrafts 的 text + images。 */
export function parseMarkdown(bytes, encoding = 'utf-8') {
  // TextDecoder 默认吞掉 BOM；要检测就得 ignoreBOM:true 读原始字节
  const raw = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  const hadBom = String(raw ?? '').startsWith('\uFEFF');
  const decoded = decodeMarkdown(bytes, encoding);
  const math = normalizeMarkdownMath(decoded);
  const { text, images, external } = extractMarkdownImages(math);
  // 先摘掉块公式再数行内公式，避免 $$a$$ 被两种正则各算一次
  const withoutBlock = text.replace(/\$\$[\s\S]*?\$\$/g, '');
  const inlineCount = (withoutBlock.match(/\$[^$\n]+\$/g) ?? []).length;
  const blockCount = (text.match(/\$\$[\s\S]*?\$\$/g) ?? []).length;
  return {
    text,
    images,
    chars: text.length,
    stats: {
      formulas: inlineCount + blockCount,
      embeddedImages: images.length,
      externalImages: external.length,
      hadBom,
    },
    external,
  };
}

/**
 * 有损提示：只报「真实丢失的风险」，不吓唬人。
 * 内嵌图 + $...$ 公式的 MD 是完全可用的，不该警告。
 */
export function markdownWarnings(stats = {}, external = []) {
  const w = [];
  if (Number(stats.externalImages) > 0) {
    const sample = external.slice(0, 3).map((x) => x.src).join('、');
    w.push(`这份 MD 有 ${stats.externalImages} 处图片是外链/本地路径（${sample}${external.length > 3 ? '…' : ''}），提库抓不到外链，图会缺。原件已存档可回指；要带图入库请改用 Word / PDF，或把图另存后手动补到题上。`);
  }
  if (Number(stats.formulas) > 0) {
    w.push(`${stats.formulas} 处公式已按 LaTeX 原样保留（$...$ 会渲染成数学符号），请在校对页对照原件核一遍上下标 / 分式。`);
  }
  return w;
}
