// 冒烟测试：把每个页面、每个模块都真 import 一遍。
// 目的：语法检查（node --check）过不了 ESM 的真问题——比如导出名写错、循环依赖、
// import 路径大小写不对——这些在浏览器里就是"启动失败"，但 check 里看不出来。
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

let passed = 0;
let failed = 0;
const fails = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

// 浏览器专属模块：Node 里没有 document/window，import 阶段一般没事，
// 但如果它在模块顶层就摸 DOM，就会炸——这本身也是一种 bug，所以照样测。
globalThis.document = globalThis.document ?? undefined;

const files = [...walk('src/screens'), ...walk('src/modules'), ...walk('src/ui')]
  .map((p) => p.replace(/\\/g, '/'));

console.log('\n模块导入冒烟测试\n');

for (const f of files) {
  try {
    await import(`../${f}`);
    passed++;
  } catch (e) {
    failed++;
    fails.push(`${f}：${e.message}`);
  }
}

// 页面的 meta 必须有 id / title（菜单靠它）。只管 screens/xxx.js 这一层，
// screens/bank/views.js 这类是"零件"，没有 meta 是正常的。
const screenFiles = walk('src/screens')
  .map((p) => p.replace(/\\/g, '/'))
  .filter((p) => /^src\/screens\/[^/]+\.js$/.test(p));
for (const f of screenFiles) {
  try {
    const m = await import(`../${f}`);
    if (!m.meta?.id || !m.meta?.title) throw new Error('缺 meta.id 或 meta.title');
    if (typeof m.render !== 'function') throw new Error('缺 render()');
    passed++;
  } catch (e) {
    failed++;
    fails.push(`${f}：${e.message}`);
  }
}

if (fails.length) {
  console.error(`  ✗ ${failed} 个文件有问题：`);
  for (const x of fails.slice(0, 20)) console.error('    - ' + x);
  process.exitCode = 1;
} else {
  console.log(`  ✓ ${passed} 个文件都能正常 import，页面都有 meta 和 render`);
}

console.log(`\n通过 ${passed} 项\n`);
