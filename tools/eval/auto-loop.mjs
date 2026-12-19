// 自动诊断闭环：把「实测 → 找问题 → 分类 → 验证修复」这件事自动化。
//
// 设计原则（诚实边界，别把它吹成"AI 自己改代码"）：
//   能做：跑评测、算指标、按签名分类错因、对照已验证模式库自动判定"这个错能不能修"、
//         自动出回归报告、发现新模式时报警。
//   不能做（必须人来判断）：判定一个错是"真识别错"还是"真值/口径问题"、改核心逻辑、
//         补真值标注、决定换引擎。它只会把这些整理成清单递给人，不会自己动手。
//
// 用法：
//   node tools/eval/auto-loop.mjs scan                 # 扫描所有卷子，出诊断报告
//   node tools/eval/auto-loop.mjs scan --json          # 机器可读输出
//   node tools/eval/auto-loop.mjs check 2026           # 检查某卷相对基线有无回退
//   node tools/eval/auto-loop.mjs run 2026             # 真跑 OCR + 打分 + 诊断一条龙
//   node tools/eval/auto-loop.mjs run 2026 --reuse     # 复用已存 OCR，只重算+诊断
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { N, looseHas } from './scoring.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REG = HERE + 'regression/';
const CMD = process.argv[2] || 'scan';
const YEARS = (() => {
  const arg = process.argv[3];
  if (arg && /^20\d{2}$/.test(arg)) return [arg];
  return readdirSync(REG).filter((d) => /^20\d{2}$/.test(d) && existsSync(REG + d + '/result.json')).sort();
})();

// ── 已验证模式库：这些模式曾经被人工确认过，自动诊断可以直接判定并处理 ──
// 每条：id、判据、修法（写给人看的操作指引，或标志性已落地的代码锚点）
const PATTERNS = [
  { id: 'filler-word', label: '虚词差异（为/的/了…）',
    detect: (q) => q.key !== null && q.key < 1 && q.char >= 0.9 && q.hasUnmatchedKeyAfterFiller,
    fix: '已在 run-ocr.mjs 的 looseHas 处理；新虚词请加 FILLER_RE', automated: true },
  { id: 'option-as-image', label: '选项是图片，文本里没有',
    detect: (q) => q.key !== null && q.key < 1 && q.char >= 0.9 && q.optionCount === 0 && q.optionsInTruth > 0,
    fix: '口径问题：真值把选项写进 keys，但识别层把它当图。无需改识别', automated: false },
  { id: 'figure-missing', label: '带图题没抓到配图框',
    detect: (q) => q.expectedFigure && !q.gotFigureBox,
    fix: '检查图注（22题图）与 layout 补框；见 figure-boxes.js', automated: true },
  { id: 'char-low', label: '字符相似低（疑似真识别错或表述差异）',
    detect: (q) => q.char !== null && q.char < 0.9,
    fix: '必须人工看原文：可能是模型真错，也可能是分值前缀/啰嗦表述', automated: false },
  { id: 'cut-miss', label: '题号被漏切',
    detect: (q) => !q.found,
    fix: '检查切题正则与题号格式，属结构性问题', automated: true },
  { id: 'key-low-char-high', label: '关键点低但字符相似高（口径嫌疑）',
    detect: (q) => q.key !== null && q.key < 1 && q.char >= 0.9 && !q.hasUnmatchedKeyAfterFiller && !(q.optionCount === 0 && q.optionsInTruth > 0),
    fix: '人工核对：多半是真值粒度问题，别急着改识别', automated: false },
];

function questionView(t, p) {
  return {
    no: p.no, found: p.found, key: p.key, option: p.option, char: p.char,
    expectedFigure: p.expectedFigure, gotFigureBox: p.gotFigureBox,
    gotStem: p.gotStem || '',
    // 真值里是否声明了选项（optionKeys 与 keys 里以 A/B/C/D 开头的项）
    optionsInTruth: (t.optionKeys?.length || 0) + (t.keys || []).filter((k) => /^[A-Da-d][.、\s]/.test(String(k))).length,
    optionCount: 0, // 由调用方从切题结果补；无切题明细时按 0 处理
    hasUnmatchedKeyAfterFiller: false, // 由调用方补
  };
}

/** 用现有 result 的 per + truth 做诊断（不重新 OCR） */
function diagnoseYear(year) {
  const r = JSON.parse(readFileSync(REG + year + '/result.json', 'utf8'));
  const t = JSON.parse(readFileSync(REG + year + '/truth.json', 'utf8'));
  const tmap = new Map(t.questions.map((q) => [String(q.no), q]));
  const out = [];
  for (const p of r.channels.ocrImages.per) {
    const tq = tmap.get(String(p.no)) || {};
    const q = questionView(tq, p);
    // 判定"虚词容错后是否能救回"：用共享口径重算，不改真值
    if (q.key !== null && q.key < 1 && q.gotStem) {
      const text = N(q.gotStem);
      const keys = (tq.keys || []).map(N).filter(Boolean);
      q.hasUnmatchedKeyAfterFiller = keys.some((k) => !text.includes(k) && looseHas(text, k));
    }
    const hits = PATTERNS.filter((pt) => pt.detect(q)).map((pt) => pt.id);
    if (hits.length) out.push({ no: q.no, hits, q: {
      key: q.key, char: q.char, found: q.found,
      expectedFigure: q.expectedFigure, gotFigureBox: q.gotFigureBox,
      stem: q.gotStem.slice(0, 90),
    } });
  }
  const c = r.channels.ocrImages;
  const m = {
    year, cut: c.cutCount, number: c.numberCoverage, key: c.keyAccuracy,
    option: c.optionAccuracy, char: c.charSimilarity, figure: c.figureQuestionHit,
    questions: r.expectedQuestions, at: r.at, model: r.ocrModel,
  };
  return { m, issues: out };
}

