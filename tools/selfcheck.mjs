// 无浏览器自检
//   ① 结构守卫：禁止把"状态属性"当按钮选择器（曾经导致点空白进全屏）
//   ② 30 个模块都能被加载
// 用法：npm run check
// 语法检查用 tools/syntax-check.ps1（本沙箱里 node 不能 spawn node，会 EPERM）
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAll, MODULE_IDS } from '../src/modules/registry.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/* ---------- ① 结构守卫 ---------- */
const STATE_ATTRS = ['data-rail', 'data-width', 'data-immersive', 'data-drawer', 'data-edge'];
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

const violations = [];
for (const file of walk(join(ROOT, 'src'))) {
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const attr of STATE_ATTRS) {
      // 允许 CSS 选择器（.app[...]）与 dataset 赋值；禁止 querySelector('[data-xxx]') 当按钮用
      if (new RegExp(`querySelector(All)?\\(\\s*['"\`]\\[${attr}\\]`).test(line)) {
        violations.push(`${file.replace(ROOT, '')}:${i + 1}  状态属性被当成按钮选择器：[${attr}]`);
      }
    }
  });
}

console.log(`\n① 结构守卫：检查 ${STATE_ATTRS.length} 个状态属性`);
for (const v of violations) console.error(`   ✗ ${v}`);
if (!violations.length) console.log('   ✓ 没有把状态属性当按钮用');

/* ---------- ② 模块加载 ---------- */
const t0 = performance.now();
const { ok, failed } = await loadAll();
const ms = Math.round(performance.now() - t0);

console.log(`\n② 模块注册表：${MODULE_IDS.length} 个`);
console.log(`   加载成功：${ok.length}   失败：${failed.length}   耗时：${ms}ms`);

const byBatch = new Map();
for (const m of ok) {
  if (!byBatch.has(m.batch)) byBatch.set(m.batch, []);
  byBatch.get(m.batch).push(`${m.id}(${m.label})`);
}
for (const b of [...byBatch.keys()].sort((a, b) => a - b)) {
  console.log(`   批 ${b}: ${byBatch.get(b).join('、')}`);
}
for (const f of failed) console.error(`   ✗ ${f.id}: ${f.error}`);


/* ---------- ③ 导入路径守卫（白屏最常见的原因） ---------- */
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';

const badImports = [];
for (const file of walk(join(ROOT, 'src'))) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const target = join(dirname(file), m[1]);
    if (!existsSync(target)) badImports.push(`${file.replace(ROOT, '')} → ${m[1]}`);
  }
}
console.log(`\n③ 导入路径：检查相对引用`);
for (const b of badImports) console.error(`   ✗ 找不到：${b}`);
if (!badImports.length) console.log('   ✓ 全部能解析');
const bad = violations.length + failed.length + badImports.length;
console.log(bad === 0 ? '\n✅ 全部通过\n' : `\n❌ 有 ${bad} 个问题\n`);
process.exit(bad === 0 ? 0 : 1);
