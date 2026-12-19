// 从 Word/PDF/网页复制到编辑框时，清掉不可见控制符和常见“乱码字符”。
import { normalizeLatex, stripExtraCallParens } from '../modules/render/normalize.js';

export function cleanPastedText(text) {
  let s = String(text ?? '');
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/\u00a0/g, ' ');
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
  s = s.replace(/[\uE000-\uF8FF]/g, '');   // 字体私有区，复制出来通常是乱码
  s = s.replace(/\uFFFD/g, '');            // 无法解码的替换符
  try { s = s.normalize('NFC'); } catch { /* 老浏览器 */ }
  return s;
}

export function normalizeMixedMathText(text) {
  let s = cleanPastedText(text);
  s = s.replace(/```(?:latex|tex)?/gi, '').replace(/```/g, '');
  s = s.replace(/\$\$([\s\S]*?)\$\$|\$([^$\n]+?)\$/g, (m, d, i) => {
    const inner = normalizeLatex(d ?? i);
    return d != null ? `$$${inner}$$` : `$${inner}$`;
  });
  return stripExtraCallParens(s);
}

function insertClean(el, text) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  if (typeof el.setRangeText === 'function') {
    el.setRangeText(text, start, end, 'end');
  } else {
    el.value = el.value.slice(0, start) + text + el.value.slice(end);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** 给编辑器里所有文本框装“粘贴清洗”；图片粘贴仍交给原来的 OCR 逻辑 */
export function installPasteSanitizer(root) {
  root.querySelectorAll('textarea, input[type="text"], input:not([type])').forEach((el) => {
    if (el.dataset.cleanPaste) return;
    el.dataset.cleanPaste = '1';
    el.addEventListener('paste', (e) => {
      const raw = e.clipboardData?.getData('text/plain') ?? '';
      if (!raw) return;
      const clean = normalizeMixedMathText(raw);
      e.preventDefault();
      insertClean(el, clean);
    });
  });
}
