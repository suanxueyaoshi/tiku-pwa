// 跨平台语法检查：纯 Node，不依赖 powershell / .ps1。
// 为什么存在：tools/check.mjs 原来调 `powershell -File tools/syntax-check.ps1`，
// 而 GitHub Actions 的 ubuntu-latest 只有 pwsh、没有 powershell，
// CI 第一步就 exit 1，后面所有步骤根本没跑 —— 等于没有护栏。
//
// 做法：遍历 src/ + tools/ + server/src/ 下所有 .js/.mjs（排除 vendor / node_modules），
// 每个文件用当前 Node 的 `--check` 只查语法、不执行。8 个并发，461 个文件约 3 秒。
// 用法：node tools/check-syntax.mjs
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

// 用脚本位置定位项目根，从任何目录调用都对（CI / 本机 / 别人接手都一样）
const root = fileURLToPath(new URL('..', import.meta.url));
const DIRS = ['src', 'tools', 'server/src'];
const SKIP = new Set(['vendor', 'node_modules']);
const CONCURRENCY = 8;

const files = [];
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith('.')) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p);
    else if (/\.(js|mjs)$/.test(name)) files.push(p);
  }
}
for (const d of DIRS) walk(join(root, d));
files.sort();

function check(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--check', file], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => resolve({ file, err: String(e) }));
    child.on('close', (code) => resolve(code === 0 ? null : { file, err: err.trim() }));
  });
}

const bad = [];
let cursor = 0;
async function worker() {
  while (cursor < files.length) {
    const i = cursor++;
    const r = await check(files[i]);
    if (r) bad.push(r);
  }
}
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker));

if (bad.length) {
  for (const b of bad) {
    const lines = b.err.split('\n').filter((l) => /SyntaxError|Unexpected|Error/.test(l)).slice(0, 2);
    console.error(`FAIL ${relative(root, b.file).replaceAll('\\', '/')}`);
    for (const l of lines) console.error(`   ${l.trim()}`);
  }
  console.error(`\n语法检查：${files.length} 个文件，失败 ${bad.length} 个`);
  process.exit(1);
}
console.log(`语法检查：${files.length} 个文件，全部通过（纯 Node，Windows / Linux / macOS 通用）`);
