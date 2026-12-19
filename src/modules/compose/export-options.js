// 导出配置（从 compose/index.js 拆出，2026-11-23）
// 纯常量 + 纯函数：只依赖 layout.normalizeLayout，不碰 data/auth 库、不写库，便于单测。
// compose/index.js 保留再导出，老调用方 compose.effectivePaper / compose.exportFileName 路径不变。
//
// 用户定稿（2026-11-20）：导出永远是「这一次」的事。
// 同一张卷上午印学生卷（A4 单栏无答案），下午印教师卷（A3 双栏带解析），卷子本身一个字都不该变。
// 所以下面所有导出都先走 effectivePaper() 拿一份**内存副本**，谁也没有写库的机会。

import { normalizeLayout } from './layout.js';

/** 导出面板的「纸张」→ layout 覆盖（8K/16K 用户明确不做） */
export const EXPORT_PAPER_LAYOUT = {
  a3: { paper: 'A3', orientation: 'landscape', columns: 2 },
  a4: { paper: 'A4', orientation: 'portrait', columns: 1 },
  b4: { paper: 'B4', orientation: 'landscape', columns: 2 },
};

/**
 * 导出面板的「内容」→ 三个开关（第二批起教师卷上线）：
 *   plain   纯试卷      正文，不带答案
 *   student 学生卷      解析另起一页放卷末
 *   teacher 教师卷      解析跟在每题后面（inlineAnswers）
 *   key     只要答案解析 不印题目
 */
export const EXPORT_CONTENT = {
  plain: { withAnswers: false, answersOnly: false, inlineAnswers: false, label: '纯试卷' },
  student: { withAnswers: true, answersOnly: false, inlineAnswers: false, label: '学生卷' },
  teacher: { withAnswers: true, answersOnly: false, inlineAnswers: true, label: '教师卷' },
  key: { withAnswers: true, answersOnly: true, inlineAnswers: false, label: '答案解析' },
};

/**
 * 呈现方式（P1-4）：原图卷只印 sourceCrop（保真，不能改题）；
 * 可编辑卷以文字为主、原图对照（现状）。只作用于这一次导出的内存副本。
 * 没有原页凭证的题（Word / 粘贴）在两种模式下都按文字印，绝不印空白。
 */
export const EXPORT_RENDER = {
  editable: { label: '可编辑卷', text: true, image: true },
  original: { label: '原图卷', text: false, image: true },
};

/**
 * 把「这次导出怎么印」叠到卷子上，得到内存副本（纯函数，不写库）。
 * @param {object} paper
 * @param {object} o { paperSize:'a3'|'a4'|'b4', content:'plain'|'student'|'key' }
 */
export function effectivePaper(paper, { paperSize = '', content = '', render = '' } = {}) {
  const src = paper ?? {};
  const patch = EXPORT_PAPER_LAYOUT[paperSize] ?? {};
  const flag = EXPORT_CONTENT[content] ?? {};
  const renderFlag = EXPORT_RENDER[render] ?? EXPORT_RENDER.editable;
  return {
    ...src,
    layout: normalizeLayout({ ...(src.layout ?? {}), ...patch }),
    withAnswers: flag.withAnswers ?? Boolean(src.withAnswers),
    answersOnly: Boolean(flag.answersOnly),
    inlineAnswers: Boolean(flag.inlineAnswers),   // 教师卷：解析跟在每题后，不另起答案页
    renderMode: render || 'editable',
    renderText: renderFlag.text,
    renderImage: renderFlag.image,
  };
}

/** 导出文件名：标题-内容-纸张.扩展名（没选内容/纸张时退回「标题.docx」，兼容老调用） */
export function exportFileName(paper, { content = '', paperSize = '', format = 'docx', render = '' } = {}) {
  const safe = String(paper?.title || '试卷').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '试卷';
  const tag = EXPORT_CONTENT[content]?.label ?? '';
  const sizeLabel = EXPORT_PAPER_LAYOUT[paperSize]?.paper ?? '';
  const renderTag = render === 'original' ? '原图卷' : '';
  const ext = format === 'html' ? 'html' : format === 'txt' ? 'txt' : format === 'pdf' ? 'pdf' : 'docx';
  return [safe, renderTag, tag, sizeLabel].filter(Boolean).join('-') + `.${ext}`;
}
