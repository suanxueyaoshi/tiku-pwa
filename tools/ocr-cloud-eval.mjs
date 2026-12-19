#!/usr/bin/env node
// 云端 OCR 评测：真实试卷页 → 云端大模型识别 → 现有切题管线/公式质量闸 → 实测报告
//
// 用法：
//   node tools/ocr-cloud-eval.mjs <图片或PDF...> [选项]
// 选项：
//   --subject math|english|chinese|auto   切题学科（默认 auto）
//   --key sk-xxx                          API Key（默认读环境变量 OCR_API_KEY）
//   --base https://...                    OpenAI 兼容地址（默认 OCR_BASE_URL 或智谱）
//   --model glm-ocr                       模型名（默认 OCR_MODEL 或 glm-ocr）
//   --dpi 150                             PDF 栅格化分辨率
//   --max-pages N                         每个 PDF 只测前 N 页（默认全部）
//   --timeout 120000                      每页超时毫秒
//
// 输出（tools/_tmp_ocr/）：
//   eval-report.json   汇总（每页耗时/字数/题数/公式通过率/估算成本）
//   pages-out/*.txt    每页原始识别文本（可直接当 fixture 复用）
//
// 说明：
//   - 模型名含 glm-ocr 时走专用端点 /layout_parsing（file=data URL，返回 md_results）；
//     其它模型走「整页转写、公式用 $...$」提示词（与前端 ai.ocrPage 一致）。
//   - 成本按官方刊例价估算（元/百万 token），仅输入+输出 token 计。

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { basename, join, resolve, extname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { splitPaper } from '../src/modules/importer/index.js';
import { assessLatex } from '../src/modules/render/normalize.js';
// 2026-11-14：评测必须走产品同一套清洗。此前本脚本自带一份简化 cleanMd
// （缺「卷一」侧栏过滤与题号粘连修复），导致 11-9 报告里 p01 被记成 0 题，
// 而用产品 cleanMd 实跑是 25 题 —— 结论完全相反。两份逻辑不许再分叉。
import { cleanMd } from '../src/modules/ai/index.js';

const OUT_DIR = resolve('tools/_tmp_ocr');
const PAGES_DIR = join(OUT_DIR, 'pages');
const TEXT_DIR = join(OUT_DIR, 'pages-out');

// 官方刊例价（元/百万 token：输入, 输出）；未收录的模型标 null = 不估算
const PRICE = {
  'glm-ocr': [0.2, 0.2],
  'glm-4.6v-flash': [0, 0],
  'glm-4.1v-thinking-flash': [0, 0],
  'glm-4v-flash': [0, 0],
  'deepseek-flash': [1.07, 4.3],
  'deepseek-chat': [1.07, 4.3],
};

function parseArgs(argv) {
  const inputs = [];
  const opt = { subject: 'auto', dpi: 150, maxPages: Infinity, timeout: 120000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--subject') opt.subject = argv[++i];
    else if (a === '--key') opt.key = argv[++i];
    else if (a === '--base') opt.base = argv[++i];
    else if (a === '--model') opt.model = argv[++i];
    else if (a === '--dpi') opt.dpi = Number(argv[++i]) || 150;
    else if (a === '--max-pages') opt.maxPages = Number(argv[++i]) || Infinity;
    else if (a === '--timeout') opt.timeout = Number(argv[++i]) || 120000;
    else if (!a.startsWith('--')) inputs.push(resolve(a));
  }
  return { inputs, opt };
}

// PDF → PNG（优先 py -3，Windows 上 python313 无 fitz 而 py 启动器有）
const RASTERIZE_PY = [
  'import sys, os, pymupdf',
  'doc = pymupdf.open(sys.argv[1])',
  'os.makedirs(sys.argv[2], exist_ok=True)',
  'n = min(len(doc), int(sys.argv[3]))',
  'for i in range(n):',
  '    pix = doc[i].get_pixmap(dpi=int(sys.argv[4]))',
  '    pix.save(os.path.join(sys.argv[2], "p%02d.png" % (i + 1)))',
  'print("rasterized", n, "pages")',
].join('\n');

function rasterizePdf(pdf, outDir, maxPages, dpi) {
  for (const exe of ['py', '-3', 'python']) {
    const args = exe === 'py' ? ['-3', '-c', RASTERIZE_PY, pdf, outDir, String(maxPages), String(dpi)] : ['-c', RASTERIZE_PY, pdf, outDir, String(maxPages), String(dpi)];
    const r = spawnSync(exe, args, { encoding: 'utf8' });
    if (r.status === 0) return true;
    if (r.error && r.error.code !== 'ENOENT') console.error(`[rasterize] ${exe}: ${r.stderr || r.error.message}`);
  }
  return false;
}

function promptFor(model) {
  if (/glm-ocr|glmocr/i.test(model)) return 'OCR:';
  return '请把这张试卷页上的全部文字按顺序读出来，数学公式用 LaTeX 并用 $ 包起来。不要解释。';
}

async function cloudOcr(dataUrl, { base, key, model, timeout }) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    // GLM-OCR 走专用端点 /layout_parsing（2026-11 实测：chat/completions 会 400）；
    // file 传 data URL（裸 base64 会被拒），返回 md_results 为整页 Markdown，
    // 还带 ![](page=N,bbox=…) 图片占位（可对接题库图片挂载）与 usage 计费信息。
    if (/glm-ocr|glmocr/i.test(model)) {
      const r = await fetch(base.replace(/\/$/, '') + '/layout_parsing', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, file: dataUrl }),
        signal: ctrl.signal,
      });
      const data = await r.json().catch(() => ({}));
      const ms = Date.now() - t0;
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${data.error?.message || JSON.stringify(data).slice(0, 200)}`);
      const text = Array.isArray(data.md_results) ? data.md_results.join('\n') : String(data.md_results ?? '');
      return { text, ms, usage: data.usage || {} };
    }
    const r = await fetch(base.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        temperature: 0,
        messages: [{ role: 'user', content: [
          { type: 'text', text: promptFor(model) },
          { type: 'image_url', image_url: { url: dataUrl } },
        ] }],
      }),
      signal: ctrl.signal,
    });
    const data = await r.json().catch(() => ({}));
    const ms = Date.now() - t0;
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${data.error?.message || JSON.stringify(data).slice(0, 200)}`);
    const text = String(data.choices?.[0]?.message?.content ?? '').trim();
    const usage = data.usage || {};
    return { text, ms, usage };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`超时（>${timeout}ms）`);
    throw e;
  } finally { clearTimeout(timer); }
}

