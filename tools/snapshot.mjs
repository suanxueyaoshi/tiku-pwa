// 项目快照：把整个项目打成一个 zip，放到 _备份/ 里。
// 用法：node tools/snapshot.mjs
// 为什么不用 Compress-Archive：中文文件名在那边容易乱码；这里用项目自己的 zip 写入器（UTF-8 文件名）。
import { readdirSync, statSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeZip } from '../src/modules/compose/zip.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// _tools 是本地 Python 依赖（公式 OCR 用），不进快照；__pycache__ 同理
const SKIP_DIRS = new Set(['_备份', '.git', 'node_modules', '_tools', '__pycache__', 'dist']);
const SKIP_FILES = new Set();

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue;
      walk(p, out);
    } else if (!SKIP_FILES.has(name)) {
      out.push(p);
    }
  }
  return out;
}

const files = walk(ROOT);
const entries = files.map((p) => ({
  name: relative(ROOT, p).split('\\').join('/'),
  data: new Uint8Array(readFileSync(p)),
}));

const bytes = makeZip(entries);

const stamp = new Date().toISOString().slice(0, 10);
const dir = join(ROOT, '_备份');
mkdirSync(dir, { recursive: true });
const out = join(dir, `tiku-pwa-${stamp}.zip`);
writeFileSync(out, bytes);

const totalKB = Math.round(bytes.length / 1024);
console.log(`\n✅ 快照完成：${out}`);
console.log(`   文件 ${entries.length} 个，共 ${totalKB} KB\n`);
console.log('   恢复方法：解压到任意文件夹即可（不含任何运行环境依赖）。\n');
