// 生成「当前全部功能」的 Windows 安装包（原则见 docs/功能必须进安装包原则-2026-12-06.md）。
// 用法：
//   npm run build:installer          升版 + 同步 dist + 打包 ZIP + 生成自解压 EXE
//   node tools/build-installer.mjs --no-bump --no-exe   测试用
// 产物：_发布/提库PWA-安装包-<版本号>.zip / .exe
// 设计约束：安装包内置 Node，不依赖目标设备预装任何东西；不携带用户数据/密钥/日志。
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const NO_BUMP = args.includes('--no-bump');
const NO_EXE = args.includes('--no-exe');
const RELEASE = join(ROOT, '_发布');

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { cwd: ROOT, stdio: 'inherit', shell: false, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} 失败（exit ${r.status}）`);
}

async function copyIfExists(src, dst) {
  if (!existsSync(src)) return;
  await mkdir(dirname(dst), { recursive: true });
  await copyFile(src, dst);
}

async function copyTree(src, dst, skip = () => false) {
  if (!existsSync(src)) return;
  const entries = await readdir(src, { withFileTypes: true });
  await mkdir(dst, { recursive: true });
  for (const e of entries) {
    const s = join(src, e.name);
    const rel = relative(ROOT, s).split(sep).join('/');
    if (skip(rel, e)) continue;
    const d = join(dst, e.name);
    if (e.isDirectory()) await copyTree(s, d, skip);
    else if (e.isFile()) await copyFile(s, d);
  }
}

async function patch(rel, transform) {
  const p = join(ROOT, rel);
  if (!existsSync(p)) return;
  const s = await readFile(p, 'utf8');
  const next = transform(s);
  if (next !== s) await writeFile(p, next, 'utf8');
}

/** 把当前源码完整同步到 dist / dist-lite，确保打包产物与源码同版本、同功能。 */
async function syncDist(out, edition) {
  const dir = join(ROOT, out);
  await mkdir(dir, { recursive: true });
  for (const item of ['src', 'index.html', 'manifest.webmanifest', 'sw.js', 'icons']) {
    const src = join(ROOT, item);
    if (!existsSync(src)) continue;
    const dst = join(dir, item);
    if (existsSync(src) && (await stat(src)).isDirectory()) await copyTree(src, dst);
    else await copyIfExists(src, dst);
  }
  const id = (await readFile(join(ROOT, 'src/build-info.js'), 'utf8')).match(/id:\s*'([^']+)'/)?.[1] ?? '';
  if (!/^\d{12}-\d+$/.test(id)) throw new Error(`版本号不合法：${id}`);
  await patch(`${out}/src/edition.js`, (s) => s.replace(
    /export const EDITION = '(cloud|lite)';/,
    `export const EDITION = '${edition}';`,
  ));
  await patch(`${out}/sw.js`, (s) => s
    .replace(/const VERSION = 'tiku-\d{12}-\d+'/g, `const VERSION = 'tiku-${id}'`)
    .replace(/\?v=\d{12}-\d+/g, `?v=${id}`));
  await patch(`${out}/index.html`, (s) => s.replace(/\?v=\d{12}-\d+/g, `?v=${id}`));
  const at = new Date().toISOString();
  await writeFile(join(dir, 'version.json'), `${JSON.stringify({ id, at, edition }, null, 2)}\n`, 'utf8');
  return id;
}

/* ---------------- 极简 ZIP（store 模式，零依赖） ---------------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosTime(date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (Math.floor(date.getSeconds() / 2));
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

async function makeZip(rootDir, outFile, prefix, extras = []) {
  const files = [];
  async function walk(dir, rel) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const s = join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(s, r);
      else if (e.isFile()) files.push({ src: s, name: `${prefix}/${r}` });
    }
  }
  await walk(rootDir, '');
  for (const x of extras) files.push({ src: x.src, name: x.name });
  files.sort((a, b) => a.name.localeCompare(b.name));

  const now = dosTime();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = await readFile(f.src);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034B50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    lh.writeUInt16LE(0, 8);      // store
    lh.writeUInt16LE(now.time, 10);
    lh.writeUInt16LE(now.day, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014B50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(now.time, 12);
    ch.writeUInt16LE(now.day, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  await writeFile(outFile, Buffer.concat([...locals, central, end]));
  return new Set(files.map((f) => f.name));
}

/* ---------------- 安装脚本 ---------------- */
const installCmd = [
  '@echo off',
  'setlocal',
  'set "PKG=%~dp0"',
  'if not exist "%PKG%app\\tools\\launch-pwa.mjs" goto NOAPP',
  'set "TARGET=%LOCALAPPDATA%\\提库PWA"',
  'if not exist "%TARGET%" mkdir "%TARGET%"',
  'echo 正在安装提库 PWA 到 %TARGET% ...',
  'xcopy /E /I /Y /Q "%PKG%app\\*" "%TARGET%\\*" >nul',
  'if errorlevel 1 goto FAIL',
  'cscript //nologo "%TARGET%\\tools\\make-shortcut.vbs" "%TARGET%\\启动提库.cmd" "提库 PWA" >nul 2>&1',
  'echo 安装完成：%TARGET%',
  'echo 正在启动提库 PWA...',
  'start "" "%TARGET%\\启动提库.cmd"',
  'exit /b 0',
  ':NOAPP',
  'echo 找不到 app 目录。请把压缩包全部解压后再运行本安装脚本。',
  'pause',
  'exit /b 1',
  ':FAIL',
  'echo 安装失败：文件复制出错。请关闭正在运行的提库 PWA 后重试。',
  'pause',
  'exit /b 1',
  '',
].join('\r\n');

const startCmd = [
  '@echo off',
  'cd /d "%~dp0"',
  '"%~dp0runtime\\node.exe" "%~dp0tools\\launch-pwa.mjs"',
  '',
].join('\r\n');

const stopCmd = [
  '@echo off',
  'cd /d "%~dp0"',
  '"%~dp0runtime\\node.exe" "%~dp0tools\\stop-pwa.mjs"',
  '',
].join('\r\n');

const uninstallCmd = [
  '@echo off',
  'set "TARGET=%LOCALAPPDATA%\\提库PWA"',
  'if exist "%TARGET%" rmdir /S /Q "%TARGET%"',
  'del /F /Q "%USERPROFILE%\\Desktop\\提库 PWA.lnk" >nul 2>&1',
  'echo 已卸载提库 PWA（题库数据仍在浏览器 IndexedDB 中，可到设置页导出备份）。',
  'pause',
  '',
].join('\r\n');

const shortcutVbs = [
  'Set ws = WScript.CreateObject("WScript.Shell")',
  'target = WScript.Arguments(0)',
  'name = WScript.Arguments(1)',
  'desktop = ws.SpecialFolders("Desktop")',
  'Set sc = ws.CreateShortcut(desktop & "\\" & name & ".lnk")',
  'sc.TargetPath = target',
  'sc.WorkingDirectory = Left(target, InStrRev(target, "\\") - 1)',
  'sc.Description = "提库 PWA · 老师的智能题库"',
  'sc.Save',
  '',
].join('\r\n');

/* ---------------- 主流程 ---------------- */
if (!NO_BUMP) run(process.execPath, ['tools/bump-build.mjs']);
const id = (await readFile(join(ROOT, 'src/build-info.js'), 'utf8')).match(/id:\s*'([^']+)'/)?.[1] ?? '';
if (!/^\d{12}-\d+$/.test(id)) throw new Error(`版本号不合法：${id}`);
await syncDist('dist', 'cloud');
await syncDist('dist-lite', 'lite');

await mkdir(RELEASE, { recursive: true });
const stage = join(RELEASE, `stage-${id}`);
const app = join(stage, 'app');
await mkdir(app, { recursive: true });

const skipTool = (rel) => rel.startsWith('tools/eval/batch/')
  || rel.startsWith('tools/eval/regression/')
  || rel.startsWith('tools/eval/auto-reports/')
  || rel.includes('node_modules')
  || rel.startsWith('tools/_tmp_')
  || rel.endsWith('.log')
  || rel.endsWith('锁测试-勿提交.txt');

for (const dir of ['src', 'server', 'tools', 'dist', 'dist-lite', 'icons', 'docs']) {
  await copyTree(join(ROOT, dir), join(app, dir), (rel) => rel.includes('server/data') || skipTool(rel));
}
for (const f of ['index.html', 'manifest.webmanifest', 'sw.js', 'version.json', 'status.json', 'package.json', 'README.md']) {
  await copyIfExists(join(ROOT, f), join(app, f));
}
await mkdir(join(app, 'runtime'), { recursive: true });
await copyFile(process.execPath, join(app, 'runtime', 'node.exe'));

await writeFile(join(stage, 'install.cmd'), installCmd, 'utf8');
await writeFile(join(app, '启动提库.cmd'), startCmd, 'utf8');
await writeFile(join(app, '停止提库.cmd'), stopCmd, 'utf8');
await writeFile(join(app, '卸载.cmd'), uninstallCmd, 'utf8');
await writeFile(join(app, 'tools', 'make-shortcut.vbs'), shortcutVbs, 'utf8');
await writeFile(join(app, '安装说明.txt'), [
  `提库 PWA 安装包 ${id}`,
  '',
  '1. 把压缩包解压到任意目录，双击根目录的「安装.cmd」。',
  '2. 安装位置：%LOCALAPPDATA%\\提库PWA，桌面会生成「提库 PWA」快捷方式。',
  '3. 双击桌面快捷方式启动；浏览器打开 http://127.0.0.1:5177/。',
  '4. 内置 Node 运行时，目标电脑不需要另外安装 Node / npm。',
  '5. 题库数据保存在浏览器 IndexedDB，不在安装包里；换机请用「备份与恢复」迁移。',
  '',
].join('\r\n'), 'utf8');

const zipPath = join(RELEASE, `提库PWA-安装包-${id}.zip`);
const entries = await makeZip(app, zipPath, 'app', [
  { src: join(stage, 'install.cmd'), name: '安装.cmd' },
]);
if (!entries.has('安装.cmd')) throw new Error('安装包根目录缺少「安装.cmd」');

// 发布目录旁放一个同名安装器：双击即解压 ZIP 并调用包内安装脚本。
const releaseInstall = [
  '@echo off',
  'setlocal',
  'set "ZIP=%~dp0提库PWA-安装包-' + id + '.zip"',
  'set "TMP=%TEMP%\\tiku-unzip-%RANDOM%"',
  'mkdir "%TMP%" >nul 2>&1',
  'echo 正在解压安装包...',
  'tar -xf "%ZIP%" -C "%TMP%"',
  'if errorlevel 1 goto FAIL',
  'call "%TMP%\\安装.cmd"',
  'exit /b %errorlevel%',
  ':FAIL',
  'echo 解压失败，请确认 ZIP 完整且系统自带 tar。',
  'pause',
  'exit /b 1',
  '',
].join('\r\n');
await writeFile(join(RELEASE, '安装.cmd'), releaseInstall, 'utf8');

const required = [
  'app/runtime/node.exe',
  'app/启动提库.cmd',
  'app/tools/launch-pwa.mjs',
  'app/tools/dev-server.mjs',
  'app/tools/stop-pwa.mjs',
  'app/server/src/app.js',
  'app/src/screens/compose.js',
  'app/src/ui/paper-preview-modal.js',
  'app/src/screens/settings/diagram-studio.js',
  'app/src/modules/importer/crops-to-bank.js',
  'app/src/modules/board/zoomit.js',
  'app/src/modules/board/card-raster.js',
  'app/src/modules/study-plan/index.js',
  'app/src/main.js',
  'app/dist/index.html',
  'app/dist-lite/index.html',
  'app/version.json',
  'app/sw.js',
];
const missing = required.filter((r) => !entries.has(r));
if (missing.length) throw new Error(`安装包缺少关键功能文件：\n${missing.join('\n')}`);

const size = (await stat(zipPath)).size / 1024 / 1024;
console.log(`✅ 安装包完成：${id}`);
console.log(`   ZIP：${zipPath}（${size.toFixed(1)} MB，${entries.size} 个文件）`);
console.log(`   安装器：${join(RELEASE, '安装.cmd')}（双击即解压并安装）`);
console.log(`   功能清单：${required.length}/${required.length} 项齐全`);
