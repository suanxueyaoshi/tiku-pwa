// 黄金集回归门禁（方案第 1 层，2026-11-22）
// ---------------------------------------------------------------------------
// 为什么需要它：改解析规则时过去只能拿手边一两份卷子试，没法回答
//   「改完之后别的卷子有没有退化」。这里把真卷按形态收成黄金集，
//   每次改规则都跑一遍，关键指标跟冻结的 expect 比，掉点就拦。
//
// 判据分两类：
//   ① 硬指标：题数 / 去重数 / 答案数 / 公式数 / 解出数 / EQ域数 / 失败数 / 图 / 表
//      —— 任何一个和 expect 不一致就算这条样本失败（方案里「掉点就阻塞」）。
//   ② 软指标：chars 只记进 diff，不作为失败判据（空白归一化会让字符数小幅浮动，
//      拿它当门禁会误伤）。includes / excludes 是文本断言，必须满足。
//
// 留出集（split=holdout）默认**不参与调参时的迭代**：
//   npm run corpus              只跑 dev，用来改规则
//   npm run corpus -- --holdout 连留出集一起跑，验收用
//   npm run corpus -- --all     全跑（CI / check 用这个）
// ---------------------------------------------------------------------------
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, relative } from 'node:path';
import { parseDocx } from '../src/modules/parser/index.js';
import { parsePdf } from '../src/modules/parser/pdf.js';
import { splitPaper, splitAnswerKey, dedupeDrafts } from '../src/modules/importer/index.js';
import { RULES_VERSION, SAMPLESET_VERSION, pipelineManifest } from '../src/modules/parser/thresholds.js';
import { BUILD } from '../src/build-info.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = join(ROOT, 'tools', 'samples', 'manifest.json');
const SNAPSHOT = join(ROOT, 'tools', 'samples', 'snapshot.json');

/** 这些指标必须和 expect 完全一致，否则判失败。chars 故意不在里面。 */
export const HARD_METRICS = [
  'questions', 'unique', 'answers', 'formulas', 'decoded', 'eqFields', 'failed', 'images', 'tables',
];
export const METRIC_KEYS = ['chars', ...HARD_METRICS];

export function loadManifest(path = MANIFEST) {
  const m = JSON.parse(readFileSync(path, 'utf8'));
  if (!m || !Array.isArray(m.samples)) throw new Error('黄金集清单格式不对：缺 samples 数组');
  if (Number(m.version) !== SAMPLESET_VERSION) {
    throw new Error(`黄金集 schema 版本 ${m.version} 与代码里的 ${SAMPLESET_VERSION} 不一致`);
  }
  const ids = new Set();
  for (const s of m.samples) {
    if (!s.id || ids.has(s.id)) throw new Error(`样本 id 缺失或重复：${s.id}`);
    ids.add(s.id);
    if (!['dev', 'holdout'].includes(s.split)) throw new Error(`样本 ${s.id} 的 split 只能是 dev/holdout`);
    if (!['docx', 'pdf', 'txt'].includes(s.kind)) throw new Error(`样本 ${s.id} 的 kind 不支持：${s.kind}`);
  }
  return m;
}

export function loadExpect(id, base = join(ROOT, 'tools', 'samples', 'expect')) {
  const p = join(base, `${id}.json`);
  if (!existsSync(p)) throw new Error(`样本 ${id} 缺 expect.json（${relative(ROOT, p)}）`);
  const e = JSON.parse(readFileSync(p, 'utf8'));
  if (!e?.metrics) throw new Error(`样本 ${id} 的 expect.json 缺 metrics`);
  return e;
}

