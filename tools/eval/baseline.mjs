// 录入准确率基线（第 0 步）：把两种口径分开摆，不混成一个数字。
// ---------------------------------------------------------------------------
// A. 当前可复现基线：真跑 tools/eval/accuracy.mjs 的本地通道真值（Word 卷），
//    每次都能重跑，数字跟着代码变。
// B. 真卷 OCR 快照：2026-11-27 对 2021/2022/2026 三套 PDF 页面图跑过的结果，
//    这里只读已存结果，不重跑、不联网、不花钱；日期写清楚，绝不冒充本次实测。
//
// 用法：node tools/eval/baseline.mjs [--json] [--out <报告.md>]
// ---------------------------------------------------------------------------
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAccuracy, formatAccuracy } from './accuracy.mjs';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const YEARS = ['2021', '2022', '2026'];

/** 读历史快照；文件不存在时明确返回 null，不编数 */
export function readSnapshots() {
  const out = [];
  for (const year of YEARS) {
    const p = resolve(ROOT, 'tools/eval/regression', year, 'result.json');
    let j;
    try { j = JSON.parse(readFileSync(p, 'utf8')); } catch { continue; }
    const ch = j.channels?.ocrImages ?? j.channels?.ocr ?? {};
    const per = Array.isArray(ch.per) ? ch.per : [];
    // 机器近似口径：题在、关键点全中、有选项的题选项也全中。
    // 这不是人工逐题判定，别拿它冒充「可直接入库」的真数。
    const allKey = per.filter((x) => x?.found && (x.key ?? 0) === 1).length;
    const approxUsable = per.filter((x) => x?.found && (x.key ?? 0) === 1
      && (x.option == null || x.option === 1)).length;
    out.push({
      year,
      at: j.at ?? null,
      ocrModel: j.ocrModel ?? null,
      expected: j.expectedQuestions ?? null,
      cut: ch.cutCount ?? null,
      numberCoverage: ch.numberCoverage ?? null,
      keyAccuracy: ch.keyAccuracy ?? null,
      optionAccuracy: ch.optionAccuracy ?? null,
      charSimilarity: ch.charSimilarity ?? null,
      figureQuestionHit: ch.figureQuestionHit ?? null,
      allKeyCount: allKey,
      approxUsableCount: approxUsable,
      caveat: '2026-11-27 历史快照，本次未重跑；机器近似口径不是人工逐题判定',
    });
  }
  return out;
}

export function formatBaseline(report, snapshots) {
  const lines = [
    '# 题目录入准确率基线（第 0 步）',
    '',
    '## A. 当前可复现基线（本次真跑本地通道）',
    '',
    formatAccuracy(report),
    '',
    '## B. 真卷 OCR 历史快照（2026-11-27 跑过，本次未重跑）',
    '',
    '| 年份 | 题数 | 切出 | 题号覆盖 | 关键点 | 选项 | 字符相似 | 配图题 | 关键点全中题数 | 近似可用题数 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  const pct = (v) => (typeof v === 'number' ? `${(v * 100).toFixed(1)}%` : '未跑');
  for (const s of snapshots) {
    lines.push(`| ${s.year} | ${s.expected ?? '?'} | ${s.cut ?? '?'} | ${pct(s.numberCoverage)} | ${pct(s.keyAccuracy)} | ${pct(s.optionAccuracy)} | ${pct(s.charSimilarity)} | ${pct(s.figureQuestionHit)} | ${s.allKeyCount}/${s.expected ?? '?'} | ${s.approxUsableCount}/${s.expected ?? '?'} |`);
  }
  lines.push('');
  lines.push('口径警告：B 表是**旧结果**，日期写在上面；「近似可用」只按关键点/选项全中机器判定，');
  lines.push('不等于人工逐题核对的「整题可直接入库」。人工口径见独立实测报告：2021 卷 21/30（70%）、');
  lines.push('配图 6/8；错误集中在数字符号（log₈a、O→0、π/3 丢分母）。');
  lines.push('');
  lines.push('后续任何提准改动，都要先重跑 A 表对照；B 表只作参考，不能当改动后的成绩。');
  return lines.join('\n');
}

async function main() {
  const argv = process.argv.slice(2);
  const report = await runAccuracy({ ai: false });
  const snapshots = readSnapshots();
  const outIdx = argv.indexOf('--out');
  if (outIdx >= 0 && argv[outIdx + 1]) {
    const out = resolve(argv[outIdx + 1]);
    writeFileSync(out, formatBaseline(report, snapshots));
    console.log(`已写出：${out}`);
  }
  console.log(argv.includes('--json')
    ? JSON.stringify({ report, snapshots }, null, 2)
    : formatBaseline(report, snapshots));
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
