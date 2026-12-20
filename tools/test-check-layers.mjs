// 分层清单负向回归：非法 manifest 必须清晰失败，绝不抛 TypeError。
// 在临时沙箱里复制 tools/check.mjs 原样运行，避免改动真实清单。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS = resolve(fileURLToPath(new URL('.', import.meta.url)));
const WORK = mkdtempSync(join(tmpdir(), 'tiku-check-layers-'));
const SB = join(WORK, 'tools');
const MANIFEST = join(SB, 'test-layers.json');

let passed = 0;
let failed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    process.exitCode = 1;
    console.error(`  ✗ ${name}\n    ${e.message}`);
  }
};
process.on('exit', () => rmSync(WORK, { recursive: true, force: true }));

console.log('\n分层清单负向回归\n');

mkdirSync(join(SB, 'eval'), { recursive: true });
mkdirSync(join(SB, 'fixtures'), { recursive: true });
for (const f of ['check.mjs', 'check-latex.mjs']) copyFileSync(join(TOOLS, f), join(SB, f));

// 具名步骤桩：只验证调度，不跑真实检查
for (const f of ['check-syntax.mjs', 'selfcheck.mjs', 'audit-all.mjs', 'corpus.mjs']) {
  writeFileSync(join(SB, f), 'process.exit(0);\n');
}
writeFileSync(join(SB, 'eval', 'accuracy.mjs'), 'process.exit(0);\n');

writeFileSync(join(SB, 'test-pass.mjs'), 'console.log("pass");\n');
writeFileSync(join(SB, 'test-fail.mjs'), 'process.exit(process.env.TIKU_TEST_FAIL === "1" ? 1 : 0);\n');
writeFileSync(join(SB, 'test-local.mjs'), 'console.log("local");\n');
writeFileSync(join(SB, 'local-asset.txt'), 'x\n');