/** 解析一条样本，只走纯解析层，不碰数据库、不写题库。 */
export async function collectMetrics(sample) {
  const file = sample.file.startsWith('/') || /^[A-Za-z]:[\\/]/.test(sample.file)
    ? sample.file
    : join(ROOT, sample.file);
  if (!existsSync(file)) {
    const err = new Error(`文件不存在：${sample.file}`);
    err.code = 'E_SAMPLE_MISSING';
    throw err;
  }
  const bytes = new Uint8Array(readFileSync(file));
  let text;
  let parsed = {};
  if (sample.kind === 'docx') parsed = await parseDocx(bytes);
  else if (sample.kind === 'pdf') parsed = await parsePdf(bytes);
  else text = bytes && Buffer.from(bytes).toString('utf8');
  if (parsed.text != null) text = parsed.text;

  const key = splitAnswerKey(text);
  const sp = splitPaper(key.body, sample.subject ? { subject: sample.subject } : {});
  const unique = dedupeDrafts(sp.questions);
  return {
    chars: String(text ?? '').length,
    questions: sp.questions.length,
    unique: unique.length,
    answers: Object.keys(key.answers).length,
    formulas: Number(parsed.formulaCount ?? 0),
    decoded: Number(parsed.formulaDecoded ?? 0),
    eqFields: Number(parsed.eqFields ?? 0),
    failed: Number(parsed.formulaFailed ?? 0),
    images: parsed.images?.length ?? 0,
    tables: parsed.tables?.length ?? 0,
    _text: String(text ?? ''),
  };
}

/** 拿实测指标跟 expect 比。返回 { ok, drops, textMiss, drift } */
export function compareMetrics(actual, expect) {
  const drops = [];
  for (const k of HARD_METRICS) {
    const want = expect.metrics?.[k];
    if (want == null) continue;                       // expect 没写这一项就不判
    if (Number(actual[k]) !== Number(want)) drops.push({ key: k, want: Number(want), got: Number(actual[k]) });
  }
  const textMiss = [];
  for (const s of expect.includes ?? []) {
    if (!actual._text.includes(s)) textMiss.push({ kind: 'includes', value: s });
  }
  for (const s of expect.excludes ?? []) {
    if (actual._text.includes(s)) textMiss.push({ kind: 'excludes', value: s });
  }
  const drift = {
    chars: { want: expect.metrics?.chars ?? null, got: Number(actual.chars) },
  };
  return { ok: drops.length === 0 && textMiss.length === 0, drops, textMiss, drift };
}

export function publicMetrics(m) {
  const out = {};
  for (const k of METRIC_KEYS) out[k] = Number(m[k] ?? 0);
  return out;
}

export function runCorpus({ split = 'all', root = ROOT } = {}) {
  const manifest = loadManifest(join(root, 'tools', 'samples', 'manifest.json'));
  const snapshotPath = join(root, 'tools', 'samples', 'snapshot.json');
  const prev = existsSync(snapshotPath) ? JSON.parse(readFileSync(snapshotPath, 'utf8')) : {};
  const picked = manifest.samples.filter((s) => split === 'all' || s.split === split);
  const results = [];
  const pipeline = { ...pipelineManifest(), buildId: BUILD.id };
  // 规则版本变了就必须先 npm run corpus -- --update 更新快照版本，
  // 否则争议题还挂着上一次的阈值，原样重跑会得出不一样的结论。
  const rulesChanged = Boolean(prev.manifest?.rulesVersion && prev.manifest.rulesVersion !== RULES_VERSION);
  return (async () => {
    for (const s of picked) {
      const base = { id: s.id, shape: s.shape, split: s.split, label: s.label };
      try {
        const expect = loadExpect(s.id, join(root, 'tools', 'samples', 'expect'));
        const m = await collectMetrics(s);
        const cmp = compareMetrics(m, expect);
        const before = prev.samples?.[s.id] ?? null;
        const after = publicMetrics(m);
        const diff = {};
        if (before) {
          for (const k of METRIC_KEYS) {
            if (Number(before[k]) !== Number(after[k])) diff[k] = { from: Number(before[k]), to: Number(after[k]) };
          }
        }
        results.push({ ...base, status: cmp.ok ? 'pass' : 'fail', metrics: after, drops: cmp.drops, textMiss: cmp.textMiss, drift: cmp.drift, diff, boundary: s.boundary ?? '' });
      } catch (err) {
        const skip = err.code === 'E_SAMPLE_MISSING' && s.external;
        results.push({ ...base, status: skip ? 'skip' : 'fail', error: err.message, boundary: s.boundary ?? '' });
      }
    }
    return {
      split,
      results,
      manifest: pipeline,
      rulesChanged,
      passed: results.filter((r) => r.status === 'pass').length,
      failed: results.filter((r) => r.status === 'fail').length,
      skipped: results.filter((r) => r.status === 'skip').length,
      ok: results.filter((r) => r.status === 'fail').length === 0
        && !rulesChanged
        && results.some((r) => r.status === 'pass'),
    };
  })();
}

