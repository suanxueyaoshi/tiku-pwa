// 识别层一期验收工具：对两份引擎的真实整页输出做三闸打分 + 双引擎仲裁。
// 纯离线、零花费：直接吃 tools/_tmp_ocr/pages-out/*.txt、PP公式测试/*.txt 这类已有产物。
//
// 用法：
//   node tools/eval-ocr-engines.mjs <文本文件或目录>                 单引擎质量报告
//   node tools/eval-ocr-engines.mjs <云端目录> <本地目录>             双引擎逐页仲裁
//   node tools/eval-ocr-engines.mjs <A> <B> --json out/eval.json      同时落盘 JSON
//
// 真正调模型的评测已有 ocr-cloud-eval.mjs / benchmark-recognition.mjs，
// 它们的输出目录直接喂给本脚本即可，不重复造模型调用。
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { engineQuality, arbitrate } from '../src/modules/importer/recognize.js';

const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
const jsonPath = jsonAt >= 0 ? args[jsonAt + 1] : '';
const paths = args.filter((x, i) => x !== '--json' && (jsonAt < 0 || i !== jsonAt + 1) && !x.startsWith('--'));

function collect(p) {
  const st = statSync(p);
  if (st.isFile()) return { [basename(p)]: readFileSync(p, 'utf8') };
  const out = {};
  for (const name of readdirSync(p)) {
    if (!/\.(txt|md)$/i.test(name)) continue;
    const full = join(p, name);
    if (statSync(full).isFile()) out[name] = readFileSync(full, 'utf8');
  }
  return out;
}

function scoreAll(map) {
  const rows = [];
  for (const [name, text] of Object.entries(map)) {
    const q = engineQuality(text);
    rows.push({
      file: name, score: q.score, level: q.level,
      chars: q.split ? String(text).replace(/\s+/g, '').length : 0,
      sourceNos: q.split.sourceNos, questions: q.split.count,
      placeholders: q.split.placeholders, latex: `${q.latex.total - q.latex.bad}/${q.latex.total}`,
      reasons: q.reasons,
    });
  }
  return rows.sort((a, b) => a.file.localeCompare(b.file, 'zh'));
}

if (!paths.length) {
  console.error('用法：node tools/eval-ocr-engines.mjs <文件或目录> [另一份文件或目录] [--json 输出路径]');
  process.exit(2);
}

const A = scoreAll(collect(paths[0]));
const B = paths[1] ? scoreAll(collect(paths[1])) : [];
const byName = new Map(B.map((r) => [r.file, r]));
const decisions = [];
for (const a of A) {
  const b = byName.get(a.file);
  const candidates = [{ engine: 'A', text: a.file, score: a.score }];
  if (b) candidates.push({ engine: 'B', text: b.file, score: b.score });
  const r = arbitrate(candidates);
  decisions.push({
    file: a.file, a: a.score, b: b?.score ?? null,
    winner: r.winner?.engine ?? '-', tied: r.alternatives.length > 0,
    lowQuality: r.lowQuality, reason: r.reason,
  });
}

const avg = (list) => list.length ? Math.round(list.reduce((s, x) => s + x.score, 0) / list.length * 10) / 10 : 0;
const report = {
  generatedAt: new Date().toISOString(),
  engines: paths.length > 1 ? ['A', 'B'] : ['A'],
  summary: {
    pages: A.length, avgA: avg(A), avgB: avg(B),
    lowQualityA: A.filter((x) => x.score < 45).length,
    tiedPages: decisions.filter((x) => x.tied).length,
  },
  engineA: A,
  ...(B.length ? { engineB: B } : {}),
  decisions,
};

console.log(`\n识别层三闸评测：${A.length} 页，A 平均 ${report.summary.avgA} 分` + (B.length ? `，B 平均 ${report.summary.avgB} 分` : ''));
console.log(`低质量页(<45)：${report.summary.lowQualityA}；双引擎接近并列：${report.summary.tiedPages}\n`);
for (const d of decisions.slice(0, 30)) {
  console.log(`  ${d.file.padEnd(24)} A=${String(d.a).padStart(3)} ${d.b === null ? '' : `B=${String(d.b).padStart(3)} `}→ ${d.winner}${d.tied ? ' (并列)' : ''}${d.lowQuality ? ' ⚠ 低分' : ''}`);
}
if (A.length > 30) console.log(`  … 其余 ${A.length - 30} 页见 JSON`);
if (jsonPath) {
  mkdirSync(dirname(jsonPath), { recursive: true });
  writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  console.log(`\n已写入 ${jsonPath}`);
}
console.log('');