const clone = (v) => JSON.parse(JSON.stringify(v));
const baseItems = () => [
  { id: 'S01', kind: 'step', layer: 'cloud', reason: '桩：语法检查' },
  { id: 'S02', kind: 'step', layer: 'cloud', reason: '桩：结构自检' },
  { id: 'S03', kind: 'step', layer: 'cloud', reason: '桩：全库检查' },
  { id: 'S04', kind: 'step', layer: 'local', reason: '桩：黄金集', required_assets: ['tools/local-asset.txt'] },
  { id: 'S05', kind: 'step', layer: 'local', reason: '桩：真值', required_assets: ['tools/local-asset.txt'] },
  { id: 'test-pass.mjs', kind: 'test', layer: 'cloud', reason: '桩：必过' },
  { id: 'test-fail.mjs', kind: 'test', layer: 'cloud', reason: '桩：可切换失败' },
  { id: 'test-local.mjs', kind: 'test', layer: 'local', reason: '桩：本地项', required_assets: ['tools/local-asset.txt'] },
];
const baseManifest = () => ({ version: 1, items: baseItems() });
const writeManifest = (v) => writeFileSync(MANIFEST, JSON.stringify(v, null, 2));
const writeRaw = (text) => writeFileSync(MANIFEST, text);
const run = (args = [], env = {}) => {
  const r = spawnSync(process.execPath, ['tools/check.mjs', ...args], {
    cwd: WORK,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

const assertFailure = (r, code, label) => {
  assert.equal(r.status, 1, `${label}：退出码应为 1，实际 ${r.status}\n${r.out.slice(-600)}`);
  assert.ok(r.out.includes(code), `${label}：输出应含 ${code}\n${r.out.slice(-600)}`);
  assert.ok(!/TypeError/.test(r.out), `${label}：不应出现 TypeError\n${r.out.slice(-600)}`);
  assert.ok(!/\n\s+at .+:\d+:\d+/.test(r.out), `${label}：不应出现堆栈\n${r.out.slice(-600)}`);
  assert.ok(!r.out.includes('=== 测试'), `${label}：校验失败后不应继续执行测试`);
  assert.ok(r.out.includes('VALIDATION=FAIL'), `${label}：应输出 VALIDATION=FAIL`);
  return r;
};
const failWith = (value, code, label) => {
  writeManifest(value);
  return assertFailure(run(['--layer=cloud']), code, label);
};

// ---------- 根结构 ----------
for (const [label, value] of [
  ['null', null],
  ['false', false],
  ['0', 0],
  ['空字符串', ''],
  ['数组根', []],
  ['空对象', {}],
  ['字符串根', 'abc'],
  ['数字根', 123],
]) {
  test(`根结构 ${label} → SCHEMA_ROOT`, () => failWith(value, 'SCHEMA_ROOT', label));
}

test('JSON 语法错误 → MANIFEST_READ', () => {
  writeRaw('{bad json');
  assertFailure(run(['--layer=cloud']), 'MANIFEST_READ', '语法错误');
});

test('缺 version → SCHEMA_ROOT', () => failWith({ items: baseItems() }, 'SCHEMA_ROOT', '缺 version'));
test('version 非 1 → SCHEMA_ROOT', () => failWith({ version: 2, items: baseItems() }, 'SCHEMA_ROOT', 'version=2'));
test('version 为字符串 → SCHEMA_ROOT', () => failWith({ version: '1', items: baseItems() }, 'SCHEMA_ROOT', 'version="1"'));

// ---------- items 形态 ----------
test('items 为 null → SCHEMA_ROOT', () => failWith({ version: 1, items: null }, 'SCHEMA_ROOT', 'items=null'));
test('items 为对象 → SCHEMA_ROOT', () => failWith({ version: 1, items: {} }, 'SCHEMA_ROOT', 'items={}'));
test('items 为字符串 → SCHEMA_ROOT', () => failWith({ version: 1, items: 'abc' }, 'SCHEMA_ROOT', 'items="abc"'));
test('items 为数字 → SCHEMA_ROOT', () => failWith({ version: 1, items: 123 }, 'SCHEMA_ROOT', 'items=123'));
test('items 含 null → SCHEMA_ITEM', () => failWith({ version: 1, items: [null] }, 'SCHEMA_ITEM', 'items=[null]'));
test('items 含空对象 → SCHEMA_ID', () => failWith({ version: 1, items: [{}] }, 'SCHEMA_ID', 'items=[{}]'));
test('items 含数组 → SCHEMA_ITEM', () => failWith({ version: 1, items: [[]] }, 'SCHEMA_ITEM', 'items=[[]]'));

// ---------- 清单项语义 ----------
test('重复 ID → DUPLICATE_ID', () => {
  const m = baseManifest();
  m.items.push(clone(m.items.find((x) => x.id === 'test-pass.mjs')));
  failWith(m, 'DUPLICATE_ID', '重复 ID');
});

test('发现但未登记 → UNREGISTERED', () => {
  const m = baseManifest();
  m.items = m.items.filter((x) => x.id !== 'test-pass.mjs');
  failWith(m, 'UNREGISTERED', '未登记');
});

test('登记但文件不存在 → DECLARED_MISSING', () => {
  const m = baseManifest();
  m.items.push({ id: 'test-ghost.mjs', kind: 'test', layer: 'cloud', reason: '不存在' });
  failWith(m, 'DECLARED_MISSING', '声明缺失');
});

test('资产路径 .. 穿越 → ASSET_OUT_OF_ROOT', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-local.mjs').required_assets = ['../outside.txt'];
  failWith(m, 'ASSET_OUT_OF_ROOT', '.. 穿越');
});

test('资产绝对路径 → ASSET_OUT_OF_ROOT', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-local.mjs').required_assets = [join(WORK, 'outside.txt')];
  failWith(m, 'ASSET_OUT_OF_ROOT', '绝对路径');
});

test('cloud 项声明 required_assets → ASSET_ON_CLOUD', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-pass.mjs').required_assets = ['tools/local-asset.txt'];
  failWith(m, 'ASSET_ON_CLOUD', 'cloud 带资产');
});

test('local 项资产为空 → MISSING_ASSETS_DECL', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-local.mjs').required_assets = [];
  failWith(m, 'MISSING_ASSETS_DECL', '空资产');
});