export function formatReport(report) {
  const lines = [];
  lines.push(`黄金集回归（${report.split === 'all' ? '全量' : report.split === 'holdout' ? '含留出集' : '调参集'}）：通过 ${report.passed} · 失败 ${report.failed} · 跳过 ${report.skipped}`);
  if (report.manifest) {
    lines.push(`版本 manifest：规则 ${report.manifest.rulesVersion} · 样本集 v${report.manifest.sampleSetVersion} · 构建 ${report.manifest.buildId}`);
  }
  if (report.rulesChanged) {
    lines.push('✗ 规则版本已变但快照还挂着旧版本：先跑 npm run corpus -- --update 再发布（争议题要能按当时配置复现）');
  }
  const byShape = new Map();
  for (const r of report.results) {
    if (!byShape.has(r.shape)) byShape.set(r.shape, { pass: 0, fail: 0, skip: 0 });
    byShape.get(r.shape)[r.status]++;
  }
  lines.push('形态覆盖：' + [...byShape.entries()].map(([k, v]) => `${k} ${v.pass}✓${v.fail ? ` ${v.fail}✗` : ''}${v.skip ? ` ${v.skip}略` : ''}`).join(' | '));
  for (const r of report.results) {
    if (r.status === 'pass') {
      const d = Object.keys(r.diff ?? {}).length
        ? `  与上次的差异：${Object.entries(r.diff).map(([k, v]) => `${k} ${v.from}→${v.to}`).join('，')}` : '';
      lines.push(`✓ ${r.id}（${r.split}）题 ${r.metrics.questions} · 答案 ${r.metrics.answers} · 公式 ${r.metrics.formulas} · 解出 ${r.metrics.decoded}${d}`);
      continue;
    }
    if (r.status === 'skip') { lines.push(`- ${r.id} 跳过：${r.error}`); continue; }
    lines.push(`✗ ${r.id}（${r.split}）${r.error ?? ''}`);
    for (const x of r.drops ?? []) lines.push(`    ${x.key}：期望 ${x.want}，实测 ${x.got}`);
    for (const x of r.textMiss ?? []) lines.push(`    文本断言 ${x.kind} 未满足：${JSON.stringify(x.value)}`);
    if (r.boundary) lines.push(`    已知边界：${r.boundary}`);
  }
  if (!report.results.some((r) => r.status === 'pass')) lines.push('✗ 没有任何样本真正跑过（外层样本缺失也会失败），拒绝给出「全绿」假象');
  return lines.join('\n');
}

function updateSnapshot(report) {
  const path = SNAPSHOT;
  let prev = {};
  if (existsSync(path)) prev = JSON.parse(readFileSync(path, 'utf8'));
  const samples = { ...(prev.samples ?? {}) };
  for (const r of report.results) {
    if (r.status === 'pass') samples[r.id] = { ...r.metrics, at: Date.now() };
  }
  writeFileSync(path, JSON.stringify({
    version: SAMPLESET_VERSION,
    updatedAt: new Date().toISOString(),
    manifest: { ...pipelineManifest(), buildId: BUILD.id },
    samples,
  }, null, 2) + '\n', 'utf8');
}

async function main() {
  const argv = process.argv.slice(2);
  const split = argv.includes('--all') ? 'all' : argv.includes('--holdout') ? 'holdout' : 'dev';
  const report = await runCorpus({ split });
  console.log(formatReport(report));
  if (argv.includes('--update')) updateSnapshot(report);
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
