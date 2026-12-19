// 2026 新卷回归集：离线跑，不联网、不计费、不改题库。
// 真值是本次直接看渲染页人工转写；OCR 原始响应已保存在 regression/2026/ocr。
// 改清洗/切题规则后跑这个脚本，确认题号、关键点、选项、图框没有退化。
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'tools', 'eval', 'regression', '2026');
const mod = (p) => pathToFileURL(resolve(ROOT, p)).href;
const { cleanMd } = await import(mod('src/modules/ai/index.js'));
const { parseDocx } = await import(mod('src/modules/parser/index.js'));
const { parsePdf } = await import(mod('src/modules/parser/pdf.js'));
const { splitPaper, splitAnswerKey } = await import(mod('src/modules/importer/index.js'));
const { parseFigureBoxes } = await import(mod('src/modules/importer/figure-boxes.js'));

const truth = JSON.parse(readFileSync(join(FIX, 'truth.json'), 'utf8'));
const failures = [];
const ok = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) failures.push(msg); };

// ---- 与本次独立实测同一把尺子 ----
function canon(s) {
  let x = String(s ?? '');
  const pairs = [
    [/\\(?:dfrac|tfrac|frac)\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2'],
    [/\\sqrt\{([^{}]+)\}/g, '√$1'],
    [/\\(?:overrightarrow|overline|widehat|tilde|vec)\{([^{}]+)\}/g, '$1'],
    [/\\mathrm\{([^{}]+)\}/g, '$1'], [/\\text\{([^{}]+)\}/g, '$1'],
    [/\\alpha/g, 'α'], [/\\beta/g, 'β'], [/\\pi/g, 'π'], [/\\Delta/g, 'Δ'],
    [/\\angle/g, '∠'], [/\\circ/g, '°'], [/\\subset/g, '⊂'], [/\\cup/g, '∪'],
    [/\\in/g, '∈'], [/\\neq/g, '≠'], [/\\leq/g, '≤'], [/\\geq/g, '≥'],
    [/\\infty/g, '∞'], [/\\bullet/g, '·'], [/\\cdot/g, '·'], [/\\times/g, '×'],
    [/\\log/g, 'log'], [/\\sin/g, 'sin'], [/\\cos/g, 'cos'], [/\\tan/g, 'tan'],
    [/\\left|\\right|\\quad|\\qquad|\\!|\\,/g, ''], [/\\([A-Za-z]+)/g, ''],
  ];
  for (const [re, to] of pairs) x = x.replace(re, to);
  return x;
}
const N = (s) => canon(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const pct = (hit, total) => (total ? hit / total : null);
const avg = (xs) => {
  const a = xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  return a.length ? a.reduce((p, c) => p + c, 0) / a.length : null;
};
function byNo(list) {
  const m = new Map();
  for (const q of list ?? []) {
    const no = String(q?.no ?? '').replace(/^0+(?=\d)/, '').trim();
    if (no && !m.has(no)) m.set(no, q);
  }
  return m;
}
const textOf = (q) => [q?.stem ?? '', ...(Array.isArray(q?.options) ? q.options : [])].join(' ');
function score(list, figureNos = []) {
  const map = byNo(list);
  const figs = new Set(figureNos.map(String));
  const per = truth.questions.map((t) => {
    const q = map.get(String(t.no)) ?? null;
    const text = q ? N(textOf(q)) : '';
    const keys = (t.keys ?? []).map(N).filter(Boolean);
    const opts = (t.optionKeys ?? []).map(N).filter(Boolean);
    return {
      no: String(t.no),
      found: Boolean(q),
      key: q ? pct(keys.filter((k) => text.includes(k)).length, keys.length) : 0,
      option: q ? pct(opts.filter((o) => text.includes(o)).length, opts.length) : 0,
      expectedFigure: Boolean(t.hasFigure),
      gotFigure: figs.has(String(t.no)),
      options: q?.options ?? [],
    };
  });
  const want = truth.questions.map((q) => String(q.no));
  const got = (list ?? []).map((q) => String(q?.no ?? ''));
  return {
    per,
    coverage: pct(want.filter((n) => got.includes(n)).length, want.length),
    cut: (list ?? []).length,
    key: avg(per.map((p) => p.key)),
    option: avg(per.map((p) => p.option)),
    figures: per.filter((p) => p.expectedFigure && p.gotFigure).length,
  };
}
const splitText = (t) => splitPaper(splitAnswerKey(String(t ?? '')).body).questions ?? [];

// ---- A：OCR 通道（用保存的原始响应） ----
{
  const texts = [];
  const boxes = [];
  const files = readdirSync(join(FIX, 'ocr')).filter((f) => f.endsWith('.json')).sort();
  ok(files.length === 5, `OCR 原始响应 5 份（实到 ${files.length}）`);
  for (const f of files) {
    const raw = String(JSON.parse(readFileSync(join(FIX, 'ocr', f), 'utf8')).text ?? '');
    texts.push(cleanMd(raw));
    boxes.push(...parseFigureBoxes(raw));
  }
  const s = score(splitText(texts.join('\n\n')), boxes.map((b) => b.no));
  console.log(`  OCR：切出 ${s.cut} 题，关键点 ${(s.key * 100).toFixed(1)}%，选项 ${(s.option * 100).toFixed(1)}%，图框题 ${s.figures}/8`);
  ok(s.coverage === 1, 'OCR 题号覆盖 1–30');
  ok(s.cut === 30, 'OCR 不多切、不漏切');
  ok(s.key >= 0.9, 'OCR 关键点命中 ≥ 90%');
  ok(s.option >= 0.9, 'OCR 选项命中 ≥ 90%');
  ok(s.figures >= 6, 'OCR 图框题命中 ≥ 6/8');
  const q8 = s.per.find((p) => p.no === '8');
  ok(q8?.options.length === 4, '第 8 题分布列不吞选项（A/B/C/D 全切出）');
  ok(!texts.some((t) => /<table\b/i.test(t)), 'OCR 表格 HTML 已被转成文本材料');
}

// ---- B：DOCX 通道（按生产建草稿口径：题干里的 [[IMG:n]] 算挂图） ----
{
  const parsed = await parseDocx(new Uint8Array(readFileSync(join(FIX, 'reference.docx'))));
  const qs = splitText(parsed.text);
  const imgsOf = (q) => [...new Set([...textOf(q).matchAll(/\[\[IMG:(\d+)\]\]/g)].map((m) => Number(m[1])))];
  const vecNos = (parsed.figures ?? []).map((f) => String(f.no ?? ''));
  const s = score(qs, [
    ...truth.questions.filter((t) => imgsOf(byNo(qs).get(String(t.no)) ?? {}).length).map((t) => t.no),
    ...vecNos,
  ]);
  console.log(`  DOCX：切出 ${s.cut} 题，关键点 ${(s.key * 100).toFixed(1)}%，题干图题 ${s.figures}/8`);
  ok(s.coverage === 1, 'DOCX 题号覆盖 1–30');
  ok(s.figures >= 5, 'DOCX 题干图片按占位挂题 ≥ 5/8');
}

// ---- C：PDF 文字层通道 ----
{
  const parsed = await parsePdf(new Uint8Array(readFileSync(join(FIX, 'source.pdf'))));
  const s = score(splitText(parsed.text));
  console.log(`  PDF 文字层：切出 ${s.cut} 题，关键点 ${(s.key * 100).toFixed(1)}%`);
  ok(s.coverage === 1, 'PDF 题号覆盖 1–30');
  ok(s.key >= 0.8, 'PDF 关键点命中 ≥ 80%');
}

console.log(`\n回归集结果：${failures.length ? `失败 ${failures.length} 项` : '全部通过'}`);
if (failures.length) process.exit(1);
