// 打包成"能直接扔到服务器上"的静态文件（dist/）
// 用法：
//   npm run build        → 线上版（默认，云端功能齐全）
//   npm run build:lite   → 单机离线版（不登录、无云端屏幕、无 AI 配置）
//   高级参数：--out=<目录> 指定输出目录；--no-bump 不自增版本号（测试用）
// 说明：这个项目零依赖、无编译 —— "打包"其实就是把 index.html + src 复制一份，
//      再按版本形态改产物里的 src/edition.js 一行常量。源码始终是可调试的线上版。
import { cp, mkdir, rm, stat, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const EDITION = (args.includes('--lite') || process.env.EDITION === 'lite') ? 'lite' : 'cloud';
const outArg = args.find((a) => a.startsWith('--out='));
// 两个形态各自独立目录，互不覆盖：dist/（线上）、dist-lite/（单机）
const DIST = outArg ? resolve(ROOT, outArg.slice('--out='.length)) : join(ROOT, EDITION === 'lite' ? 'dist-lite' : 'dist');
// 单机版是同一份代码的第二形态，复用当前版本号，不自增、不改 sw.js；
// --no-bump 另供测试用。否则连跑两次构建会让两个产物版本不一致。
const noBump = args.includes('--no-bump') || EDITION === 'lite';

async function dirSize(dir) {
  let total = 0;
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    const st = await stat(p);
    total += st.isDirectory() ? await dirSize(p) : st.size;
  }
  return total;
}

// --no-bump 供测试用：不改动项目版本号与 sw.js，避免跑测试污染版本
if (!noBump) {
  await import('./bump-build.mjs');
  await import('./sync-sw-version.mjs');
}

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });

for (const item of ['index.html', 'src']) {
  await cp(join(ROOT, item), join(DIST, item), { recursive: true });
}

// PWA 需要的两个文件等批 6 再做；有就一起带上
for (const extra of ['manifest.webmanifest', 'sw.js', 'icons']) {
  try { await cp(join(ROOT, extra), join(DIST, extra), { recursive: true }); } catch { /* 还没有，跳过 */ }
}

// 版本形态：只改产物里的一行常量（IS_LITE / CLOUD_ONLY_SCREENS 等导出保持不变）
const editionFile = join(DIST, 'src', 'edition.js');
const editionSrc = await readFile(editionFile, 'utf8');
const NEEDLE = "export const EDITION = 'cloud';";
if (!editionSrc.includes(NEEDLE)) throw new Error('src/edition.js 缺少 EDITION 常量，构建中止');
await writeFile(editionFile, editionSrc.replace(NEEDLE, `export const EDITION = '${EDITION}';`), 'utf8');

// version.json：给"已经装了桌面"的窗口一个可靠的更新信号，并标明版本形态
// （浏览器的 sw.js 会被 HTTP 缓存影响，version.json 用 no-store 拉，最不容易被骗）
const buildSrc = await readFile(join(ROOT, 'src', 'build-info.js'), 'utf8');
const buildId = buildSrc.match(/id:\s*'([^']+)'/)?.[1] ?? '';
const versionJson = JSON.stringify({ id: buildId, at: new Date().toISOString(), edition: EDITION }, null, 2);
if (!outArg && !noBump) await writeFile(join(ROOT, 'version.json'), versionJson, 'utf8');
await writeFile(join(DIST, 'version.json'), versionJson, 'utf8');

const bytes = await dirSize(DIST);
console.log(`\n✅ 打包完成：${EDITION === 'lite' ? '单机离线版' : '线上版'} → ${DIST}  （${(bytes / 1024).toFixed(0)} KB）`);
console.log(`   版本 ${buildId} · edition=${EDITION}`);
console.log('   下一步：把该目录整个传到服务器，或交给 Nginx 托管。详见 docs/12-怎么发布.md\n');
