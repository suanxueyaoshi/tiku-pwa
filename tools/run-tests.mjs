// 跑 tools/ 下全部 test-*.mjs；本地真实样本缺失时明确 SKIP，不伪装成通过。
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const argv = process.argv.slice(2);
const filterArg = argv.find((a) => a.startsWith('--filter='));
const filter = filterArg ? filterArg.slice('--filter='.length) : '';
const listOnly = argv.includes('--list');

let manifest;
try {
  manifest = JSON.parse(readFileSync(resolve(ROOT, 'tools/test-layers.json'), 'utf8'));
} catch (error) {
  console.error('无法读取 tools/test-layers.json：' + error.message);
  process.exit(1);
}
if (!manifest || !Array.isArray(manifest.items)) {
  console.error('tools/test-layers.json 格式无效');
  process.exit(1);
}
const byId = new Map(manifest.items.map((item) => [item.id, item]));
const files = readdirSync(resolve(ROOT, 'tools'))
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
const skipped = [];
const t0 = Date.now();
for (const f of files) {
  const item = byId.get(f);
  console.log(`\n=== 测试 ${f} ===`);
  if (!item) {
    failed.push({ file: f, reason: '测试清单未登记' });
    console.error('FAIL：测试清单未登记');
    continue;
  }
  if (item.layer === 'local') {
    const assets = Array.isArray(item.required_assets) ? item.required_assets : [];
    const missing = assets.filter((asset) =>
      typeof asset !== 'string' || !asset.trim() || asset.startsWith('/') ||
      asset.split(/[\\/]/).includes('..') || !existsSync(resolve(ROOT, asset))
    );
    if (missing.length) {
      skipped.push({ file: f, missing });
      console.log('SKIP：缺少真实本地样本：' + missing.join('；'));
      continue;
    }
  }
  const r = spawnSync(process.execPath, ['--max-old-space-size=1024', `tools/${f}`], {
    stdio: 'inherit', cwd: ROOT,
  });
  if (r.status !== 0) failed.push({ file: f, status: r.status });
}

const ms = Date.now() - t0;
const passed = files.length - failed.length - skipped.length;
console.log('\n──────── 测试汇总 ────────');
console.log(`脚本 ${files.length} 个，通过 ${passed}，失败 ${failed.length}，跳过 ${skipped.length}（${(ms / 1000).toFixed(1)}s）`);
failed.forEach((x) => console.log(`✗ ${x.file}（${x.reason ?? `退出码 ${x.status ?? 'null'}`}）`));
skipped.forEach((x) => console.log(`↷ ${x.file}（缺少：${x.missing.join('；')}）`));
console.log(failed.length ? 'TEST_RESULT=FAIL' : skipped.length ? 'TEST_RESULT=PASS_WITH_SKIPS' : 'TEST_RESULT=PASS');
process.exit(failed.length ? 1 : 0);
