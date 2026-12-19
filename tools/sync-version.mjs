// 把 src/build-info.js 的 id 同步到所有「版本载体」。
// 起因：只递增 build-info + sw 会留下 version.json / index.html / status.json 停在旧号，
// 结果装了桌面的窗口误报「有新版本」（本机比服务器还新），test-version-format 也挂。
// 用法：node tools/sync-version.mjs   （不改号，只同步；bump-build.mjs 已自动调用）
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFile(join(ROOT, rel), 'utf8');

const buildSrc = await read('src/build-info.js');
const id = buildSrc.match(/id:\s*'([^']+)'/)?.[1] ?? '';
if (!/^\d{12}-\d+$/.test(id)) {
  console.error(`❌ build-info 的 id 不合规范：${id}`);
  process.exit(1);
}
// id 用的是本机时间（YYYYMMDDHHmm），转成 ISO 给 version.json 的 at 用
const y = Number(id.slice(0, 4));
const mo = Number(id.slice(4, 6));
const d = Number(id.slice(6, 8));
const h = Number(id.slice(8, 10));
const mi = Number(id.slice(10, 12));
const at = new Date(y, mo - 1, d, h, mi).toISOString();

const changed = [];
const skipped = [];
async function patch(rel, transform) {
  let src;
  try { src = await read(rel); } catch { skipped.push(rel); return; }
  const next = transform(src);
  if (next === src) return;
  await writeFile(join(ROOT, rel), next, 'utf8');
  changed.push(rel);
}

for (const f of ['sw.js', 'dist/sw.js']) {
  await patch(f, (s) => s.replace(/const VERSION = 'tiku-\d{12}-\d+'/g, `const VERSION = 'tiku-${id}'`));
}
for (const f of ['sw.js', 'dist/sw.js', 'index.html', 'dist/index.html']) {
  await patch(f, (s) => s.replace(/\?v=\d{12}-\d+/g, `?v=${id}`));
}
for (const f of ['version.json', 'dist/version.json']) {
  await patch(f, (s) => s
    .replace(/("id"\s*:\s*")\d{12}-\d+(")/g, `$1${id}$2`)
    .replace(/("at"\s*:\s*")[^"]+(")/g, `$1${at}$2`));
}
await patch('status.json', (s) => s.replace(/("build"\s*:\s*")\d{12}-\d+(")/g, `$1${id}$2`));

console.log(`版本载体已同步到 ${id}（at=${at}）`);
if (changed.length) console.log(`  已更新：${[...new Set(changed)].join('、')}`);
if (skipped.length) console.log(`  跳过（文件不存在）：${skipped.join('、')}`);
