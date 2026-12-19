import { seedDemo } from './fixtures-demo.mjs';
﻿// 拿真实卷子跑一遍完整链路：导入 → 解析统计 → 校对 → 判分体检 → 入库 → 组卷 → 导出 Word
// 用法：node tools/try-real.mjs "路径.docx"
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';

const file = process.argv[2];
if (!file) { console.error('用法：node tools/try-real.mjs <docx>'); process.exit(1); }

const t0 = Date.now();
const bytes = new Uint8Array(readFileSync(file));
console.log(`\n=== 文件：${basename(file)}（${(bytes.length / 1024).toFixed(0)} KB）===\n`);

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

/* ---------- 1. 导入 ---------- */
const imp = await importer.importDocx(bytes, { source: '真实卷', fileName: basename(file) });
console.log('① 导入');
console.log(`   题数        ${imp.parsed}`);
console.log(`   答案条数    ${imp.answers ?? '—'}`);
console.log(`   公式已转    ${imp.formulaDecoded ?? '—'}`);
console.log(`   仍读不出    ${imp.formulaFailed ?? '—'}`);
console.log(`   批次        ${imp.batchId}`);

/* ---------- 2. 草稿质量 ---------- */
const drafts = await proof.list();
const withStem = drafts.filter((d) => (d.stem ?? '').trim().length > 4).length;
const withAnswer = drafts.filter((d) => (d.answer ?? '').trim()).length;
const withOptions = drafts.filter((d) => (d.options ?? []).length).length;
const latexCount = drafts.reduce((n, d) => n + (((d.stem ?? '').match(/\$[^$]+\$/g) ?? []).length), 0);

console.log('\n② 草稿质量');
console.log(`   有题干      ${withStem} / ${drafts.length}`);
console.log(`   有答案      ${withAnswer} / ${drafts.length}`);
console.log(`   有选项      ${withOptions} / ${drafts.length}`);
console.log(`   公式片段    ${latexCount}`);

/* ---------- 3. 自动检查 ---------- */
let audit = null;
try {
  audit = await proof.auditAll ? await proof.auditAll() : null;
} catch { audit = null; }
if (audit) {
  console.log('\n③ 自动检查');
  console.log(`   干净        ${audit.clean ?? '—'}`);
  console.log(`   只缺答案    ${audit.onlyAnswer ?? '—'}`);
  console.log(`   有问题      ${audit.flagged ?? '—'}`);
} else {
  console.log('\n③ 自动检查（接口不同，跳过汇总，逐题看下面）');
}

/* ---------- 4. 抽样看前三题 ---------- */
console.log('\n④ 抽三题看原样');
for (const d of drafts.slice(0, 3)) {
  console.log(`   --- 第 ${drafts.indexOf(d) + 1} 题 ---`);
  console.log(`   题干：${String(d.stem ?? '').slice(0, 120).replace(/\n/g, ' ⏎ ')}`);
  if ((d.options ?? []).length) console.log(`   选项：${d.options.map((o) => String(o).slice(0, 30)).join(' | ')}`);
  console.log(`   答案：${String(d.answer ?? '').slice(0, 40) || '（空）'}`);
  const issues = (d.issues ?? []).map((i) => `${i.level}:${i.msg}`).join('; ');
  console.log(`   体检：${issues || '无'}`);
}

/* ---------- 5. 入库 ---------- */
let approved = 0;
for (const d of drafts) {
  try { await proof.approve(d.id); approved++; } catch { /* 逐题失败不算整体失败 */ }
}
const bankList = await bank.list({ limit: 5000 });
console.log('\n⑤ 入库');
console.log(`   通过        ${approved} / ${drafts.length}`);
console.log(`   题库条数    ${bankList.total}`);

/* ---------- 6. 组卷 + 导出 ---------- */
await bank.cartClear();
const ordered = bankList.rows.slice().sort((a, b) => Number(a.no ?? 0) - Number(b.no ?? 0));
for (const q of ordered) await bank.cartAdd(q.id);
const paper = await compose.fromCart({ title: '真实卷测试' });
const exp = await compose.exportDocx(paper.id);
mkdirSync('_产出', { recursive: true });
const outPath = join('_产出', basename(file).replace(/\.docx$/, '') + '-题库导出.docx');
writeFileSync(outPath, exp.bytes);
console.log('\n⑥ 组卷 + 导出');
console.log(`   卷子题数    ${(await compose.get(paper.id)).items.length}`);
console.log(`   Word 大小   ${(exp.bytes.length / 1024).toFixed(0)} KB`);
console.log(`   输出        ${outPath}`);

console.log(`\n总耗时 ${Date.now() - t0} ms\n`);
