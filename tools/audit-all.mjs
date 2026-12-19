// 全项目自检：模块实现情况、页面注册、看板与实际是否一致、打包产物
// 用法：node tools/audit-all.mjs
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSource } from './lib/check-source.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const j = (p) => JSON.parse(read(p).replace(/^\uFEFF/, ''));

const problems = [];
const info = [];



/* ---------- 1. 模块实现情况 ---------- */
const modules = readdirSync(join(ROOT, 'src/modules'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const implemented = [];
const stubs = [];
for (const name of modules) {
  const file = join(ROOT, 'src/modules', name, 'index.js');
  if (!existsSync(file)) { problems.push(`模块 ${name} 没有 index.js`); continue; }
  const src = readFileSync(file, 'utf8');
  const isStub = /implemented:\s*false/.test(src);
  (isStub ? stubs : implemented).push(name);
}
info.push(`模块：${modules.length} 个，已实现 ${implemented.length}，骨架 ${stubs.length}`);
if (stubs.length) info.push(`  仍是骨架：${stubs.join(', ')}`);

/* ---------- 2. 页面与注册 ---------- */
const screensDir = join(ROOT, 'src/screens');
const screens = readdirSync(screensDir).filter((f) => f.endsWith('.js')).map((f) => f.replace(/\.js$/, ''));
const main = read('src/main.js');
const registered = [...main.matchAll(/import \* as (\w+) from '\.\/screens\/([\w-]+)\.js'/g)].map((m) => m[2]);
const notRegistered = screens.filter((s) => !registered.includes(s));
const missingFiles = registered.filter((s) => !screens.includes(s));
info.push(`页面：${screens.length} 个文件，main.js 注册 ${registered.length} 个`);
if (notRegistered.length) problems.push(`页面没注册到 main.js：${notRegistered.join(', ')}`);
if (missingFiles.length) problems.push(`main.js 引用了不存在的页面：${missingFiles.join(', ')}`);

// 每个页面都要有 meta
for (const s of screens) {
  const src = read(`src/screens/${s}.js`);
  if (!/export const meta\s*=/.test(src)) problems.push(`页面 ${s} 缺 meta 导出`);
}

/* ---------- 3. 页面能否被加载（导入不报错） ---------- */
for (const s of screens) {
  try {
    await import(`file://${join(ROOT, 'src/screens', s + '.js').replace(/\\/g, '/')}`);
  } catch (e) {
    problems.push(`页面 ${s} 加载失败：${e.message}`);
  }
}

/* ---------- 4. 看板状态 vs 实际实现 ---------- */
const status = j('status.json');
const stateMap = { todo: '未开始', tech: '技术版中', dev: '开发中', done: '完成' };
let mismatch = 0;
for (const room of status.rooms ?? []) {
  const impl = implemented.includes(room.id);
  const s = room.state;
  if (impl && (s === 'todo' || s === 'tech')) { problems.push(`看板说 ${room.id} 是「${stateMap[s] ?? s}」，实际已实现`); mismatch++; }
  if (!impl && s === 'dev') { problems.push(`看板说 ${room.id} 已「开发中」，实际还是骨架`); mismatch++; }
}
info.push(`看板：${(status.rooms ?? []).length} 间房，状态不一致 ${mismatch} 处`);
if (status.meta?.version) info.push(`  看板版本 ${status.meta.version}，更新于 ${status.meta.updatedAt}`);

/* ---------- 5. 打包产物 ---------- */
const distDir = join(ROOT, 'dist');
if (!existsSync(distDir)) {
  problems.push('没有 dist/，还没打包');
} else {
  let count = 0;
  let bytes = 0;
  const walk = (d) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) walk(p);
      else { count++; bytes += statSync(p).size; }
    }
  };
  walk(distDir);
  info.push(`打包：dist/ ${count} 个文件，${Math.round(bytes / 1024)} KB`);
  if (!existsSync(join(distDir, 'index.html'))) problems.push('dist/ 里没有 index.html');
}

/* ---------- 6. 构建号 ---------- */
const build = read('src/build-info.js');
const id = /id:\s*'([^']+)'/.exec(build)?.[1] ?? '(无)';
info.push(`构建号：${id}`);

/* ---------- 7. 关键文件是否齐全 ---------- */
const must = [
  'index.html', 'package.json', 'status.json', '进度看板.html',
  'src/main.js', 'src/build-info.js', 'src/ui/app.css', 'src/ui/tokens.css',
  'src/vendor/katex.min.js', 'src/vendor/katex.min.css',
  // _备份 是本机运行/备份目录，不属于发布仓库必需源码，且已被 .gitignore 排除。
  'contracts', 'docs', 'legacy',
];
for (const m of must) if (!existsSync(join(ROOT, m))) problems.push(`缺文件/目录：${m}`);


/* ---------- 8/9. 静态检查（用了没导入的模块 / 调用了没定义的函数） ---------- */
// 检查器本体在 tools/lib/check-source.mjs，测试也能直接调它
const SCAN_FILES = [];
for (const dir of ['src']) {
  for (const name of readdirSync(join(ROOT, dir), { recursive: true })) {
    const rel = `${dir}/${String(name).replace(/\\/g, '/')}`;
    if (rel.endsWith('.js') && !rel.includes('/vendor/')) SCAN_FILES.push(rel);
  }
}
for (const rel of SCAN_FILES) {
  for (const msg of checkSource(read(rel), rel)) problems.push(msg);
}

/* ---------- 输出 ---------- */
console.log('\n全项目自检\n');
for (const line of info) console.log('  ' + line);
console.log('');
if (problems.length === 0) {
  console.log('✅ 没有发现问题\n');
  process.exit(0);
}
console.log(`❌ 发现 ${problems.length} 个问题：`);
for (const p2 of problems) console.log('   - ' + p2);
console.log('');
process.exit(1);