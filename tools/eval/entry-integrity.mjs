// 录入完整性检查：对着「文件里的题是不是 100% 完整进了库」打分。
// 和 keyAccuracy 不是一回事：keyAccuracy 问「关键词读到了没」，
// 这里问「题有没有漏、有没有串进别的题、有没有断尾、有没有 LaTeX 噪音混进正文」。
// 只读已存 OCR 文本，不联网、不改真值、不改正式链路。
//   node tools/eval/entry-integrity.mjs 2025
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const YEAR = process.argv[2];
if (!YEAR || !/^20\d{2}$/.test(YEAR)) {
  console.error('用法: node tools/eval/entry-integrity.mjs <年份>');
  process.exit(1);
}
const BASE = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '');
const HERE = `${BASE}/regression/${YEAR}`;
const ROOT_URL = new URL('../../', import.meta.url).href;
const { splitPaper, splitAnswerKey } = await import(ROOT_URL + 'src/modules/importer/index.js');
const { N, looseHas } = await import(new URL('./scoring.mjs', import.meta.url).href);

const truth = JSON.parse(readFileSync(`${HERE}/truth.json`, 'utf8'));
const ocrDir = `${HERE}/ocr`;
if (!existsSync(ocrDir)) { console.error(`没有已存 OCR: ${ocrDir}`); process.exit(1); }

let all = '';
const files = readdirSync(ocrDir).filter((f) => /\.json$/i.test(f)).sort();
for (const f of files) {
  const j = JSON.parse(readFileSync(`${ocrDir}/${f}`, 'utf8'));
  all += '\n' + String(j.text ?? '');
}
const questions = splitPaper(splitAnswerKey(all).body).questions ?? [];

// 题号 → 题（去前导零）
function normNo(x) { return String(x ?? '').replace(/^0+(?=\d)/, '').trim(); }
const byNo = new Map();
for (const q of questions) {
  const n = normNo(q.no);
  if (n && !byNo.has(n)) byNo.set(n, q);
}
function fullText(q) { return [q?.stem ?? '', ...(Array.isArray(q?.options) ? q.options : [])].join(' '); }

const expected = truth.questions.map((q) => normNo(q.no));
const truthMap = new Map(truth.questions.map((q) => [normNo(q.no), q]));

// ── 四类完整性故障 ──────────────────────────────────────────
// 1. 串题：本题正文里混进了「下一题」的题号/小分值标记
// 2. 断尾：题干以明显未结束的形式收尾
// 3. LaTeX 噪音：array 环境的列标记（cccc / rrrr / l|l 等）被当成正文
// 4. 漏题：真值有、切题没有
function detectCrossTalk(text, myNo) {
  // 抓「数字.（本小题…分）」「数字．」这种下一题开头，排除本题号
  const re = /(\d{1,2})\s*[.．、]\s*[（(]?本小题/g;
  const hits = [];
  let m;
  while ((m = re.exec(text))) {
    if (normNo(m[1]) !== normNo(myNo)) hits.push(m[1]);
  }
  return [...new Set(hits)];
}
function detectNoise(text) {
  // \begin{array}{cc} 里的列标记，归一化时 c/c/r 会被当正文
  const m = String(text).match(/\\begin\{array\}\{([^}]+)\}/g) || [];
  return m;
}
function detectRepeat(text) {
  // 同一段话（≥12字）在本题正文里出现两次以上 → OCR 重复行，进了库就是重复题
  const s = String(text).replace(/\s+/g, ' ');
  const parts = s.split(/[。；\n]/).map((x) => x.trim()).filter((x) => x.length >= 12);
  const seen = new Map();
  for (const p of parts) seen.set(p, (seen.get(p) || 0) + 1);
  const dup = [...seen.entries()].filter(([, n]) => n > 1).map(([p]) => p.slice(0, 40));
  return dup;
}
function detectTail(text) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (!s) return '空';
  // 明显没收尾：最后是可继续的词/符号，或公式没闭合
  if (/[，,、：:]$/.test(s)) return '逗号/冒号结尾';
  if (/[=＋+\-]$/.test(s)) return '运算符结尾';
  if ((s.match(/\$/g) || []).length % 2 === 1) return '$ 未闭合';
  if (/\\left(?!.*\\right)/.test(s)) return '\\left 未闭合';
  return '';
}

const rows = [];
for (const no of expected) {
  const t = truthMap.get(no);
  const got = byNo.get(no);
  if (!got) {
    rows.push({ no, status: '漏题', problems: ['真值有这题，切题没切出来'], text: '' });
    continue;
  }
  const text = fullText(got);
  const problems = [];
  const cross = detectCrossTalk(text, no);
  if (cross.length) problems.push(`串题：混入第 ${cross.join('/')} 题残片`);
  const noise = detectNoise(text);
  if (noise.length) problems.push(`LaTeX 噪音：${noise.slice(0, 2).join(' ')}`);
  const dup = detectRepeat(text);
  if (dup.length) problems.push(`重复段：${dup[0]}`);
  const tail = detectTail(text);
  if (tail) problems.push(`断尾：${tail}`);
  // 关键点缺失也算不完整
  const gotN = N(text);
  const missingKeys = (t.keys ?? []).filter((k) => !looseHas(gotN, N(k)));
  if (missingKeys.length) problems.push(`漏关键点：${missingKeys.join('、')}`);
  rows.push({
    no,
    status: problems.length ? '有问题' : '完整',
    problems,
    text: String(got.stem ?? '').replace(/\s+/g, ' ').slice(0, 150),
  });
}

const ok = rows.filter((r) => r.status === '完整').length;
const bad = rows.filter((r) => r.status !== '完整');
console.log(`\n=== ${YEAR} 录入完整性 ===`);
console.log(`真值题目 ${expected.length} 道 ｜ 切出题目 ${questions.length} 道 ｜ 完整入库 ${ok} 道（${(ok / expected.length * 100).toFixed(1)}%）`);
console.log(`有问题 ${bad.length} 道`);
const tally = {};
for (const r of bad) {
  for (const p of r.problems) {
    const cat = p.split('：')[0];
    tally[cat] = (tally[cat] || 0) + 1;
  }
}
console.log('问题分类:', tally);
console.log('\n--- 逐题 ---');
for (const r of rows) {
  if (r.status === '完整') continue;
  console.log(`题${r.no} [${r.status}] ${r.problems.join(' | ')}`);
  console.log(`   文本: ${r.text}`);
}

// 落盘，供页面/后续比对使用
const { writeFileSync } = await import('node:fs');
writeFileSync(`${HERE}/integrity.json`, JSON.stringify({
  at: new Date().toISOString(), year: YEAR,
  total: expected.length, complete: ok, rate: ok / expected.length,
  tally, rows,
}, null, 2), 'utf8');
console.log(`\n明细: ${HERE}/integrity.json`);
