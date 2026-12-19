// ⑧ 公式全量渲染 CI 校验 —— 独立静态检查脚本
// 扫 tools/fixtures/*.txt 里所有 $...$ / $$...$$ 片段（.docx 等二进制跳过）：
//   · 伪公式（填空横线 / 被误包成公式的英文句子）→ 警告（渲染层 renderBlankish 会兜底）
//   · 坏公式（$ 定界符没配对 / 括号花括号不配平 / \begin{ 缺 \end{）→ 错误
// 规则与 src/modules/render/index.js 的 mathStr/hasBlankMark 对齐；不依赖浏览器 window.katex。
// 可选：若本机拿得到 katex，则额外用 renderToString(..., {throwOnError:true}) 真渲染一遍；
//       加载/调用任何一步失败都优雅降级，只跑静态规则，绝不让 check 挂掉。
// 用法：node tools/check-latex.mjs   或由 tools/check.mjs 直接 import 调用 runCheckLatex()

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 某下标所在行号（1 起）。 */
function lineAt(text, idx) {
  let n = 1;
  for (let i = 0; i < idx; i += 1) if (text[i] === '\n') n += 1;
  return n;
}
function lineText(text, line) {
  return String(text).split('\n')[line - 1] ?? '';
}

/**
 * 抽出所有 $$...$$ / $...$ 片段（含行号），并标出被定界符用掉的 $ 下标。
 * 定界符与 mathStr 保持一致：$...$ 不跨行，$$...$$ 可跨行。
 */
export function extractSegments(text) {
  const src = String(text ?? '');
  const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  const segments = [];
  const usedDollars = new Set();
  let m;
  while ((m = re.exec(src))) {
    const start = m.index;
    const end = start + m[0].length;
    const display = m[1] != null;                 // $$...$$ 行间公式
    const value = (m[1] ?? m[2] ?? '').trim();
    segments.push({ value, display, line: lineAt(src, start), start, end });
    // 整段匹配里的 $ 都是定界符/公式内部字符，统一标记为「已用」，不参与落单判定
    for (let k = start; k < end; k += 1) if (src[k] === '$') usedDollars.add(k);
  }
  return { segments, usedDollars, src };
}

// 出现这些字符说明像公式而不是自然语言句子
const MATH_CHARS = new Set(['\\', '^', '_', '{', '}', '[', ']', '$', '+', '*', '/', '<', '>', '|', '&', '=']);

/** 整段是不是「自然语言英文句子」：多个空格分隔单词、且没有 LaTeX 命令/运算符。 */
function isEnglishSentence(s) {
  for (const ch of s) if (MATH_CHARS.has(ch)) return false;
  const words = s.trim().split(/\s+/).filter((w) => /[A-Za-z]/.test(w));
  return words.length >= 3;
}

/** () 与 {} 配平检查；\{ \} \( \) \\ 等转义字符不计入。 */
function checkBalance(s) {
  let curly = 0;
  let paren = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '\\') { i += 1; continue; }
    if (c === '{') curly += 1;
    else if (c === '}') { curly -= 1; if (curly < 0) return '右花括号 } 多了（不配平）'; }
    else if (c === '(') paren += 1;
    else if (c === ')') { paren -= 1; if (paren < 0) return '右括号 ) 多了（不配平）'; }
  }
  if (curly > 0) return `左花括号 { 少了 ${curly} 个 }（不配平）`;
  if (paren > 0) return `左括号 ( 少了 ${paren} 个 )（不配平）`;
  return '';
}

/** \begin{...} 必须有对应的 \end{...}（按环境名逐个配对）。 */
function checkBeginEnd(s) {
  const begins = [...s.matchAll(/\\begin\s*\{([^{}]+)\}/g)].map((m) => m[1].trim());
  const ends = [...s.matchAll(/\\end\s*\{([^{}]+)\}/g)].map((m) => m[1].trim());
  for (const name of new Set(begins)) {
    const b = begins.filter((x) => x === name).length;
    const e = ends.filter((x) => x === name).length;
    if (e < b) return `含 \\begin{${name}} 却缺对应的 \\end{${name}}`;
  }
  return '';
}

/**
 * 单个片段分类：伪公式→warning、坏公式→error、否则 ok。
 * 伪公式优先判为警告（符合「这类应记为警告而非错误」）。
 */
export function classifySegment(value) {
  const s = String(value ?? '').trim();
  if (!s) return { kind: 'ok', reason: '' };
  // ① 伪公式：与 hasBlankMark 同源 + 自然语言英文句子
  if (/_{2,}/.test(s)) return { kind: 'warning', reason: '含连续下划线填空 ____' };
  if (/_{1,}\([^()]*\)/.test(s)) return { kind: 'warning', reason: '含 __(词) 填空' };
  if (/_{\s*\\?\s*}/.test(s)) return { kind: 'warning', reason: '含空下标 _{\\ } 填空' };
  if (/\\underline\s*\{/.test(s)) return { kind: 'warning', reason: '含 \\underline{} 填空' };
  if (isEnglishSentence(s)) return { kind: 'warning', reason: '整段是自然语言英文句子（被误包成公式）' };
  // ② 真正的坏公式
  const bal = checkBalance(s);
  if (bal) return { kind: 'error', reason: bal };
  const be = checkBeginEnd(s);
  if (be) return { kind: 'error', reason: be };
  return { kind: 'ok', reason: '' };
}

/**
 * 静态检查一段文本（单测直接调它；完全不依赖 KaTeX，结果确定）。
 * 返回 { checked, okCount, errors, warnings, okSegments }，finding 含 file/line/snippet/reason。
 */
export function checkText(text, file = '(内存文本)') {
  const { segments, usedDollars, src } = extractSegments(text);
  const errors = [];
  const warnings = [];
  const okSegments = [];
  let okCount = 0;

  // 落单的 $（定界符没配对 / 奇数）。排除：
  //   · 已被某个 $...$/$$...$$ 用掉的 $（这样 $2$ 这种合法短公式不会误报）
  //   · 转义 \$ 与货币 $28 / $40（字面美元符，不是定界符）
  const badLines = new Set();
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] !== '$' || usedDollars.has(i)) continue;
    if (i > 0 && src[i - 1] === '\\') continue;
    if (/\d/.test(src[i + 1] ?? '')) continue;
    badLines.add(lineAt(src, i));
  }
  for (const line of [...badLines].sort((a, b) => a - b)) {
    errors.push({
      file, line, snippet: lineText(src, line).trim(),
      reason: '定界符 $ 没配对（落单 / 奇数个 $）',
    });
  }

  for (const seg of segments) {
    const c = classifySegment(seg.value);
    const snippet = seg.value.slice(0, 80);
    if (c.kind === 'warning') warnings.push({ file, line: seg.line, snippet, reason: c.reason });
    else if (c.kind === 'error') errors.push({ file, line: seg.line, snippet, reason: c.reason });
    else { okCount += 1; okSegments.push(seg); }
  }

  return { checked: segments.length, okCount, errors, warnings, okSegments };
}

