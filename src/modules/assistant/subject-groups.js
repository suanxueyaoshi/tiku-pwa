// AI 助理里共用的纯函数；题干预览放这儿，保证公式不会露出半截源码。
/**
 * 题干的纯文本预览：把公式整体换成「[公式]」再截断，
 * 不会出现 `$\fra` 这种半截 LaTeX 被老师当成乱码。
 */
export function stemPreview(s, n = 18) {
  const t = String(s ?? '')
    .replace(/\$\$[\s\S]*?\$\$/g, '[公式]')
    .replace(/\$[^$\n]*\$/g, '[公式]')
    .replace(/\\\[[\s\S]*?\\\]/g, '[公式]')
    .replace(/\\\([\s\S]*?\\\)/g, '[公式]')
    .trim();
  return { text: t.slice(0, n), more: t.length > n };
}
