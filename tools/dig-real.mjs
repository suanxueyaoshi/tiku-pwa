import { seedDemo } from './fixtures-demo.mjs';
// 深挖：按题型统计、找选择题缺答案、扫公式里可疑的写法
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as proof from '../src/modules/proof/index.js';

const file = process.argv[2];
const bytes = new Uint8Array(readFileSync(file));
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
await importer.importDocx(bytes, { source: 'x', fileName: basename(file) });
const drafts = await proof.list();

const choice = drafts.filter((d) => (d.options ?? []).length >= 2);
const solve = drafts.filter((d) => (d.options ?? []).length < 2);
console.log(`${drafts.length} 题：选择 ${choice.length} 题，非选择 ${solve.length} 题`);
console.log(`选择题里缺答案：${choice.filter((d) => !String(d.answer ?? '').trim()).length} 题`);
console.log(`非选择题缺答案{solve.filter((d) => !String(d.answer ?? '').trim()).length} 题（正常，解答题要人工）`);

console.log('\n选择题缺答案的序号：');
choice.filter((d) => !String(d.answer ?? '').trim()).forEach((d, i) => {
  console.log(`  ${drafts.indexOf(d) + 1} 题：${String(d.stem).slice(0, 50)}`);
});

// 扫公式：找出没有反斜杠的函数名、空 superscript、\left 不配const FUNCS = ['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'log', 'ln', 'lg', 'lim', 'max', 'min', 'arcsin', 'arccos', 'arctan'];
const allText = drafts.map((d) => [d.stem, ...(d.options ?? []), d.answer, d.solution].join(' ')).join('\n');
const mathParts = allText.match(/\$[^$]*\$/g) ?? [];
console.log(`\n公式片段 ${mathParts.length} 个`);

const problems = { bareFunc: [], emptySup: [], leftRight: [], other: [] };
for (const m of mathParts) {
  const body = m.slice(1, -1);
  for (const f of FUNCS) {
    const re = new RegExp(`(?<!\\\\)\\b${f}\\b`);
    if (re.test(body)) problems.bareFunc.push({ f, snippet: body.slice(0, 60) });
  }
  if (/\^\{\}/.test(body)) problems.emptySup.push(body.slice(0, 60));
  const left = (body.match(/\\left/g) ?? []).length;
  const right = (body.match(/\\right/g) ?? []).length;
  if (left !== right) problems.leftRight.push(body.slice(0, 60));
}

console.log(`函数名缺反斜杠：${problems.bareFunc.length}`);
problems.bareFunc.slice(0, 8).forEach((p) => console.log(`   ${p.f}  ${p.snippet}`));
console.log(`空上^{}{problems.emptySup.length}`);
problems.emptySup.slice(0, 5).forEach((s) => console.log(`   ${s}`));
console.log(`\\left/\\right 不配对：${problems.leftRight.length}`);
problems.leftRight.slice(0, 5).forEach((s) => console.log(`   ${s}`));

// 题干里是否残Word 的乱标记
const junk = drafts.filter((d) => /[\\]u[0-9a-f]{4}|<w:|&amp;|&#/.test(d.stem ?? ''));
console.log(`题干残留标记{junk.length}`);
junk.slice(0, 5).forEach((d) => console.log(`   ${String(d.stem).slice(0, 60)}`));

