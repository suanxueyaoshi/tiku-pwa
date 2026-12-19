// 错例包 → 回归用例 + 改法记忆候选。
// ---------------------------------------------------------------------------
// feedback-pack.js 第 2 行注释承诺「供 tools/eval/feedback-import 转成候选集」，
// 但这个文件以前不存在：老师导出的错例包没人接收，等于白攒。这里把闭环合上。
//
// 只在本机读一个 JSON 文件，不上传、不改题库、不写真值；
// 产出的 cases 供发版前人工/脚本回归，memory 供人看「攒出了哪些改法」。
// ---------------------------------------------------------------------------
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMemory, MIN_HITS } from '../../src/modules/proof/correction-map.js';

export const REGRESSION_FORMAT = 'tiku-feedback-regression-v1';

/** 错例包 → 回归用例（逐条改动，保留改前改后，便于人工判定） */
export function casesFromPack(pack = {}) {
  const cases = [];
  for (const c of Array.isArray(pack.cases) ? pack.cases : []) {
    const logs = Array.isArray(c.changeLog) ? c.changeLog
      : Array.isArray(c.change_log) ? c.change_log : [];
    for (const e of logs) {
      cases.push({
        id: `${String(c.id ?? 'case')}:${String(e.field ?? '')}:${cases.length}`,
        no: String(c.no ?? ''),
        sourceFile: String(c.sourceFile ?? ''),
        page: Number(c.page ?? 0) || null,
        field: String(e.field ?? ''),
        before: e.before ?? e.from ?? '',
        after: e.after ?? e.to ?? '',
        reason: String(e.reason ?? ''),
      });
    }
  }
  return cases;
}

/**
 * 把错例包转成可跑的回归数据。
 * @returns {{format, importedAt, sourceFormat, caseCount, cases, memory}}
 */
export function packToRegression(pack = {}, { minHits = MIN_HITS, now = Date.now() } = {}) {
  const cases = casesFromPack(pack);
  const memory = buildMemory(Array.isArray(pack.cases) ? pack.cases : [], { minHits, now });
  return {
    format: REGRESSION_FORMAT,
    importedAt: new Date(now).toISOString(),
    sourceFormat: String(pack.format ?? ''),
    sourceExportedAt: String(pack.exportedAt ?? ''),
    caseCount: cases.length,
    cases,
    memory,
  };
}

export function formatSummary(report = {}) {
  const mem = report.memory ?? {};
  const rules = Array.isArray(mem.rules) ? mem.rules : [];
  const lines = [
    `错例包回归转换：${report.caseCount ?? 0} 条改动 → ${rules.length} 条改法记忆（同一处至少 ${mem.minHits ?? MIN_HITS} 次才记）`,
    `来源格式：${report.sourceFormat || '未知'} · 导出时间：${report.sourceExportedAt || '未知'}`,
  ];
  if (!rules.length) {
    lines.push('没有攒够改法：要么错例太少，要么改的是公式/图片（这类不进确定性规则）。');
  } else {
    for (const r of rules) {
      lines.push(`· [${r.field}] ${r.from} → ${r.to}（${r.hits} 次，来源 ${r.sources.map((s) => s.no || '?').join('/') || '?'}）`);
    }
  }
  lines.push('这些只是候选规则；应用时只给建议，老师点采用才写草稿，仍要逐题确认才入库。');
  return lines.join('\n');
}

function main() {
  const argv = process.argv.slice(2);
  const inIdx = argv.indexOf('--in');
  const outIdx = argv.indexOf('--out');
  if (inIdx < 0 || !argv[inIdx + 1]) {
    console.error('用法：node tools/eval/feedback-import.mjs --in <错例包.json> [--out <回归用例.json>] [--json]');
    process.exit(2);
  }
  const file = resolve(argv[inIdx + 1]);
  let pack;
  try {
    pack = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`读错例包失败：${String(e?.message ?? e)}`);
    process.exit(1);
  }
  if (!/^tiku-feedback-v/.test(String(pack.format ?? ''))) {
    console.error(`不是本校对的错例包（format=${String(pack.format ?? '')}），不转换`);
    process.exit(1);
  }
  const report = packToRegression(pack);
  if (outIdx >= 0 && argv[outIdx + 1]) {
    const out = resolve(argv[outIdx + 1]);
    writeFileSync(out, JSON.stringify(report, null, 2));
    console.log(`已写出：${out}`);
  }
  console.log(argv.includes('--json') ? JSON.stringify(report, null, 2) : formatSummary(report));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
