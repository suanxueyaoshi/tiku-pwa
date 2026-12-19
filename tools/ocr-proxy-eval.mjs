#!/usr/bin/env node
// 云端 OCR 实测（走本地服务端代理，KEY 不出服务端内存）
// 复用产品同款 /api/ai/ocr-page + splitPaper 切题 + assessLatex 公式闸。
// 用法：node tools/ocr-proxy-eval.mjs <png...> [--subject math] [--port 8787] [--model 标签]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { splitPaper } from '../src/modules/importer/index.js';
import { assessLatex } from '../src/modules/render/normalize.js';

const OUT = resolve('tools/_tmp_ocr');
function parse(argv) {
  const inputs = []; const opt = { subject: 'math', port: '8787', label: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--subject') opt.subject = argv[++i];
    else if (a === '--port') opt.port = argv[++i];
    else if (a === '--label') opt.label = argv[++i];
    else if (!a.startsWith('--')) inputs.push(resolve(a));
  }
  return { inputs, opt };
}
function assessFormulas(text) {
  const out = [];
  for (const m of text.matchAll(/\$([^$\n]{2,500})\$/g)) {
    const r = assessLatex(m[1]);
    out.push({ latex: r.latex.slice(0, 90), ok: r.ok, issues: r.issues });
  }
  return out;
}
async function ocrViaProxy(dataUrl, port) {
  const t0 = Date.now();
  const r = await fetch(`http://127.0.0.1:${port}/api/ai/ocr-page`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ image: dataUrl }), signal: AbortSignal.timeout(190000),
  });
  const data = await r.json().catch(() => ({}));
  const ms = Date.now() - t0;
  if (!r.ok) throw new Error(`HTTP ${r.status} ${data.error || ''} ${data.detail || ''}`);
  return { text: data.text, model: data.model, usage: data.usage || {}, ms };
}
async function main() {
  const { inputs, opt } = parse(process.argv.slice(2));
  if (!inputs.length) { console.error('用法：node tools/ocr-proxy-eval.mjs <png...> [--subject math]'); process.exit(1); }
  mkdirSync(OUT, { recursive: true });
  const rows = [];
  console.log(`走代理 http://127.0.0.1:${opt.port}/api/ai/ocr-page  页数=${inputs.length}  学科=${opt.subject}`);
  console.log('─'.repeat(92));
  for (const f of inputs) {
    const dataUrl = 'data:image/png;base64,' + readFileSync(f).toString('base64');
    let r;
    try { r = await ocrViaProxy(dataUrl, opt.port); }
    catch (e) { rows.push({ name: basename(f), error: String(e.message || e) }); console.log(`${basename(f).padEnd(30)} ✗ ${e.message}`); continue; }
    writeFileSync(join(OUT, 'proxy-' + basename(f) + '.txt'), r.text, 'utf8');
    let questions = 0, warnings = [];
    try { const sp = splitPaper(r.text, { subject: opt.subject }); questions = (sp.questions || []).length; warnings = (sp.warnings || []).slice(0, 4); }
    catch (e) { warnings.push('切题失败:' + e.message); }
    const formulas = assessFormulas(r.text);
    const okF = formulas.filter((x) => x.ok).length;
    const cost = r.usage.total_tokens ? ((r.usage.prompt_tokens || 0) * 0 + (r.usage.completion_tokens || 0) * 0) / 1e6 : 0;
    rows.push({ name: basename(f), model: r.model, ms: r.ms, chars: r.text.length, questions,
      formulas: formulas.length, formulaOk: formulas.length ? Math.round(okF / formulas.length * 100) : null,
      usage: r.usage, warnings, badFormulas: formulas.filter((x) => !x.ok).slice(0, 4) });
    console.log(`${basename(f).padEnd(30)} ${String(r.ms).padStart(6)}ms ${String(r.text.length).padStart(5)}字 ${String(questions).padStart(3)}题 公式${String(formulas.length).padStart(3)}(过${okF}) tokens=${r.usage.total_tokens ?? '?'}`);
  }
  const ok = rows.filter((x) => !x.error);
  const summary = { label: opt.label, model: ok[0]?.model || '', pages: rows.length, okPages: ok.length,
    totalMs: ok.reduce((s, x) => s + x.ms, 0), avgMs: ok.length ? Math.round(ok.reduce((s, x) => s + x.ms, 0) / ok.length) : 0,
    totalQuestions: ok.reduce((s, x) => s + x.questions, 0),
    avgChars: ok.length ? Math.round(ok.reduce((s, x) => s + x.chars, 0) / ok.length) : 0,
    avgFormulaOk: (() => { const v = ok.filter((x) => x.formulaOk != null); return v.length ? Math.round(v.reduce((s, x) => s + x.formulaOk, 0) / v.length) : null; })(),
    totalTokens: ok.reduce((s, x) => s + (x.usage?.total_tokens || 0), 0) };
  writeFileSync(join(OUT, 'proxy-eval-report.json'), JSON.stringify({ summary, rows }, null, 2), 'utf8');
  console.log('─'.repeat(92));
  console.log(`合计：${summary.okPages}/${rows.length} 页成功，切出 ${summary.totalQuestions} 题，平均 ${summary.avgMs}ms/页，平均 ${summary.avgChars}字/页，公式通过率 ${summary.avgFormulaOk}%，总 token ${summary.totalTokens}`);
  console.log(`报告：${join(OUT, 'proxy-eval-report.json')}`);
}
main().catch((e) => { console.error('评测失败：', e); process.exit(1); });
