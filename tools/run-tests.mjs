// 跑 tools/ 下全部 test-*.mjs，替代 package.json 里手写的长链。
// 用法：
//   node tools/run-tests.mjs              跑全部
//   node tools/run-tests.mjs --filter=bank  只跑文件名含 bank 的
//   node tools/run-tests.mjs --list       只列出会跑哪些
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const argv = process.argv.slice(2);
const filterArg = argv.find((a) => a.startsWith('--filter='));
const filter = filterArg ? filterArg.slice('--filter='.length) : '';
const listOnly = argv.includes('--list');

const files = readdirSync('tools')
  .filter((f) => /^test-.*\.mjs$/.test(f))
  .filter((f) => !filter || f.includes(filter))
  .sort();

if (!files.length) {
  console.error(`没有匹配的测试脚本${filter ? `（filter=${filter}）` : ''}`);
  process.exit(1);
}

if (listOnly) {
  files.forEach((f) => console.log(f));
  console.log(`\n共 ${files.length} 个`);
  process.exit(0);
}

const failed = [];
const t0 = Date.now();

for (const f of files) {
  console.log(`\n=== 测试 ${f} ===`);
  const r = spawnSync('node', ['--max-old-space-size=1024', `tools/${f}`], { stdio: 'inherit' });
  if (r.status !== 0) failed.push({ file: f, status: r.status });
}

const ms = Date.now() - t0;
console.log('\n──────── 测试汇总 ────────');
console.log(`脚本 ${files.length} 个，通过 ${files.length - failed.length}，失败 ${failed.length}（${(ms / 1000).toFixed(1)}s）`);
failed.forEach((x) => console.log(`✗ ${x.file}（退出码 ${x.status ?? 'null'}）`));
process.exit(failed.length ? 1 : 0);