function baselineOf(year) {
  const f = REG + year + '/result.before-fix.json';
  if (!existsSync(f)) return null;
  const c = JSON.parse(readFileSync(f, 'utf8')).channels.ocrImages;
  return { key: c.keyAccuracy, figure: c.figureQuestionHit, option: c.optionAccuracy, char: c.charSimilarity };
}

function reportScan() {
  const all = YEARS.map(diagnoseYear);
  const tally = {};
  for (const { issues } of all) for (const it of issues) for (const h of it.hits) tally[h] = (tally[h] || 0) + 1;
  const totalQ = all.reduce((s, x) => s + x.m.questions, 0);
  const autoFixable = (tally['filler-word'] || 0) + (tally['figure-missing'] || 0) + (tally['cut-miss'] || 0);
  const needHuman = (tally['char-low'] || 0) + (tally['option-as-image'] || 0) + (tally['key-low-char-high'] || 0);

  const lines = [];
  lines.push('提库 · 自动诊断闭环扫描报告');
  lines.push('='.repeat(52));
  lines.push(`扫描卷子 ${all.length} 套 / 共 ${totalQ} 题 / 时间 ${new Date().toISOString()}`);
  lines.push('');
  lines.push('卷子   题数  覆盖   关键点  选项   字符   图框   问题数  基线对比');
  for (const { m } of all) {
    const pct = (v) => v == null ? '  -  ' : (v * 100).toFixed(1) + '%';
    const b = baselineOf(m.year);
    const delta = b ? `关键点${((m.key - b.key) * 100).toFixed(1)}pt 图框${((m.figure - b.figure) * 100).toFixed(1)}pt` : '无基线';
    lines.push(`${m.year}  ${String(m.questions).padStart(3)}  ${pct(m.number).padStart(6)} ${pct(m.key).padStart(7)} ${pct(m.option).padStart(6)} ${pct(m.char).padStart(6)} ${pct(m.figure).padStart(6)}  ${String(all.find(x => x.m.year === m.year).issues.length).padStart(4)}   ${delta}`);
  }
  lines.push('');
  lines.push('错因分类（同一题可命中多类）:');
  for (const pt of PATTERNS) {
    const n = tally[pt.id] || 0;
    lines.push(`  ${pt.automated ? '[自动]' : '[人工]'} ${pt.label}: ${n} 题`);
  }
  lines.push('');
  lines.push(`自动可处理: ${autoFixable} 题 / 需人工判断: ${needHuman} 题 / 共 ${totalQ} 题`);
  lines.push(`识别主线健康度: 题号覆盖 ${(all.reduce((s,x)=>s+x.m.number,0)/all.length*100).toFixed(1)}% , 其余指标见上表`);
  lines.push('');
  lines.push('说明：本工具只做分类与判定，不会自动改代码/改真值。');
  lines.push('要真跑 OCR：node tools/eval/auto-loop.mjs run <年份>');
  lines.push('要出回归检查：node tools/eval/auto-loop.mjs check <年份>');

  const text = lines.join('\n');
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ years: all.map(x => x.m), tally, autoFixable, needHuman, totalQ }, null, 2));
  } else {
    console.log(text);
  }
  mkdirSync(REG + 'auto-reports', { recursive: true });
  writeFileSync(REG + 'auto-reports/latest-scan.txt', text, 'utf8');
  return { all, tally, autoFixable, needHuman, totalQ };
}

function reportCheck(year) {
  const { m, issues } = diagnoseYear(year);
  const b = baselineOf(year);
  const keys = ['number', 'key', 'option', 'char', 'figure'];
  const bad = [];
  if (b) {
    for (const k of ['key', 'option', 'char', 'figure']) {
      if (m[k] != null && b[k] != null && m[k] < b[k] - 0.001) bad.push(`${k} 回退 ${((b[k] - m[k]) * 100).toFixed(1)}pt`);
    }
  }
  console.log(`===== ${year} 回归检查 =====`);
  console.log(bad.length ? '发现回退: ' + bad.join('; ') : '未发现指标回退 (相对 result.before-fix.json)');
  console.log(`问题题数: ${issues.length} / ${m.questions}`);
  for (const it of issues) console.log(`  第${it.no}题 [${it.hits.join(',')}] ${it.q.stem}`);
  process.exitCode = bad.length ? 2 : 0;
}

async function runYear(year) {
  const reuse = process.argv.includes('--reuse');
  const runner = REG + 'run-ocr.mjs';
  const { spawnSync } = await import('node:child_process');
  const args = [runner, year, ...(reuse ? ['--reuse'] : [])];
  const rr = spawnSync(process.execPath, args, { encoding: 'utf8' });
  process.stdout.write(rr.stdout || '');
  if (rr.stderr) process.stderr.write(rr.stderr);
  if (rr.status !== 0) { console.error('评测 runner 失败'); process.exit(rr.status || 1); }
  reportScan();
}

if (CMD === 'scan') reportScan();
else if (CMD === 'check') reportCheck(YEARS[0]);
else if (CMD === 'run') await runYear(YEARS[0]);
else {
  console.error('用法: auto-loop.mjs scan [--json] | check <年份> | run <年份> [--reuse]');
  process.exit(1);
}
