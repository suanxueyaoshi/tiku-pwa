// 一条命令把能自动查的都查一遍（输出现场打印）
// 用法：node tools/check.mjs   或   npm run check
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { runCheckLatex, formatSummary } from './check-latex.mjs';

const steps = [];
const run = (name, cmd, args = []) => {
  console.log(`\n=== ${name} ===`);
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: false });
  const ok = r.status === 0;
  steps.push({ name, ok, ms: Date.now() - t0 });
  if (!ok) console.log(`✗ ${name} 失败（退出码 ${r.status ?? 'null'}）`);
  return ok;
};

// 纯 Node 语法检查：CI 跑在 ubuntu-latest，那里没有 powershell，别再改回 .ps1
run('语法检查（所有 js，跨平台）', 'node', ['tools/check-syntax.mjs']);
run('结构自检（模块/页面/看板）', 'node', ['tools/selfcheck.mjs']);
run('全库检查（导入 / 调用 / 打包）', 'node', ['tools/audit-all.mjs']);
// 黄金集回归门禁：真卷按形态冻结指标，改解析规则后别的卷子退化就在这里拦下
run('黄金集回归（含留出集）', 'node', ['tools/corpus.mjs', '--all']);
// 四口径内容真值：结构门禁只证明「没漏」，这把尺子量「内容对不对」（题数/字符/公式/整题）。
// CI 基线只跑本地通道（可复现、不依赖网络与 KEY）；效果优先的全通道对照另跑 npm run eval:ai。
// AI 没真跑会明确标「未跑」，绝不编数字。
run('四口径内容真值基线', 'node', ['tools/eval/accuracy.mjs']);

// 所有 test-*.mjs 都正常跑（包括 ⑧ 公式校验的单测）；
// 下面那组「公式全量渲染校验」是扫 fixtures 的静态检查，与单测不是一回事，不冲突。
const tests = readdirSync('tools').filter((f) => /^test-.*\.mjs$/.test(f)).sort();
for (const f of tests) run(`测试 ${f}`, 'node', ['--max-old-space-size=1024', `tools/${f}`]);

// ⑧ 公式全量渲染校验：独立一组，直接调用导出的函数（不依赖浏览器 KaTeX）
//    细节打印在本组，汇总里只占一行；有 error 就让 npm run check 非 0 退出。
console.log('\n=== 公式全量渲染校验 ===');
const latex = runCheckLatex();
console.log(`   ${latex.katex ? 'KaTeX 真渲染：已启用（加载/调用失败自动降级为静态规则）' : '静态规则（本机无可用 KaTeX）'}`);
for (const e of latex.errors) console.log(`   ✗ ${e.file}:${e.line}  ${e.reason}  «${e.snippet}»`);
for (const w of latex.warnings) console.log(`   ! ${w.file}:${w.line}  ${w.reason}  «${w.snippet}»`);

const bad = steps.filter((s) => !s.ok);
console.log('\n──────── 汇总 ────────');
for (const s of steps) console.log(`${s.ok ? '✓' : '✗'} ${s.name}（${(s.ms / 1000).toFixed(1)}s）`);
console.log(`${latex.errors.length ? '✗' : '✓'} 公式全量渲染校验：${formatSummary(latex)}`);
console.log(`\n共 ${steps.length} 项：通过 ${steps.length - bad.length}，失败 ${bad.length}`);
process.exit(bad.length || latex.errors.length ? 1 : 0);