// 一条命令把能自动查的都查一遍（输出现场打印）
// 用法：node tools/check.mjs [--layer=cloud|--layer=all] [--list-layers]   或   npm run check
// 默认层级是 all；cloud 只跑确定性测试，local 项逐项 SKIP 且不计 PASS。
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCheckLatex, formatSummary } from './check-latex.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MANIFEST = resolve(ROOT, 'tools/test-layers.json');
const failures = [];
const fail = (code, msg) => {
  failures.push(`${code}: ${msg}`);
  console.error(`✗ ${code}: ${msg}`);
};

// 具名步骤的唯一事实来源：执行与发现都遍历这里，避免第二处硬编码漏检。
const NAMED_STEPS = [
  // 纯 Node 语法检查：CI 跑在 ubuntu-latest，那里没有 powershell，别再改回 .ps1
  { id: 'S01', name: '语法检查（所有 js，跨平台）', cmd: 'node', args: ['tools/check-syntax.mjs'] },
  { id: 'S02', name: '结构自检（模块/页面/看板）', cmd: 'node', args: ['tools/selfcheck.mjs'] },
  { id: 'S03', name: '全库检查（导入 / 调用 / 打包）', cmd: 'node', args: ['tools/audit-all.mjs'] },
  // 黄金集回归门禁：真卷按形态冻结指标，改解析规则后别的卷子退化就在这里拦下
  { id: 'S04', name: '黄金集回归（含留出集）', cmd: 'node', args: ['tools/corpus.mjs', '--all'] },
  // 四口径内容真值：结构门禁只证明「没漏」，这把尺子量「内容对不对」。
  // CI 基线只跑本地通道；效果优先的全通道对照另跑 npm run eval:ai。AI 没真跑会明确标「未跑」。
  { id: 'S05', name: '四口径内容真值基线', cmd: 'node', args: ['tools/eval/accuracy.mjs'] },
];

let layer = 'all';
let listOnly = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--layer=cloud' || a === '--layer=all') layer = a.slice('--layer='.length);
  else if (a === '--layer' && (argv[i + 1] === 'cloud' || argv[i + 1] === 'all')) layer = argv[++i];
  else if (a === '--list-layers') listOnly = true;
  else fail('BAD_ARG', `未知参数 ${a}`);
}
const describe = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const exitValidation = (extra = '') => {
  console.log(`\nMODE=${layer} VALIDATION=FAIL${extra}`);
  process.exit(1);
};

if (failures.length) exitValidation();

let manifest;
try {
  manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
} catch (e) {
  fail('MANIFEST_READ', e.message);
  exitValidation();
}

if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
  fail('SCHEMA_ROOT', `清单根必须是对象（实际：${describe(manifest)}）`);
  exitValidation();
}
if (manifest.version !== 1 || !Array.isArray(manifest.items)) {
  fail('SCHEMA_ROOT', 'test-layers.json 必须包含 version=1 与 items 数组');
  exitValidation();
}

const items = manifest.items;
const seen = new Set();
for (const it of items) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) {
    fail('SCHEMA_ITEM', `清单项必须是对象（实际：${describe(it)}）`);
    continue;
  }
  if (typeof it.id !== 'string' || !it.id) fail('SCHEMA_ID', `无效 id: ${JSON.stringify(it.id)}`);
  if (seen.has(it.id)) fail('DUPLICATE_ID', `清单重复声明: ${it.id}`);
  else if (typeof it.id === 'string') seen.add(it.id);
  if (!['test', 'step'].includes(it.kind)) fail('BAD_KIND', `${it.id}: kind 必须是 test|step`);
  if (!['cloud', 'local'].includes(it.layer)) fail('BAD_LAYER', `${it.id}: layer 必须是 cloud|local`);
  if (typeof it.reason !== 'string' || !it.reason.trim()) fail('MISSING_REASON', `${it.id}: 缺少理由`);
  if (it.kind === 'test' && !/^test-.*\.mjs$/.test(it.id)) fail('BAD_TEST_ID', `${it.id}: test 项 id 必须是 test-*.mjs`);
  if (it.kind === 'step' && !/^S\d+$/.test(it.id)) fail('BAD_STEP_ID', `${it.id}: step 项 id 必须是 S<数字>`);
  if (it.layer === 'local') {
    if (!Array.isArray(it.required_assets) || it.required_assets.length === 0) {
      fail('MISSING_ASSETS_DECL', `${it.id}: local 项必须声明非空 required_assets`);
    } else {
      for (const a of it.required_assets) {
        if (typeof a !== 'string' || !a.trim()) fail('BAD_ASSET', `${it.id}: 资产路径必须是非空字符串`);
        else if (isAbsolute(a) || a.split(/[\\/]/).includes('..')) {
          fail('ASSET_OUT_OF_ROOT', `${it.id}: 资产路径必须按仓库根目录解析，禁止绝对路径与 .. 穿越: ${a}`);
        } else {
          const abs = resolve(ROOT, a);
          const rel = relative(ROOT, abs);
          if (rel.startsWith('..') || isAbsolute(rel)) fail('ASSET_OUT_OF_ROOT', `${it.id}: 资产路径越出仓库根目录: ${a}`);
        }
      }
    }
  } else if ('required_assets' in it) {
    fail('ASSET_ON_CLOUD', `${it.id}: cloud 项不得声明 required_assets`);
  }
}

if (failures.length) exitValidation();

