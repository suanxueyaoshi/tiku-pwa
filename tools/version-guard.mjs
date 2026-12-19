// 改号前查岗：只读检查，不修改任何文件。
// 用法：node tools/version-guard.mjs
// 目的：防止多个 AI / 人同时递增版本号，造成撞号或覆盖。
import { statSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WINDOW_MIN = 10;
const FILES = [
  'src/build-info.js',
  'version.json',
  'sw.js',
  'index.html',
  'status.json',
  'dist/version.json',
  'dist-lite/version.json',
  'tools/bump-build.mjs',
];

const now = Date.now();
const fmt = (ms) => new Date(ms).toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-');
const recent = [];
const missing = [];

for (const rel of FILES) {
  const p = join(ROOT, rel);
  if (!existsSync(p)) { missing.push(rel); continue; }
  const ageMin = (now - statSync(p).mtimeMs) / 60000;
  if (ageMin < WINDOW_MIN) recent.push({ rel, age: ageMin.toFixed(1) });
}

console.log('\n=== 改号前查岗（只读，不改文件）===\n');
console.log(`当前时间：${fmt(now)}　检查窗口：最近 ${WINDOW_MIN} 分钟\n`);

if (recent.length) {
  console.log('⚠ 以下编号相关文件刚被改过：');
  for (const r of recent) console.log(`   · ${r.rel}（${r.age} 分钟前）`);
} else {
  console.log('✓ 最近没有编号文件被改动。');
}

// 当前生效的版本号
try {
  const src = readFileSync(join(ROOT, 'src', 'build-info.js'), 'utf8');
  const id = src.match(/id:\s*'([^']+)'/)?.[1] ?? '(读不到)';
  const at = src.match(/at:\s*'([^']+)'/)?.[1] ?? '';
  console.log(`\n当前 src/build-info.js 的 id：${id}　(${at})`);
} catch {
  console.log('\n⚠ 读不到 src/build-info.js');
}

// git 未提交改动
try {
  const out = execFileSync('git', ['status', '--short', '--', ...FILES], {
    cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (out) {
    console.log('\n⚠ 以下编号文件在 git 里有未提交改动（可能正是别人在做）：');
    for (const line of out.split('\n')) console.log('   ' + line);
  } else {
    console.log('\n✓ 编号文件没有未提交改动。');
  }
} catch {
  console.log('\n· 无法读取 git 状态，跳过该项。');
}

console.log('\n=== 结论 ===');
if (recent.length) {
  console.log('疑似有其他 AI / 人刚动过编号。请先停手，读完当前 id 再决定是否递增；');
  console.log('不要凭记忆里的旧号直接 bump。确认无冲突后再改，改完同步所有位置。\n');
  process.exitCode = 2;
} else {
  console.log('最近未见并发改动。如确认要改号，先读当前 id，再跑 bump-build.mjs + sync-sw-version.mjs。\n');
}
