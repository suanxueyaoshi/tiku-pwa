// 逐行「原文是否已被这道题收纳」的对照渲染器。
// 原在 src/screens/proof/helpers.js，校对页的「文档原文」面板下线（用户 2026-11-23 拍板：
// 实际使用中意义不大）后，产品里已无展示位，只剩回归测试拿它当测量工具——
// 所以挪进 tools/lib，别再当产品代码养着。
//
// 它守的是「切题不丢内容」这条不变量：材料/选项/版式行不误标红，真丢的内容要标红。
// 判断逻辑没改，改的只是归档位置。
import * as renderMod from '../../src/modules/render/index.js';
import { diffText } from '../../src/modules/proof/diff.js';
import { esc } from '../../src/ui/util.js';

const RED = 'background:#ffe0e0;color:#b42318;border-radius:3px';
const norm = (s) => String(s ?? '').replace(/\s+/g, '').replace(/^\d{1,3}[.．、)）]/, '');
// 版式标记行不是题目内容：答案块头、大题标题、材料导语等，不标红
const LAYOUT = /^(?:【[^】]{1,16}】|\[\[(?:TBL|IMG|PAGE)[^\]]*\]\]|[一二三四五六七八九十]+\s*[、.]|卷[一二三四五六七八九十]|本试卷|注意事项|阅读下面|完成下面|完成下列|完成题目|按照要求|第?\d{1,3}\s*页)/;

/**
 * 一行原文是否已被题目收纳。
 * 整行完全相同时直接通过；OCR 常有空格/标点差异，所以退一步用「4 字滑窗命中率」：
 * 大部分片段能在 ownedText 里找到就算已收纳（>=60%），只有整行确实没收录才标红。
 */
function rowCovered(key, ownedNorm) {
  if (ownedNorm.includes(key)) return true;
  if (key.length < 4) return false;
  const grams = [];
  for (let i = 0; i + 4 <= key.length; i += 4) grams.push(key.slice(i, i + 4));
  if (!grams.length) return false;
  const hit = grams.filter((g) => ownedNorm.includes(g)).length;
  return hit / grams.length >= 0.6;
}

/**
 * 原文对照：判断「原文每一行」是否已被这道题收纳。
 * ownedText = 题干 + 选项 + 答案 + 解析 + 所属材料（标题/作者/正文/译文）。
 *
 * 不能直接对整段原文与 stem 做 token LCS，有两个硬伤：
 * ① 选项、整篇阅读材料都不在 stem 里 → 全被标红（语文第 24 题就是整篇文章）；
 * ② 长材料里重复词多，LCS 贪心回溯会把题干的匹配让给材料里的相同词 → 连题干都标红。
 * 所以按行判断：整行已收纳就正常显示，只有确实没收纳的行才做 token 级标红。
 */
export function diffHtml(sourceText, ownedText, focusLine = -1) {
  try {
    const src = String(sourceText ?? '');
    const owned = String(ownedText ?? '');
    const ownedNorm = norm(owned);
    const html = src.split('\n').map((row, i) => {
      const key = norm(row);
      let lineHtml;
      if (!key || key.length < 2 || /^\d{1,3}$/.test(key) || LAYOUT.test(norm(row))) lineHtml = renderMod.mathStr(row);
      // 跨到下一题的题号行（后面只有很短几个字）属于版式边界，不是内容丢失
      else if (/^\s*\d{1,3}\s*[.．、)）]/.test(row) && key.length < 8) lineHtml = renderMod.mathStr(row);
      else if (rowCovered(key, ownedNorm)) lineHtml = renderMod.mathStr(row);
      else {
        const d = diffText(row.replace(/^\s*\d{1,3}\s*[.．、)）]\s*/, ''), owned);
        lineHtml = d.source.map((part) => {
          const safe = renderMod.mathStr(part.text);
          return part.kind === 'missing' ? `<span style="${RED}">${safe}</span>` : safe;
        }).join('');
      }
      return focusLine >= 0
        ? `<span class="src-line${i === focusLine ? ' src-focus' : ''}" data-src-line="${i}">${lineHtml}</span>`
        : lineHtml;
    }).join('\n');
    const d = diffText(src.replace(/^\s*\d{1,3}\s*[.．、]\s*/, ''), owned);
    const extra = d.parsed.filter((x) => x.kind === 'extra').map((x) => x.text.trim()).filter(Boolean);
    return html + (extra.length
      ? `<div style="margin-top:6px;color:#8a6100;font-size:var(--f-xs)">题里多出（原文没有）：${esc(extra.join(' ').slice(0, 80))}</div>`
      : '');
  } catch {
    return renderMod.mathStr(sourceText);
  }
}