const discoveredTests = readdirSync(resolve(ROOT, 'tools')).filter((f) => /^test-.*\.mjs$/.test(f)).sort();
const discoveredIds = [...NAMED_STEPS.map((s) => s.id), ...discoveredTests];
const unregistered = discoveredIds.filter((x) => !seen.has(x));
const declaredMissing = items.filter((x) => x && typeof x.id === 'string').map((x) => x.id).filter((x) => !discoveredIds.includes(x));
const duplicateDiscovered = discoveredIds.filter((x, i) => discoveredIds.indexOf(x) !== i);
if (unregistered.length) fail('UNREGISTERED', `发现集合中存在未登记项（必须为 FAIL，不自动归 cloud）: ${unregistered.join(', ')}`);
if (declaredMissing.length) fail('DECLARED_MISSING', `清单声明但不存在: ${declaredMissing.join(', ')}`);
if (duplicateDiscovered.length) fail('DUPLICATE_DISCOVERED', `发现集合重复: ${duplicateDiscovered.join(', ')}`);

const cloudCount = items.filter((x) => x.layer === 'cloud').length;
const localCount = items.filter((x) => x.layer === 'local').length;
if (failures.length) exitValidation(` TOTAL=${discoveredIds.length} CLOUD=${cloudCount} LOCAL=${localCount}`);

const byId = new Map(items.map((x) => [x.id, x]));
if (listOnly) {
  for (const it of items) {
    const assets = it.required_assets ? ` | assets=${it.required_assets.join(' | ')}` : '';
    console.log(`LAYER ${it.id} | layer=${it.layer} | reason=${it.reason}${assets}`);
  }
  console.log(`MODE=${layer} TOTAL=${discoveredIds.length} CLOUD=${cloudCount} LOCAL=${localCount}`);
  process.exit(0);
}

const tally = { PASS: 0, FAIL: 0, SKIP: 0 };
const failedNames = [];
const run = (id, name, cmd, args = []) => {
  const it = byId.get(id);
  if (!it) {
    tally.FAIL += 1;
    failedNames.push(name);
    console.log(`\n=== ${name} ===`);
    console.log(`✗ UNREGISTERED_AT_RUN ${name}: 清单里没有这一项`);
    return false;
  }
  if (layer === 'cloud' && it.layer === 'local') {
    tally.SKIP += 1;
    console.log(`\n=== SKIP ${name} ===`);
    console.log(`  reason=${it.reason} | assets=${it.required_assets.join(' | ')}`);
    return;
  }
  if (layer === 'all' && it.layer === 'local') {
    const missing = it.required_assets.filter((a) => !existsSync(resolve(ROOT, a)));
    if (missing.length) {
      tally.FAIL += 1;
      failedNames.push(name);
      console.log(`\n=== ${name} ===`);
      console.log(`✗ ASSET_MISSING ${name}: ${missing.join(' | ')}`);
      return;
    }
  }
  console.log(`\n=== ${name} ===`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: false });
  const ok = r.status === 0;
  tally[ok ? 'PASS' : 'FAIL'] += 1;
  if (!ok) {
    failedNames.push(name);
    console.log(`✗ ${name} 失败（退出码 ${r.status ?? 'null'}）`);
  }
  return ok;
};

for (const s of NAMED_STEPS) run(s.id, s.name, s.cmd, s.args);
// 所有 test-*.mjs 都按清单调度（包括 ⑧ 公式校验的单测）；
// 下面那组「公式全量渲染校验」是扫 fixtures 的静态检查，与单测不是一回事，不冲突。
for (const f of discoveredTests) run(f, `测试 ${f}`, 'node', ['--max-old-space-size=1024', `tools/${f}`]);

// ⑧ 公式全量渲染校验：独立一组，直接调用导出的函数（不依赖浏览器 KaTeX）
//    细节打印在本组，汇总里只占一行；有 error 就让 npm run check 非 0 退出。
console.log('\n=== 公式全量渲染校验 ===');
const latex = runCheckLatex();
console.log(`   ${latex.katex ? 'KaTeX 真渲染：已启用（加载/调用失败自动降级为静态规则）' : '静态规则（本机无可用 KaTeX）'}`);
for (const e of latex.errors) console.log(`   ✗ ${e.file}:${e.line}  ${e.reason}  «${e.snippet}»`);
for (const w of latex.warnings) console.log(`   ! ${w.file}:${w.line}  ${w.reason}  «${w.snippet}»`);

const total = discoveredIds.length;
const countOk = tally.PASS + tally.FAIL + tally.SKIP === total;
const listOk = failedNames.length === tally.FAIL;
if (!countOk) fail('COUNT_MISMATCH', `PASS+FAIL+SKIP=${tally.PASS + tally.FAIL + tally.SKIP} 与 TOTAL=${total} 不符`);
if (!listOk) fail('FAIL_LIST_MISMATCH', `失败清单 ${failedNames.length} 项与 FAIL=${tally.FAIL} 不符`);
console.log('\n──────── 汇总 ────────');
console.log(`MODE=${layer} TOTAL=${total} CLOUD=${cloudCount} LOCAL=${localCount} PASS=${tally.PASS} FAIL=${tally.FAIL} SKIP=${tally.SKIP}`);
for (const n of failedNames) console.log(`✗ ${n}`);
console.log(`${latex.errors.length ? '✗' : '✓'} 公式全量渲染校验：${formatSummary(latex)}`);
console.log(`\n共 ${total} 项：通过 ${tally.PASS}，失败 ${tally.FAIL}，跳过 ${tally.SKIP}`);
console.log(`CI_RESULT=${tally.FAIL === 0 && latex.errors.length === 0 && countOk && listOk ? 'PASS' : 'FAIL'}`);
process.exit(tally.FAIL || latex.errors.length || !countOk || !listOk ? 1 : 0);
