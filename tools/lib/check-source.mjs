// 静态检查器：抓"用了没导入的模块"和"调用了没定义的函数"两类 ReferenceError
// 被 tools/audit-all.mjs 和 tools/test-audit-guard.mjs 共用
/* ---------- 8. 用了没导入的模块（ReferenceError 的根源） ---------- */
export const GLOBALS = new Set([
  'window', 'document', 'console', 'location', 'navigator', 'history', 'screen', 'self', 'globalThis',
  'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Promise', 'Date', 'Error', 'Map', 'Set',
  'parseFloat', 'parseInt', 'isNaN', 'isFinite',
  'RegExp', 'Symbol', 'WeakMap', 'BigInt', 'Intl', 'Reflect', 'Proxy', 'process', 'module', 'require',
  'fetch', 'caches', 'indexedDB', 'localStorage', 'sessionStorage', 'customElements', 'performance', 'crypto',
  'URL', 'URLSearchParams', 'Blob', 'File', 'FileReader', 'FormData', 'Headers', 'Request', 'Response',
  // DataTransfer 是浏览器内置构造器（把文件塞回 <input type=file> 的标准做法），
  // 不是漏导入的模块；和 File / Blob 同属 File API 家族，之前白名单漏了。
  'DataTransfer',
  'import', 'meta',   // import.meta.url
  'TextEncoder', 'TextDecoder', 'DataView', 'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int32Array',
  'Float32Array', 'ArrayBuffer', 'AbortController', 'DOMException', 'Event', 'CustomEvent', 'Element', 'HTMLElement',
  'NodeList', 'CSS', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame',
  'cancelAnimationFrame',
  'alert', 'confirm', 'prompt', 'atob', 'btoa', 'encodeURIComponent', 'decodeURIComponent', 'structuredClone', 'queueMicrotask', 'matchMedia',
  'katex', '$', '', 'this', 'arguments', 'Buffer', 'globalThis',
  'Image', 'DecompressionStream', 'CompressionStream', 'Worker', 'SharedWorker', 'IndexedDB', 'IDBKeyRange',
  'Element', 'Node', 'Range', 'Selection', 'Notification', 'Audio', 'Option', 'Path2D', 'OffscreenCanvas',
]);
export const DECL = /(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)|\(([A-Za-z_$][\w$]*)\)\s*=>|([A-Za-z_$][\w$]*)\s*=>|for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;


