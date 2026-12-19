// 把构建号写进 sw.js 的 VERSION
// 为什么需要：浏览器只在 **sw.js 内容变化** 时才认为有新版本。
// 只改业务代码不改 sw.js，装了桌面的那个窗口会一直用旧缓存。
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const swPath = join(ROOT, 'sw.js');

const buildSrc = await readFile(join(ROOT, 'src', 'build-info.js'), 'utf8');
const id = buildSrc.match(/id:\s*'([^']+)'/)?.[1];
if (!id) {
  console.error('❌ 读不到 build-info.js 的 id');
  process.exit(1);
}

const sw = await readFile(swPath, 'utf8');
// VERSION 之外，缓存清单里的 ?v= 查询串也要一起换，否则 SW 装的是旧文件
const next = sw
  .replace(/const VERSION = '[^']*';/, `const VERSION = 'tiku-${id}';`)
  .replace(/\?v=\d{12}-\d+/g, `?v=${id}`);
if (next === sw && !sw.includes(`tiku-${id}`)) {
  console.error('❌ sw.js 里找不到 VERSION 行，没法注入版本');
  process.exit(1);
}
await writeFile(swPath, next, 'utf8');
console.log(`✅ sw.js 版本 → tiku-${id}`);
