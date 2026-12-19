// 轻量 lint：不引第三方，只查最容易把页面弄坏的几类问题。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();
const bad = [];
const files = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'vendor' || name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p);
    else if (/\.(js|mjs)$/.test(name)) files.push(p);
  }
}
walk(join(root, 'src'));
walk(join(root, 'tools'));
for (const file of files) {
  if (file.endsWith('lint.mjs') || file.includes('tools\\lib') || file.includes('tools/lib')) continue;
  const text = readFileSync(file, 'utf8');
  const rel = relative(root, file).replaceAll('\\', '/');
  if (/\bdebugger\b/.test(text)) bad.push(`${rel}: 有 debugger`);
  if (/(^|[^.\w])prompt\s*\(/.test(text)) bad.push(`${rel}: 有原生 prompt()`);

}
if (bad.length) {
  console.error(`lint 失败 ${bad.length} 处：`);
  for (const x of bad) console.error('  - ' + x);
  process.exit(1);
}
console.log(`lint 通过：${files.length} 个文件`);
