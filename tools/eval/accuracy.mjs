// 四口径对照表运行器：本地通道 vs 纯 AI 通道
// ---------------------------------------------------------------------------
// 取向：题目识别效果优先。产品里全通道按需自动接入，不把「不联网、不花钱」当默认。
// 这里分两种跑法，是工程约束、不是省钱：
//   node tools/eval/accuracy.mjs            CI 基线：只跑本地通道，结果可复现、不依赖网络与 KEY
//   node tools/eval/accuracy.mjs --ai       全通道效果对照：连本机代理，把 AI 那一行真跑出来
//   node tools/eval/accuracy.mjs --json     机器可读输出，供 check 断言
//
// 诚实铁律（比分数更重要）：
//   · AI 通道只有在**真的拿到模型返回**时才填数字；连不上/没配/Word 无页面图，
//     一律写「未跑（原因）」，绝不返回 0 或编一个看起来合理的值。
//   · 真值缺的字段不进分母（原卷版没答案就不算答案口径）。
//   · 不改产品代码、不写题库、不碰草稿。
// ---------------------------------------------------------------------------
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { parseDocx } from '../../src/modules/parser/index.js';
import { parsePdf } from '../../src/modules/parser/pdf.js';
import { splitPaper, splitAnswerKey } from '../../src/modules/importer/index.js';
import { RULES_VERSION, pipelineManifest } from '../../src/modules/parser/thresholds.js';
import { BUILD } from '../../src/build-info.js';
import { scorePaper, METRICS, METRIC_LABEL, cell } from './measure.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TRUTH_DIR = join(ROOT, 'tools', 'eval', 'truth');

/** 本地通道：真跑解析层，把题目取出来，答案并进题目。 */
export async function localQuestions(truth) {
  const file = truth.source.startsWith('/') || /^[A-Za-z]:[\\/]/.test(truth.source)
    ? truth.source : join(ROOT, truth.source);
  if (!existsSync(file)) return { error: `文件不存在：${truth.source}`, list: null };
  const bytes = new Uint8Array(readFileSync(file));
  let parsed = {};
  let text = '';
  if (/\.docx?$/i.test(file)) parsed = await parseDocx(bytes);
  else if (/\.pdf$/i.test(file)) parsed = await parsePdf(bytes);
  else text = Buffer.from(bytes).toString('utf8');
  if (parsed.text != null) text = parsed.text;

  const key = splitAnswerKey(text);
  const sp = splitPaper(key.body);
  const list = sp.questions.map((q) => {
    const ans = key.answers?.[String(q.no ?? '')];
    return {
      no: q.no ?? '',
      stem: String(q.stem ?? ''),
      options: q.options ?? [],
      formulas: [],
      answer: ans?.answer ?? q.answer ?? '',
    };
  });
  return { list, meta: { chars: text.length, formulas: parsed.formulaCount ?? 0, failed: parsed.formulaFailed ?? 0 } };
}

/**
 * 效果优先：CI 里跑的是「可复现的本地基线」，要看全通道真实对照就用 npm run eval:ai。
 * 这是让基线稳定，不是拿省钱当默认——产品里识别效果优先，全通道按需接入。
 * 这里不编数字——任何一步失败都返回 { ran:false, reason, list:null }。
 */
export async function aiQuestions(truth, { enabled = false, endpoint = 'http://127.0.0.1:8787/api/ai/chat' } = {}) {
  if (!enabled) return { ran: false, reason: '未启用全通道评测（效果对照用 npm run eval:ai）', list: null };
  // Word 卷没有页面图，纯 AI「看图识别」这条路对它们根本不成立——不造假凭证
  if (/\.docx?$/i.test(truth.source)) {
    return { ran: false, reason: 'Word 卷没有页面图，纯 AI 看图通道不适用（可另存 PDF）', list: null };
  }
  const file = join(ROOT, truth.source);
  if (!existsSync(file)) return { ran: false, reason: `文件不存在：${truth.source}`, list: null };

  // 先探活：代理没起来就别谈 AI
  try {
    const ctrl = AbortSignal.timeout(4000);
    const probe = await fetch(endpoint.replace(/\/chat$/, '/probe'), { signal: ctrl });
    if (!probe.ok) return { ran: false, reason: `本机 AI 代理返回 HTTP ${probe.status}（没配模型/KEY？）`, list: null };
  } catch {
    return { ran: false, reason: '本机 AI 代理没启动（npm run ai:proxy 后再试）', list: null };
  }

  // 真调用：让模型把文字层重排成结构化题（纯 AI 通道，本地规则只做 JSON 校验）
  const file2 = truth.source.startsWith('/') || /^[A-Za-z]:[\\/]/.test(truth.source)
    ? truth.source : join(ROOT, truth.source);
  const bytes = new Uint8Array(readFileSync(file2));
  let text = '';
  if (/\.pdf$/i.test(file2)) {
    const p = await parsePdf(bytes);
    text = String(p.text ?? '');
  } else text = Buffer.from(bytes).toString('utf8');
  if (!text.trim()) return { ran: false, reason: '这份卷拿不到文字层（扫描件要页面图，本次不造假）', list: null };

  const prompt = `下面是一份试卷的文字层。请只做识别与分段，不要解题。逐题输出 JSON 数组，每题 {no,stem,options,answer}。stem 里的数学公式用 $...$ 包起来。无法确定的字段填空字符串。只输出 JSON。\n\n---\n${text.slice(0, 12000)}`;
  try {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: prompt }], task: 'split' }),
      signal: AbortSignal.timeout(180000),
    });
    if (!r.ok) return { ran: false, reason: `AI 调用 HTTP ${r.status}`, list: null };
    const j = await r.json();
    const raw = String(j?.content ?? '');
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) return { ran: false, reason: '模型返回的不是 JSON 数组，本次不计分', list: null };
    const arr = JSON.parse(m[0]);
    if (!Array.isArray(arr)) return { ran: false, reason: '模型返回结构不对，本次不计分', list: null };
    return {
      ran: true,
      model: j.model || '',
      list: arr.map((q) => ({
        no: q.no ?? '', stem: String(q.stem ?? ''), options: q.options ?? [],
        formulas: [], answer: String(q.answer ?? ''),
      })),
    };
  } catch (e) {
    return { ran: false, reason: `AI 调用失败：${String(e?.message ?? e).slice(0, 80)}`, list: null };
  }
}

