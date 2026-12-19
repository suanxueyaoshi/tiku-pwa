// 公式渲染回读（第 0 批 · 机制三的地基）
// ---------------------------------------------------------------------------
// 背景（见 docs/录入准确性优化方案-2026-11-21.md）：行业数据里公式识别的 CDM 很高，
// 但「完全一字不差」只有 21%~69%。分数不能当验收，只有**把识别结果真渲染一遍**
// 才知道到底能不能看。所以这里做的事就一句：把题里的 $...$ 全抽出来，
// 用 KaTeX 按页面上同样的参数渲染，渲不出来的就是真坏了。
//
// 三条原则：
//   ① 不造假：拿不到 KaTeX 就返回 checked:false（界面显示「未校验」），绝不假装 100%；
//   ② 与 render/index.js 的 mathStr 同源：先 normalizeLatex 再渲染，渲不动才用原文再试一次；
//      填空横线（___、_{\ }、__(词)）本来就不是公式，直接跳过，不计入分母；
//   ③ 纯函数、不碰 DOM 之外的东西：浏览器里注入 window.katex，Node 里注入假渲染器即可单测。
import { normalizeLatex } from './normalize.js';

/** 与 mathStr 完全一致的定界符：\[...\]、\(...\)、$$...$$、$...$（单 $ 不跨行） */
export const MATH_SEG_RE = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;

/** 抽出所有公式片段（display 表示行间公式） */
export function mathSegments(text) {
  const src = String(text ?? '');
  const out = [];
  let m;
  MATH_SEG_RE.lastIndex = 0;
  while ((m = MATH_SEG_RE.exec(src))) {
    const latex = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').replace(/^\\displaystyle\s*/, '').trim();
    const display = Boolean(m[1] ?? m[3]);
    if (latex) out.push({ latex, display, raw: m[0] });
  }
  return out;
}

/** 填空横线不是公式：与 render/index.js 的 isBlankMath / hasBlankMark 同一套判断 */
export function isBlankFill(latex) {
  const s = String(latex ?? '').trim();
  if (!s) return true;
  return /_{2,}/.test(s)
    || /_{1,}\([^()]*\)/.test(s)
    || /_{\s*\\?\s*}/.test(s)
    || /\\underline\s*\{/.test(s);
}

/**
 * 浏览器里的 KaTeX 渲染器（参数与 render/index.js 的 mathStr 对齐）。
 * 没有 KaTeX 就返回 null —— 调用方必须把 null 当成「没法校验」，不能当成「全对」。
 */
export function browserKatexRenderer() {
  const K = (typeof window !== 'undefined' && window.katex) || null;
  if (!K || typeof K.renderToString !== 'function') return null;
  return (tex, displayMode = false) => K.renderToString(tex, {
    displayMode,
    throwOnError: true,
    strict: false,
    output: 'html',
  });
}

/**
 * 单条 LaTeX 能不能渲染。
 * 顺序刻意与 mathStr 一致：先渲染 normalizeLatex 过的，再渲染原文——
 * 只要有一种能出来，页面上就不会露出源码，算通过。
 */
export function checkLatex(latex, render) {
  const src = String(latex ?? '').trim();
  if (!src) return { ok: true, skipped: true, tex: '' };
  if (isBlankFill(src)) return { ok: true, skipped: true, tex: src };
  if (typeof render !== 'function') return { ok: false, unknown: true, tex: src, error: '没有可用的 KaTeX' };
  const norm = normalizeLatex(src) || src;
  const tries = norm === src ? [src] : [norm, src];
  let error = '';
  for (const tex of tries) {
    try {
      render(tex, false);
      return { ok: true, tex };
    } catch (e) {
      error = String(e?.message ?? e ?? '').split('\n')[0];
    }
  }
  return { ok: false, tex: src, error: error || '渲染失败' };
}

/**
 * 回读一段文本。
 * @returns {{checked:boolean,total:number,ok:number,failed:Array<{latex:string,error:string}>}}
 *   total 只数真公式（填空横线不计入分母）；checked=false 表示本机没有 KaTeX。
 */
export function verifyMath(text, { render = null } = {}) {
  const segs = mathSegments(text).filter((s) => !isBlankFill(s.latex));
  const failed = [];
  if (typeof render !== 'function') {
    return { checked: false, total: segs.length, ok: 0, failed };
  }
  let ok = 0;
  for (const seg of segs) {
    const r = checkLatex(seg.latex, render);
    if (r.ok) ok += 1;
    else failed.push({ latex: seg.latex, error: r.error });
  }
  return { checked: true, total: segs.length, ok, failed };
}

const FIELDS = ['stem', 'options', 'answer', 'solution'];

/**
 * 回读一整批题（题干 / 选项 / 答案 / 解析都看）。
 * @returns {{checked:boolean,total:number,ok:number,rate:number|null,
 *            failed:Array<{index:number,no:any,field:string,latex:string,error:string}>,
 *            perQuestion:number[]}}
 *   perQuestion[i] = 第 i 题有几处渲不出来（0 表示干净），导入时写进草稿用于标疑点。
 */
export function verifyQuestions(list, { render = null } = {}) {
  const items = Array.isArray(list) ? list : [];
  const perQuestion = items.map(() => 0);
  const failed = [];
  let total = 0;
  let ok = 0;
  const checked = typeof render === 'function';

  items.forEach((q, index) => {
    for (const field of FIELDS) {
      const value = field === 'options' ? (q?.options ?? []).join('\n') : q?.[field];
      const r = verifyMath(value, { render });
      total += r.total;
      ok += r.ok;
      for (const f of r.failed) {
        perQuestion[index] += 1;
        failed.push({ index, no: q?.no ?? null, field, latex: f.latex, error: f.error });
      }
    }
  });

  return {
    checked,
    total,
    ok,
    rate: total ? Math.round((ok / total) * 1000) / 10 : null,
    failed,
    perQuestion,
  };
}

/** 一句话结论，给导入结果页/日志用；未校验时明说，不糊成 100% */
export function readbackLine(r) {
  if (!r) return '';
  if (!r.checked) return r.total ? `公式 ${r.total} 条（本机没有 KaTeX，未做渲染回读）` : '';
  if (!r.total) return '没有可回读的公式';
  const pct = r.rate ?? 0;
  return pct >= 100
    ? `公式 ${r.total} 条全部渲染通过`
    : `公式 ${r.total} 条，渲染通过 ${r.ok}（${pct}%），${r.failed.length} 处渲不出来`;
}