// 抽出 $...$ 行内公式并跑质量闸（刻意简单的抽取：评测用，不进产品链路）
function assessFormulas(text) {
  const out = [];
  for (const m of text.matchAll(/\$([^$\n]{2,400})\$/g)) {
    const r = assessLatex(m[1]);
    out.push({ latex: r.latex.slice(0, 80), ok: r.ok, issues: r.issues });
  }
  return out;
}

// 清洗统一走 src/modules/ai/index.js 的 cleanMd（见文件头 import 说明）。
// 原文仍按原始格式存档在 TEXT_DIR，供逐行复核。

async function main() {
  const { inputs, opt } = parseArgs(process.argv.slice(2));
  const key = opt.key || process.env.OCR_API_KEY;
  const base = opt.base || process.env.OCR_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4';
  const model = opt.model || process.env.OCR_MODEL || 'glm-ocr';
  if (!inputs.length) { console.error('用法：node tools/ocr-cloud-eval.mjs <图片或PDF...> [--subject ...] [--key ...] [--model ...]'); process.exit(1); }
  if (!key) { console.error('缺少 API Key：用 --key sk-xxx 或环境变量 OCR_API_KEY'); process.exit(1); }

  mkdirSync(PAGES_DIR, { recursive: true });
  mkdirSync(TEXT_DIR, { recursive: true });

  // 1. 收集待测图片（PDF 先栅格化）
  const jobs = [];
  for (const f of inputs) {
    if (!existsSync(f)) { console.error(`跳过（不存在）：${f}`); continue; }
    if (extname(f).toLowerCase() === '.pdf') {
      const dir = join(PAGES_DIR, basename(f).replace(/\.pdf$/i, ''));
      if (!rasterizePdf(f, dir, opt.maxPages, opt.dpi)) { console.error(`PDF 栅格化失败（需 py -3 带 pymupdf）：${f}`); continue; }
      const pngs = readdirSorted(dir).filter((x) => x.endsWith('.png')).slice(0, opt.maxPages);
      for (const p of pngs) jobs.push({ src: f, name: `${basename(f, '.pdf')}/${p}`, path: join(dir, p) });
    } else jobs.push({ src: f, name: basename(f), path: f });
  }
  if (!jobs.length) { console.error('没有可测的页面。'); process.exit(1); }

  const price = PRICE[model.toLowerCase()] ?? PRICE[model] ?? null;
  const rows = [];
  console.log(`模型: ${model}  页数: ${jobs.length}  学科: ${opt.subject}`);
  console.log('─'.repeat(88));

  // 2. 逐页识别 + 切题 + 公式质量闸
  for (const job of jobs) {
    const b64 = readFileSync(job.path).toString('base64');
    const dataUrl = `data:image/png;base64,${b64}`;
    let r;
    try { r = await cloudOcr(dataUrl, { base, key, model, timeout: opt.timeout }); } catch (e) {
      rows.push({ name: job.name, error: String(e.message || e) });
      console.log(`${job.name.padEnd(34)} ✗ ${e.message}`);
      continue;
    }
    writeFileSync(join(TEXT_DIR, job.name.replace(/[\\/:]/g, '_') + '.txt'), r.text, 'utf8');
    const ocrText = /glm-ocr|glmocr/i.test(model) ? cleanMd(r.text) : r.text;
    let questions = 0, warnings = [];
    try {
      const sp = splitPaper(ocrText, { subject: opt.subject });
      questions = (sp.questions || []).length;
      warnings = (sp.warnings || []).slice(0, 5);
    } catch (e) { warnings.push(`切题失败: ${e.message}`); }
    const formulas = assessFormulas(r.text);
    const okF = formulas.filter((x) => x.ok).length;
    const cost = price && r.usage.total_tokens
      ? ((r.usage.prompt_tokens || 0) * price[0] + (r.usage.completion_tokens || 0) * price[1]) / 1e6
      : null;
    rows.push({
      name: job.name, ms: r.ms, chars: r.text.length,
      outTokens: r.usage.completion_tokens ?? null, questions, formulas: formulas.length,
      formulaOk: formulas.length ? Math.round((okF / formulas.length) * 100) : null,
      cost, warnings, badFormulas: formulas.filter((x) => !x.ok).slice(0, 5),
    });
    console.log(
      `${job.name.padEnd(34)} ${String(r.ms).padStart(6)}ms ${String(r.text.length).padStart(5)}字 ` +
      `${String(questions).padStart(3)}题 公式${String(formulas.length).padStart(3)}(过${okF}) ` +
      `${cost == null ? '成本?' : cost.toFixed(4) + '元'}`
    );
  }

  // 3. 汇总
  const ok = rows.filter((x) => !x.error);
  const summary = {
    model, base, subject: opt.subject, pages: rows.length, okPages: ok.length,
    totalMs: ok.reduce((s, x) => s + x.ms, 0),
    totalQuestions: ok.reduce((s, x) => s + x.questions, 0),
    totalCost: ok.reduce((s, x) => s + (x.cost || 0), 0),
    avgFormulaOk: (() => { const v = ok.filter((x) => x.formulaOk != null); return v.length ? Math.round(v.reduce((s, x) => s + x.formulaOk, 0) / v.length) : null; })(),
  };
  writeFileSync(join(OUT_DIR, 'eval-report.json'), JSON.stringify({ summary, rows }, null, 2), 'utf8');
  console.log('─'.repeat(88));
  console.log(`合计：${summary.okPages}/${rows.length} 页成功，切出 ${summary.totalQuestions} 题，` +
    `总耗时 ${(summary.totalMs / 1000).toFixed(1)}s，估算总成本 ${summary.totalCost.toFixed(4)} 元` +
    (summary.avgFormulaOk != null ? `，公式抽检通过率 ${summary.avgFormulaOk}%` : ''));
  console.log(`报告：${join(OUT_DIR, 'eval-report.json')}`);
  console.log(`每页原文：${TEXT_DIR}\\（可直接复制为 tools/fixtures/ 复用）`);
}

function readdirSorted(dir) {
  return readdirSync(dir).sort();
}

main().catch((e) => { console.error('评测失败：', e); process.exit(1); });