/** 可选：尝试拿到 katex.renderToString；任何失败都返回 null，只跑静态规则。 */
export function tryLoadKatex(root = ROOT) {
  try {
    // ① 标准 npm 包 node_modules/katex
    const req = createRequire(import.meta.url);
    try {
      const k = req('katex');
      if (k && typeof k.renderToString === 'function') {
        k.renderToString('x^2', { throwOnError: true, strict: false, output: 'mathml' });
        return k.renderToString.bind(k);
      }
    } catch { /* 没装就忽略 */ }

    // ② src/vendor/katex.min.js 是浏览器 UMD 包；用 CommonJS 语义执行取到 module.exports
    const p = join(root, 'src', 'vendor', 'katex.min.js');
    if (existsSync(p)) {
      const code = readFileSync(p, 'utf8');
      const mod = { exports: {} };
      new Function('module', 'exports', 'self', 'window', 'document', code)(
        mod, mod.exports, undefined, undefined, undefined,
      );
      const k = mod.exports;
      if (k && typeof k.renderToString === 'function') {
        // 自检：确认能真渲染且 throwOnError 生效，否则当作不可用
        k.renderToString('x^2', { throwOnError: true, strict: false, output: 'mathml' });
        return k.renderToString.bind(k);
      }
    }
  } catch { /* 优雅降级：任何异常都当作「没有 katex」 */ }
  return null;
}

/**
 * 全量扫描 tools/fixtures/*.txt（跳过 .docx 等二进制）。
 * 返回 { checked, errors, warnings, files, katex } —— 前三项是 check.mjs 需要的契约。
 */
export function runCheckLatex(options = {}) {
  const root = options.root ?? ROOT;
  const dir = join(root, 'tools', 'fixtures');
  const names = existsSync(dir)
    ? readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.txt')).sort()
    : [];
  const katex = options.useKatex === false ? null : tryLoadKatex(root);

  const errors = [];
  const warnings = [];
  const okSegments = [];
  let checked = 0;

  for (const name of names) {
    const rel = `tools/fixtures/${name}`;
    const text = readFileSync(join(dir, name), 'utf8');
    const r = checkText(text, rel);
    checked += r.checked;
    errors.push(...r.errors);
    warnings.push(...r.warnings);
    for (const seg of r.okSegments) okSegments.push({ ...seg, file: rel });
  }

  // 可选真渲染：只对静态判定为「真公式」的片段补一刀。
  // 失败只记警告而非错误——静态规则才是权威判定，且渲染层会先 normalizeLatex + 兜底，
  // 避免把「本机 KaTeX 不认、但页面能渲染」的写法误杀成 CI 失败。
  if (katex) {
    for (const seg of okSegments) {
      try {
        katex(seg.value, { throwOnError: true, strict: false, output: 'mathml' });
      } catch (e) {
        warnings.push({
          file: seg.file, line: seg.line, snippet: seg.value.slice(0, 80),
          reason: `KaTeX 真渲染拒绝：${String(e.message).split('\n')[0]}`,
        });
      }
    }
  }

  return { checked, errors, warnings, files: names.length, katex: Boolean(katex) };
}

/** 沿用 check.mjs 的「共 N 项：通过 N，失败 0」打印风格。 */
export function formatSummary(r) {
  const pass = Math.max(0, r.checked - r.errors.length);
  return `共 ${r.checked} 项：通过 ${pass}，警告 ${r.warnings.length}，失败 ${r.errors.length}`;
}

function printReport(r) {
  console.log(`   ${r.katex ? 'KaTeX 真渲染：已启用（加载/调用失败自动降级为静态规则）' : '静态规则（本机无可用 KaTeX）'}`);
  for (const e of r.errors) console.log(`   ✗ ${e.file}:${e.line}  ${e.reason}  «${e.snippet}»`);
  for (const w of r.warnings) console.log(`   ! ${w.file}:${w.line}  ${w.reason}  «${w.snippet}»`);
  console.log(`   ${formatSummary(r)}`);
}

// 既能被 import 调用，也能单独跑：node tools/check-latex.mjs
const invokedAsScript = process.argv[1]
  && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (invokedAsScript) {
  const r = runCheckLatex();
  console.log('\n=== 公式全量渲染校验 ===');
  printReport(r);
  process.exit(r.errors.length ? 1 : 0);
}