/** 把字符串/模板/注释整段抹掉，但保留 ${...} 里的代码（含嵌套模板）。 */
export function stripLiterals(src) {
  const out = [];
  const stack = [{ type: 'code', braces: 0 }];
  let i = 0;

  const lastChar = () => {
    for (let k = out.length - 1; k >= 0; k--) {
      const ch = out[k];
      if (ch && !/\s/.test(ch)) return ch;
    }
    return '';
  };

  while (i < src.length) {
    const top = stack[stack.length - 1];
    const c = src[i];

    if (top.type === 'template') {
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { stack.pop(); out.push(' '); i++; continue; }
      if (c === '$' && src[i + 1] === '{') { stack.push({ type: 'code', braces: 0 }); out.push(' '); i += 2; continue; }
      i++;              // 模板文字：丢掉
      continue;
    }

    // 代码上下文
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }

    if (c === '/' ) {
      const prev = lastChar();
      if (!prev || '(,=:[!&|?{};+-*%~^'.includes(prev)) {
        i++;
        let inClass = false;
        while (i < src.length) {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '[') inClass = true;
          else if (src[i] === ']') inClass = false;
          else if (src[i] === '/' && !inClass) { i++; while (/[a-z]/i.test(src[i] ?? '')) i++; break; }
          else if (src[i] === '\n') break;
          i++;
        }
        out.push(' ');
        continue;
      }
    }

    if (c === '"' || c === "'") {
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === c) { i++; break; }
        if (src[i] === '\n') break;
        i++;
      }
      out.push(' ');
      continue;
    }

    if (c === '`') { stack.push({ type: 'template' }); out.push(' '); i++; continue; }

    if (c === '{') { top.braces++; out.push(c); i++; continue; }
    if (c === '}') {
      if (top.braces === 0 && stack.length > 1) { stack.pop(); out.push(' '); i++; continue; }  // 结束 ${...}
      top.braces--; out.push(c); i++; continue;
    }

    out.push(c);
    i++;
  }
  return out.join('');
}
/** 把参数列表 / 解构声明 / catch 里出现的名字都算"已声明"（否则满屏假报警） */
export function extraDeclared(src) {
  const names = new Set();

  // 1) 函数参数：(a, b)、function f(a, {b})、({a}) =>、async (x) =>
  //    参数默认值里可能有**一层括号**（claimed = new Set()、exists = () => true），
  //    只允许 [^()]* 的话整条参数列表都匹配不上，解构出来的名字全丢 → 满屏假报警。
  for (const m of src.matchAll(/(?:function\s*[A-Za-z_$]*\s*)?\(((?:[^()]|\([^()]*\))*)\)\s*(?:=>|\{)/g)) {
    for (const tok of String(m[1]).split(',')) {
      const id = tok.trim().replace(/^\.\.\./, '').split(/[=:]/)[0].trim().replace(/^[{[]|[}\]]$/g, '').trim();
      if (/^[A-Za-z_$][\w$]*$/.test(id)) names.add(id);
    }
  }

  // 2) 解构：const { a, b = [] } = … / const [x, y] = …
  //    不能用简单正则（里面可能有 [] 嵌套），手动配对括号
  for (const m of src.matchAll(/(?:const|let|var)\s*(?=[{[])/g)) {
    let i = m.index + m[0].length;
    const open = src[i];
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let j = i;
    for (; j < src.length; j++) {
      if (src[j] === open) depth++;
      else if (src[j] === close) { depth--; if (depth === 0) break; }
    }
    const inner = src.slice(i + 1, j);
    for (const tok of inner.split(',')) {
      const id = tok.trim().split(':').pop().trim().split('=')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(id)) names.add(id);
    }
  }

  // 3) catch (e)
  for (const m of src.matchAll(/catch\s*\(\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]);

  return names;
}


export const KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'new', 'await', 'else', 'do', 'try',
  'delete', 'void', 'in', 'of', 'instanceof', 'yield', 'async', 'class', 'const', 'let', 'var', 'import', 'export',
  'super', 'this', 'throw', 'case', 'default', 'break', 'continue', 'with', 'debugger', 'extends', 'static', 'get', 'set',
]);
export function checkSource(src, rel) {
  const found = [];

  const imported = new Set([...src.matchAll(/import\s+(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)|import\s*\{([^}]*)\}/g)]
    .flatMap((m) => (m[1] ? [m[1]] : (m[2] ?? '').split(',').map((x) => x.trim().split(/\s+as\s+/).pop()).filter(Boolean))));

  const declared = new Set([...src.matchAll(DECL)].flatMap((m) => m.slice(1).filter(Boolean)));
  for (const n of extraDeclared(src)) declared.add(n);

  const clean = stripLiterals(src);

  // ① 用了没导入的标识符（xxx.yyy 里的 xxx）
  const used = new Set([...clean.matchAll(/(?<![.\w$])([a-zA-Z_$][\w$]*)\s*\./g)].map((m) => m[1]));
  const usedUnknown = [...used].filter((x) => !imported.has(x) && !declared.has(x) && !GLOBALS.has(x));
  if (usedUnknown.length) found.push(`${rel} 用了没导入的标识符：${usedUnknown.join(', ')}（会报 ReferenceError）`);

  // ② 调用了根本没定义的函数
  for (const m of clean.matchAll(/([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*\{/g)) declared.add(m[1]);
  const calls = new Set([...clean.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]));
  const callUnknown = [...calls].filter((x) => !imported.has(x) && !declared.has(x) && !GLOBALS.has(x) && !KEYWORDS.has(x));
  if (callUnknown.length) found.push(`${rel} 调用了没定义的函数：${callUnknown.join(', ')}（会报 ReferenceError）`);

  return found;
}