test('资产不是字符串 → BAD_ASSET', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-local.mjs').required_assets = [123];
  failWith(m, 'BAD_ASSET', '资产类型');
});

test('缺 reason → MISSING_REASON', () => {
  const m = baseManifest();
  delete m.items.find((x) => x.id === 'test-pass.mjs').reason;
  failWith(m, 'MISSING_REASON', '缺 reason');
});

test('kind 非法 → BAD_KIND', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-pass.mjs').kind = 'other';
  failWith(m, 'BAD_KIND', 'kind');
});

test('layer 非法 → BAD_LAYER', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-pass.mjs').layer = 'CLOUD';
  failWith(m, 'BAD_LAYER', 'layer');
});

test('test 项 id 不合规 → BAD_TEST_ID', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-pass.mjs').id = 'foo.mjs';
  failWith(m, 'BAD_TEST_ID', 'test id');
});

test('step 项 id 不合规 → BAD_STEP_ID', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'S01').id = 'SX';
  failWith(m, 'BAD_STEP_ID', 'step id');
});

test('未知参数 → BAD_ARG', () => {
  writeManifest(baseManifest());
  assertFailure(run(['--layer=weird']), 'BAD_ARG', 'BAD_ARG');
});

// ---------- cloud / all 调度 ----------
test('cloud：local 项 SKIP，不计 PASS', () => {
  writeManifest(baseManifest());
  const r = run(['--layer=cloud']);
  assert.equal(r.status, 0, r.out.slice(-600));
  assert.match(r.out, /MODE=cloud TOTAL=8 CLOUD=5 LOCAL=3 PASS=5 FAIL=0 SKIP=3/);
  assert.equal((r.out.match(/=== SKIP /g) ?? []).length, 3);
  assert.ok(r.out.includes('CI_RESULT=PASS'));
});

test('all：本地资产齐全时全部执行', () => {
  writeManifest(baseManifest());
  const r = run(['--layer=all']);
  assert.equal(r.status, 0, r.out.slice(-600));
  assert.match(r.out, /MODE=all TOTAL=8 CLOUD=5 LOCAL=3 PASS=8 FAIL=0 SKIP=0/);
  assert.ok(r.out.includes('CI_RESULT=PASS'));
});

test('all：本地资产缺失 → ASSET_MISSING 且 FAIL', () => {
  const m = baseManifest();
  m.items.find((x) => x.id === 'test-local.mjs').required_assets = ['tools/not-there.txt'];
  writeManifest(m);
  const r = run(['--layer=all']);
  assert.equal(r.status, 1, r.out.slice(-600));
  assert.ok(r.out.includes('ASSET_MISSING'));
  assert.match(r.out, /FAIL=1/);
  assert.ok(r.out.includes('CI_RESULT=FAIL'));
});

test('cloud：云端测试失败 → 退出 1 且汇总列出失败项', () => {
  writeManifest(baseManifest());
  const r = run(['--layer=cloud'], { TIKU_TEST_FAIL: '1' });
  assert.equal(r.status, 1, r.out.slice(-600));
  assert.match(r.out, /FAIL=1/);
  assert.ok(r.out.includes('✗ 测试 test-fail.mjs'));
  assert.ok(r.out.includes('CI_RESULT=FAIL'));
});

test('TOTAL 来自实际发现，不写死', () => {
  const discovered = readdirSync(SB).filter((f) => /^test-.*\.mjs$/.test(f));
  const expected = discovered.length + 5;
  assert.ok(expected > 5, `发现数异常：${expected}`);
  writeManifest(baseManifest());
  const r = run(['--layer=cloud']);
  assert.ok(r.out.includes(`TOTAL=${expected}`), `应含 TOTAL=${expected}`);
});

test('--list-layers 输出全部登记项并退出 0', () => {
  writeManifest(baseManifest());
  const r = run(['--list-layers']);
  assert.equal(r.status, 0, r.out.slice(-600));
  for (const it of baseItems()) assert.ok(r.out.includes(`LAYER ${it.id} `), `缺少 ${it.id}`);
});

console.log(`\n通过 ${passed} 项，失败 ${failed} 项\n`);