export function loadTruth() {
  return readdirSync(TRUTH_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(TRUTH_DIR, f), 'utf8')))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** 跑全部真值，返回对照表数据。 */
export async function runAccuracy({ ai = false } = {}) {
  const truths = loadTruth();
  const rows = [];
  for (const t of truths) {
    const local = await localQuestions(t);
    const aiR = await aiQuestions(t, { enabled: ai });
    const localScore = scorePaper(t, t.questions, local.list);
    const aiScore = scorePaper(t, t.questions, aiR.list);
    rows.push({
      id: t.id,
      shape: t.shape,
      caveat: t.caveat ?? '',
      truthCount: t.questions.length,
      local: { ...localScore, meta: local.meta ?? null, error: local.error ?? null },
      ai: { ...aiScore, ran: aiR.ran, reason: aiR.reason ?? '', model: aiR.model ?? '' },
      per: localScore.per,
    });
  }
  return {
    manifest: { ...pipelineManifest(), buildId: BUILD.id },
    rows,
    ok: rows.length > 0 && rows.every((r) => r.local.ran && !r.local.error),
  };
}

/** 人读的对照表。AI 没跑就明写「未跑（原因）」，不空格、不填 0。 */
export function formatAccuracy(report) {
  const lines = [];
  lines.push(`四口径内容真值对照（规则 ${report.manifest.rulesVersion} · 构建 ${report.manifest.buildId}）`);
  lines.push('口径说明：题数=题号覆盖；字符级=题干逐字命中；公式一字不差=归一后精确相等；整题能用=前三样+答案全过');
  lines.push('');
  const head = ['样本', '题数', '通道', ...METRICS.map((k) => METRIC_LABEL[k])].map((x) => String(x).padEnd(12)).join('');
  lines.push(head);
  lines.push('─'.repeat(head.length));
  for (const r of report.rows) {
    const localCells = METRICS.map((k) => cell(r.local.metrics[k])).map((x) => x.padEnd(12)).join('');
    lines.push(['  ' + r.id, String(r.truthCount), '本地'].map((x) => String(x).padEnd(12)).join('') + localCells);
    if (r.ai.ran) {
      const aiCells = METRICS.map((k) => cell(r.ai.metrics[k])).map((x) => x.padEnd(12)).join('');
      lines.push(['', '', 'AI' + (r.ai.model ? '(' + r.ai.model + ')' : '')].map((x) => String(x).padEnd(12)).join('') + aiCells);
    } else {
      lines.push(`             AI  未跑（${r.ai.reason}）`);
    }
  }
  lines.push('');
  const anyAi = report.rows.some((r) => r.ai.ran);
  if (!anyAi) {
    lines.push('注：本次 AI 通道全程未跑，对照表只有本地基线。AI 数字只有在真调用后才会出现——不给「看起来合理」的假分数。');
  }
  for (const r of report.rows) {
    const bad = r.per.filter((p) => !p.usable && p.found);
    if (bad.length) {
      lines.push(`· ${r.id} 不可直接用的题：${bad.map((p) => `${p.no}(${p.issues.join('、')})`).join('；')}`);
    }
    if (r.caveat) lines.push(`  边界：${r.caveat}`);
  }
  return lines.join('\n');
}

async function main() {
  const argv = process.argv.slice(2);
  const report = await runAccuracy({ ai: argv.includes('--ai') });
  if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(formatAccuracy(report));
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
