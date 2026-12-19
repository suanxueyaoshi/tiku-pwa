// XML / Word OOXML 文本转义：一处定义，组卷、讲义、模板、迁移导出共用。
// 与 ui/util.js 的 esc（HTML 场景，多转义单引号）分开：XML 里单引号由 escapeAttr 处理。
export const xmlEsc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');
